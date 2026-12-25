// Local only. Separate server and client event loops, one temporary WAL database per run.
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import WebSocket from 'ws'

const round = n => Math.round(n * 100) / 100
function stats(xs) {
  const a = [...xs].sort((a,b) => a-b)
  return {mean:round(a.reduce((x,y) => x+y, 0)/a.length),
    p95:round(a[Math.ceil(a.length*.95)-1]), max:round(a.at(-1))}
}

async function serve() {
  const { database } = await import('../sqlite.mjs')
  const { simulate } = await import('../game/cricket.mjs')
  const { start } = await import('../server.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'pulse-perf-'))
  const file = join(dir, 'test.sqlite')
  const {raw} = database(file, process.env.SQLITE_SYNCHRONOUS)
  const first = simulate(null, Date.now(), () => .9)
  raw.prepare('INSERT INTO timeline VALUES(1,?,42)').run(first.at)
  raw.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(1,1,?,?)').run(first.at,JSON.stringify(first))
  raw.close()

  let started=0, completed=0, overlapping=0, pending=0
  global.fetch = async () => {
    started++
    pending++
    await wait(3300)
    pending--
    completed++
    return Response.json({choices:[{message:{content:'{"templates":["{bowler} to {batter}: {outcome}!"]}'}}]})
  }
  const app = await start({host:'127.0.0.1', port:0, file, env:{
    ADMIN_EMAIL:'', ADMIN_PASSWORD:'', LLM_API_KEY:'', LLM_LOCAL:'1',
    LLM_URL:'http://127.0.0.1:1/mock', LLM_COMMENTARY_MODE:'fresh',
  }})
  const phases=[], batches=[], fanout=new Map()
  let prepares=0, lastData, sample
  const prepare=app.DB.raw.prepare.bind(app.DB.raw)
  app.DB.raw.prepare = (...args) => { prepares++; return prepare(...args) }
  const batch=app.DB.batch.bind(app.DB)
  app.DB.batch = ops => {
    const t=performance.now()
    if(pending) overlapping++
    const result=batch(ops)
    batches.push(performance.now()-t)
    phases.push(result.sqlite)
    return result
  }
  const send=WebSocket.prototype.send
  WebSocket.prototype.send=function(data,...args) {
    const sentAt=Date.now(), t=performance.now()
    if (data !== lastData) {
      lastData=data
      const msg=JSON.parse(data.toString())
      sample=null
      if(msg.type==='ball'){
        sample={first:sentAt-msg.at, t, span:0}
        fanout.set(msg.seq,sample)
      }
    }
    const result=send.call(this,data,...args)
    if(sample) sample.span=performance.now()-sample.t
    return result
  }
  const loop=monitorEventLoopDelay({resolution:10})
  loop.enable()
  const initial=performance.eventLoopUtilization()
  parentPort.postMessage(app.url)
  await once(parentPort,'message')
  // Allow the final deferred job to start and the preceding one to finish.
  await wait(650)
  loop.disable()
  const rows=[...fanout.values()]
  const metrics={synchronous:app.DB.raw.prepare('PRAGMA synchronous').get().synchronous,
    started,completed,overlapping,prepares,
    loopMaxMs:round(loop.max/1e6), loopUtilPct:round(performance.eventLoopUtilization(initial).utilization*100),
    beginMs:stats(phases.map(p=>p.beginMs)),statementMs:stats(phases.flatMap(p=>p.statementMs)),
    commitMs:stats(phases.map(p=>p.commitMs)),batchMs:stats(batches), firstSendMs:stats(rows.map(r=>r.first)),fanoutMs:stats(rows.map(r=>r.span))}
  await app.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:4})
  parentPort.postMessage(metrics)
  parentPort.close()
}

async function run(n) {
  const worker=new Worker(new URL(import.meta.url))
  const clients=[],samples=[],parse=[],reference=new Map(),generation=[],storage=[]
  const rounds=Number(process.argv[2] || 8)
  assert.ok(Number.isSafeInteger(rounds) && rounds>=4)
  const timeout=AbortSignal.timeout(12000+rounds*2900)
  try {
    const [base]=await once(worker,'message',{signal:timeout})
    let failures=0
    const results=Array.from({length:n},()=>new Promise((resolve,reject)=>{
      const ws=new WebSocket(base.replace('http:', 'ws:')+'/ws?matchId=demo&since=1')
      clients.push(ws)
      let last=1
      ws.on('error',reject)
      ws.on('close',()=>{ if(last!==1+rounds) reject(Error('early close')) })
      ws.on('message',raw=>{
        const receipt=Date.now(), parsing=performance.now()
        try {
          const m=JSON.parse(raw)
          parse.push(performance.now()-parsing)
          if(m.type!=='ball') return
          samples.push(receipt-m.at)
          if(m.seq!==last+1 || m.ball.seq!==m.seq || m.ball.at!==m.at) failures++
          last=m.seq
          if(!reference.has(m.seq)) {
            reference.set(m.seq,raw)
            if(m.timing) {
              generation.push(m.timing.generatedAt-m.at)
              storage.push(m.timing.committedAt-m.timing.generatedAt)
            }
          }
          if(!raw.equals(reference.get(m.seq))) failures++
          if(last===1+rounds) resolve()
        } catch(e) {reject(e)}
      })
    }))
    await Promise.race([Promise.all(results),once(timeout,'abort').then(()=>{throw Error('timeout')})])
    const ready=once(worker,'message',{signal:timeout})
    worker.postMessage('end')
    const [metrics]=await ready
    console.log(JSON.stringify({clients:n,received:samples.length,expected:n*rounds,sequenceOrPayloadErrors:failures,
      latencyMs:stats(samples),parseMs:stats(parse),...metrics,
      ...(generation.length?{generationMs:stats(generation),generationToCommitMs:stats(storage)}:{})}))
    assert.equal(failures,0)
    assert.equal(samples.length,n*rounds)
    assert.equal(reference.size,rounds)
    assert.ok(metrics.started>=4 && metrics.completed>=3 && metrics.overlapping>=3)
    assert.ok(Math.max(...samples)<1000)
  } finally {
    clients.forEach(ws=>ws.terminate())
    await worker.terminate()
  }
}
if(isMainThread) {
  for(const n of [50,100]) await run(n)
} else await serve()
