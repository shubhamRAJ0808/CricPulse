// Run with no argument for a local smoke test. Remote runs require an explicit HTTPS origin.
// The only HTTP routes used are read-only health and clock probes. No chat history or AI calls.
import WebSocket from 'ws'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { record, counts, latencyStatus } from './stream-check.mjs'

const target = process.argv[2] && new URL(process.argv[2])
if (target && (target.protocol !== 'https:' || target.pathname !== '/' ||
    target.username || target.password || target.search || target.hash))
  throw Error('Use a public HTTPS origin without credentials, path, query or fragment')
const app = target ? null : await (await import('../server.mjs')).start({
  file: ':memory:', host: '127.0.0.1', port: 0,
  env: { LLM_API_KEY: '', LLM_LOCAL: '', ADMIN_EMAIL: '', ADMIN_PASSWORD: '' },
})
const base = target?.origin ?? app.url
const loop = monitorEventLoopDelay({resolution:10})
loop.enable()
const clients = [], stages = [], rtts = []
const wallStart = Date.now(), monoStart = performance.now()
const limit = 1000
let low = -Infinity, high = Infinity, opened = 0, cursor, stage, stopped, closing = false
let gaps = 0, duplicates = 0, reordered = 0, mismatches = 0, scoreMismatches = 0, unexpectedCloses = 0

function stop(reason) {
  if (stopped || closing) return
  stopped = reason
  for (const c of clients) c.ws.terminate()
}
function ensure(ok, reason) {
  if (!ok) throw Error(reason)
}
async function until(ready, timeout = 6500) {
  const end = performance.now() + timeout
  while (!stopped && !ready()) {
    ensure(performance.now() < end, 'timeout')
    await wait(8)
  }
  ensure(!stopped, stopped)
}

async function read(path) {
  const r = await fetch(base + path, {redirect:'error', cache:'no-store', signal:AbortSignal.timeout(4000)})
  ensure(r.ok, 'HTTP ' + r.status)
  return r.json()
}

// The server sampled its clock between local send and receive. Intersect
// all these intervals, allowing 2 ms for timestamp resolution. Never assume
// symmetric travel times when declaring a pass.
async function clock() {
  const t0 = Date.now()
  const {now, seq} = await read('/api/clock')
  const t1 = Date.now()
  ensure(Number.isSafeInteger(now) && Number.isSafeInteger(seq), 'clock endpoint unavailable')
  rtts.push(t1 - t0)
  low = Math.max(low, now - t1 - 2)
  high = Math.min(high, now - t0 + 2)
  ensure(low <= high && Math.abs(t1-wallStart-(performance.now()-monoStart)) < 50, 'unstable clocks')
  return seq
}

function connect(since) {
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws?matchId=demo&chat=2147483647&since=' + since,
    {handshakeTimeout:6000, perMessageDeflate:false})
  const c = {ws, last:since, id:clients.length}
  clients.push(c)
  ws.on('open', () => opened++)
  ws.on('error', () => { if (!closing && !stopped) { unexpectedCloses++; stop('socket error') } })
  ws.on('close', () => {
    if (!closing && !stopped) { unexpectedCloses++; stop('unexpected close') }
  })
  ws.on('message', raw => {
    if (stopped || closing) return
    const receivedAt = Date.now() // before parsing, comparison or logging
    try {
      const m = JSON.parse(raw)
      if (m.type !== 'ball') return
      const issue = record(stage,c,m,receivedAt)
      if (issue) {
        if (issue==='duplicate') duplicates++
        else if (issue==='gap') gaps++
        else if (issue==='reordered') reordered++
        else {
          mismatches++
          if (issue==='score') scoreMismatches++
        }
        stop(issue)
      } else if (latencyStatus(receivedAt-m.at,low,high)==='fail') stop('confirmed latency breach')
    } catch { mismatches++; stop('malformed frame') }
  })
}

