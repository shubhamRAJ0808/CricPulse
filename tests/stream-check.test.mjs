import test from 'node:test'
import assert from 'node:assert/strict'
import {record, counts, latencyStatus} from './stream-check.mjs'

const timing = {tickStartedAt:10, generatedAt:11, batchStartedAt:12, committedAt:13, broadcastAt:14}
function frame(seq=1, live=false) {
  const ball = {seq, at:10, score:4, wickets:0, bat:'A'}
  return {type:'ball', ...ball, ball, ...(live ? {timing} : {})}
}
const stage = () => ({rows:new Map(), samples:[], n:2, start:0, end:0})
const client = id => ({last:0,id})

for (const first of [false,true]) test(first?'live first':'replay first',()=>{
  const s=stage(), a=client(0), b=client(1)
  for (const seq of [1,2,3]) {
    assert.equal(record(s,a,frame(seq,first || seq>1),20),undefined)
    assert.equal(record(s,b,frame(seq,!first || seq>2),21),undefined)
  }
  assert.equal(s.rows.get(1).timing,timing)
  assert.deepEqual(counts(s),{expected:6,missing:0,outstanding:0})
})

test('strict scores, cricket fields and independent live metadata',()=>{
  const s=stage()
  record(s,client(0),frame(1,true),20)
  const changed=frame()
  changed.score=changed.ball.score=5
  assert.equal(record(s,client(1),changed,21),'score')
  assert.equal(record(s,client(2),{...frame(),bat:'B'},21),'payload')
  for (const value of [null,{}, {...timing, committedAt:9}, {...timing,broadcastAt:15}])
    assert.equal(record(s,client(3+ s.samples.length),{...frame(),timing:value},21),'instrumentation')
})

test('interrupted tail, duplicate, reordering and confirmed gap',()=>{
  const s=stage(), a=client(0)
  record(s,a,frame(),20)
  assert.deepEqual(counts(s),{expected:2,missing:0,outstanding:1})
  assert.equal(record(s,a,frame(),21),'duplicate')
  assert.equal(record(s,a,frame(3),22),'gap')
  assert.deepEqual(counts(s),{expected:6,missing:1,outstanding:3})
  assert.equal(record(stage(),{id:0,last:3},frame(2),23),'reordered')
})

test('strict threshold includes replay and clock uncertainty',()=>{
  const s=stage()
  record(s,client(0),frame(),1012)
  assert.equal(latencyStatus(s.samples[0].latency,-2,2),'fail')
  assert.equal(latencyStatus(998,-2,2),'uncertain')
  assert.equal(latencyStatus(997,-2,2),'pass')
})

test('a live socket cannot revert to replay or send invalid phase metrics',()=>{
  const s=stage(), c=client(0)
  assert.equal(record(s,c,frame(1,true),20),undefined)
  assert.equal(record(s,c,frame(2),21),'instrumentation')
  const invalid={...timing,sqlite:{beginMs:0,statementMs:[-1],commitMs:1}}
  assert.equal(record(stage(),client(1),{...frame(),timing:invalid},22),'instrumentation')
})
