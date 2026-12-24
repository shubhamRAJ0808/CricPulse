import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { start } from '../server.mjs'

const offline = { LLM_LOCAL: '', LLM_API_KEY: '' }

test('production environment binds PORT and persists SQLite while retiring old administrator sessions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-config-'))
  const config = {
    PORT: '0', DB_FILE: join(dir, 'production.sqlite'),
    ADMIN_EMAIL: 'ops@example.test', ADMIN_PASSWORD: crypto.randomUUID(),
  }
  const original = {...process.env}
  Object.assign(process.env, config)
  let app
  t.after(async () => {
    await app?.close()
    for (const key of Object.keys(config)) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
    rmSync(dir, {recursive:true, force:true})
  })
  const boot = () => start({env:offline})
  const restart = async () => {
    await app.close()
    app = null
    app = await boot()
  }
  const post = (path, data, token) => fetch(app.url + '/api/' + path, {
    method:'POST', body:JSON.stringify(data), headers:token ? {Authorization:'Bearer ' + token} : {},
  })
  const login = password => post('auth/login', {email:config.ADMIN_EMAIL,password})
  const simulate = token => post('matches/demo/simulate', {}, token)
  app = await boot()
  assert.equal(app.server.address().address, '0.0.0.0')
  assert.notEqual(app.server.address().port, 3000)
  assert.equal((await simulate()).status, 401)
  const fan = await (await post('auth/signup', {name:'Fan', email:'fan@example.test', role:'admin',
    password:crypto.randomUUID()})).json()
  assert.equal((await simulate(fan.token)).status, 403)
  const admin = await (await login(config.ADMIN_PASSWORD)).json()
  assert.equal(admin.user.role, 'admin')
  const result = await simulate(admin.token)
  assert.equal(result.status, 200)
  const {ball} = await result.json()
  await restart()
  assert.ok(app.DB.raw.prepare('SELECT 1 FROM deliveries WHERE seq=?').get(ball.seq))
  assert.equal((await simulate(admin.token)).status, 200)
  process.env.ADMIN_PASSWORD = crypto.randomUUID()
  await restart()
  assert.equal((await simulate(admin.token)).status, 401)
  assert.equal((await login(config.ADMIN_PASSWORD)).status, 403)
  const next = await (await login(process.env.ADMIN_PASSWORD)).json()
  assert.equal((await simulate(next.token)).status, 200)
  process.env.ADMIN_PASSWORD = ''
  await restart()
  assert.equal((await simulate(next.token)).status, 401)
  assert.equal((await simulate(fan.token)).status, 403)
})

test('trusted reverse proxy forwards health, per-client limits and WebSocket replay', {timeout:15000}, async t => {
  const app = await start({host:'127.0.0.1',port:0,file:':memory:',
    env:{...offline, TRUSTED_PROXY_IPS:'127.0.0.1'}})
  const proxy = http.createServer((req,res) => {
    const headers = {...req.headers, 'x-forwarded-for': '192.0.2.1, ' + req.socket.remoteAddress}
    const upstream = http.request(app.url + req.url, {method:req.method,headers}, r => {
      res.writeHead(r.statusCode, r.headers)
      r.pipe(res)
    })
    req.pipe(upstream)
  })
  proxy.on('upgrade', (req,socket,head) => {
    const upstream = http.request(app.url + req.url, {headers:req.headers})
    upstream.on('upgrade', (res,peer,extra) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\n')
      for (const [name,value] of Object.entries(res.headers)) socket.write(name + ': ' + value + '\r\n')
      socket.write('\r\n')
      socket.write(extra)
      peer.write(head)
      socket.pipe(peer).pipe(socket)
    })
    upstream.end()
  })
  let ws
  t.after(async () => {
    ws?.terminate()
    proxy.close()
    await app.close()
  })
  proxy.listen(0,'127.0.0.1')
  await once(proxy,'listening')
  const base = 'http://127.0.0.1:' + proxy.address().port
  assert.equal((await fetch(base + '/api/health')).status, 200)
  assert.equal((await fetch(base + '/api/matches/demo/ask', {
    method:'POST', body:JSON.stringify({question:'Score?'}),
  })).status, 200)
  const seq = (await (await fetch(base + '/api/matches')).json()).matches[0].seq
  ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?matchId=demo&since=' + (seq - 1))
  const [data] = await once(ws,'message')
  assert.equal(JSON.parse(data).ball.seq, seq)
  ws.close()
  const ask = async ip => (await fetch(app.url + '/api/matches/demo/ask', {
    method:'POST', headers:{'X-Forwarded-For':ip}, body:JSON.stringify({question:'Score?'}),
  })).status
  for (let i=0; i<20; i++) assert.equal(await ask('192.0.2.4'), 200)
  assert.equal(await ask('192.0.2.9, 192.0.2.4'), 429)
  assert.equal(await ask('192.0.2.5'), 200)
})