const round = n => Math.round(n*100)/100
function stats(values) {
  if (!values.length) return null
  const a = [...values].sort((a,b)=>a-b)
  return {count:a.length, mean:round(a.reduce((n,x)=>n+x,0)/a.length),
    p95:round(a[Math.ceil(.95*a.length)-1]), max:round(a.at(-1))}
}
function summary(s) {
  const offset = (low+high)/2
  const peak = s.samples.reduce((p,x)=>!p || x.latency>p.latency ? x : p, null)
  const all = [...s.rows.values()]
  const timed = all.filter(r=>r.timing)
  const after = s.samples.flatMap(x => {
    const sent = x.timing?.broadcastAt
    return Number.isFinite(sent) ? [x.receivedAt+offset-sent] : []
  })
  const row = peak && s.rows.get(peak.seq)
  return {
    clients:s.n, ...counts(s), received:s.samples.length, replay:s.samples.filter(x=>!x.timing).length,
    sequence:[s.start+1,s.end], latencyMs:stats(s.samples.map(x=>x.latency+offset)),
    maxBoundsMs:peak && [peak.latency+low, peak.latency+high],
    schedulerMs:stats(timed.map(r=>r.timing.tickStartedAt-r.at)),
    scheduledToGenerationMs:stats(timed.map(r=>r.timing.generatedAt-r.at)),
    beginMs:stats(timed.flatMap(r=>r.timing.sqlite?.beginMs ?? [])),
    statementMs:stats(timed.flatMap(r=>r.timing.sqlite?.statementMs ?? [])),
    commitMs:stats(timed.flatMap(r=>r.timing.sqlite?.commitMs ?? [])),
    batchMs:stats(timed.map(r=>r.timing.committedAt-r.timing.batchStartedAt)),
    scheduledToBroadcastMs:stats(timed.map(r=>r.timing.broadcastAt-r.at)),
    commitToBroadcastMs:stats(timed.map(r=>r.timing.broadcastAt-r.timing.committedAt)),
    broadcastToReceiptMs:stats(after),
    peak:peak && {seq:peak.seq, client:peak.client, scheduledAt:row.at,
      ...peak.timing, clientReceivedAt:peak.receivedAt},
    fullLiveRounds:timed.filter(r=>r.live===s.n).length,
    completeTiming:timed.length===all.length && all.length>0,
  }
}

try {
  ensure((await read('/api/health')).status==='ok', 'unhealthy')
  for (let i=0;i<3;i++) cursor = await clock()
  for (const n of [5,10,25,50]) {
    stage = {n, start:cursor, end:cursor, rows:new Map(), samples:[]}
    stages.push(stage)
    while (clients.length<n && !stopped) connect(cursor)
    await until(()=>opened===n)
    for (let i=1;i<=4;i++) {
      await until(()=>clients.every(c=>c.last>=cursor+i))
      if (stage.samples.some(x=>latencyStatus(x.latency,low,high)!=='pass')) {
        await clock()
        ensure(stage.samples.every(x=>latencyStatus(x.latency,low,high)==='pass'),'latency threshold not cleared')
      }
    }
    // Keep measuring during health and clock checks and account for every
    // extra frame before moving the common cursor forward.
    ensure((await read('/api/health')).status==='ok','unhealthy')
    const tip = await clock()
    await until(()=>clients.every(c=>c.last===stage.end && c.last>=tip))
    // Require four full live rounds even if the first arrivals were cursor replay.
    const full = () => [...stage.rows.values()].filter(r=>r.live===n).length
    await until(()=>full()>=4 && clients.every(c=>c.last===stage.end),16000)
    const result=summary(stage)
    ensure(!result.missing && !result.outstanding && result.fullLiveRounds>=4, 'incomplete delivery or server timing')
    ensure(result.maxBoundsMs[1]<limit,'latency threshold not cleared')
    cursor=stage.end
  }
} catch(e) {
  stop(e.name==='Error'?e.message:'network or clock probe error')
} finally {
  closing=true
  loop.disable()
  for (const c of clients) c.ws.terminate()
  const results=stages.map(summary)
  const failure = gaps || duplicates || reordered || mismatches ||
    (low<=high && results.some(s=>s.maxBoundsMs?.[0]>=limit))
  const verdict = failure ? 'FAIL' : stopped ? 'UNVERIFIED' : 'PASS'
  console.log(JSON.stringify({verdict,reason:stopped,attempted:clients.length,opened,
    received:results.reduce((n,s)=>n+s.received,0),expected:results.reduce((n,s)=>n+s.expected,0),
    unexpectedCloses,gaps,duplicates,reordered,mismatches,scoreMismatches,
    offsetBoundsMs:[low,high], clockRttMs:rtts,clientLoopMaxMs:round(loop.max/1e6),results},null,2))
  if (verdict!=='PASS') process.exitCode=1
  await app?.close()
}
