import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import webpush from 'web-push'
import { database } from './sqlite.mjs'
import { api, tick, after, messages, ordinal, ranks, list } from './game/service.mjs'
import { total } from './game/cricket.mjs'

export async function start(options = {}) {
  const DB = database(options.file || process.env.DB_FILE || 'cricpulse.sqlite')
  const env = { ...process.env, ...options.env, DB }
  const defer = (p) => Promise.resolve(p).catch((e) => console.error(e.message))
  const web = fileURLToPath(new URL('./web/', import.meta.url))
  DB.raw.exec(
    'CREATE TABLE IF NOT EXISTS subscriptions (endpoint TEXT PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, data TEXT)',
  )
  const setting = DB.raw.prepare("SELECT data FROM settings WHERE key='vapid'").get()
  const keys = setting ? JSON.parse(setting.data) : webpush.generateVAPIDKeys()
  if (!setting) DB.raw.prepare("INSERT INTO settings VALUES('vapid',?)").run(JSON.stringify(keys))
  webpush.setVapidDetails(
    env.PUSH_CONTACT || 'mailto:admin@example.org',
    keys.publicKey,
    keys.privateKey,
  )
  async function notify(b) {
    for (const row of DB.raw.prepare('SELECT * FROM subscriptions').all()) {
      const data = JSON.stringify({
        title: b.bat + ' out',
        text: b.bow + ' strikes · ' + total(b) + ' (' + b.overs + ')',
        seq: b.seq,
      })
      webpush.sendNotification(JSON.parse(row.data), data, { TTL: 45, timeout: 4000 }).catch((e) => {
        if ([404, 410].includes(e.statusCode))
          DB.raw.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(row.endpoint)
      })
    }
  }
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false })
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost'),
        p = url.pathname
      res.setHeader('X-Content-Type-Options', 'nosniff')
      if (p.startsWith('/api/')) {
        const chunks = []
        let size = 0
        for await (const c of req) {
          size += c.length
          if (size > 8192) {
            res.writeHead(413)
            return res.end()
          }
          chunks.push(c)
        }
        const body = Buffer.concat(chunks)
        if (p === '/api/push') {
          res.setHeader('Content-Type', 'application/json')
          if (req.method === 'POST') {
            const data = JSON.parse(body.toString())
            if (
              !/^https:\/\/(fcm\.googleapis\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//.test(
                data.endpoint,
              ) ||
              !data.keys?.auth ||
              !data.keys?.p256dh
            ) {
              res.writeHead(400)
              return res.end('{"error":"Unsupported push service."}')
            }
            DB.raw
              .prepare('INSERT OR REPLACE INTO subscriptions VALUES(?,?)')
              .run(data.endpoint, JSON.stringify(data))
          }
          return res.end(JSON.stringify({ publicKey: keys.publicKey }))
        }
        const response = await api(
          new Request(url, {
            method: req.method,
            headers: req.headers,
            body: body.length ? body : undefined,
          }),
          env,
          defer,
        )
        res.writeHead(response.status, Object.fromEntries(response.headers))
        return res.end(Buffer.from(await response.arrayBuffer()))
      }
      if (!/^\/[a-zA-Z0-9_\-.]*$/.test(p) || p === '/.' || p === '/..') {
        res.writeHead(404)
        return res.end()
      }
      const file = path.join(web, p === '/' ? 'index.html' : p.slice(1))
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404)
        return res.end('Not found')
      }
      const types = {
        '.html': 'text/html',
        '.css': 'text/css',
        '.js': 'text/javascript',
        '.woff2': 'font/woff2',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.svg': 'image/svg+xml',
        '.webmanifest': 'application/manifest+json',
        '.txt': 'text/plain',
      }
      res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream')
      res.setHeader('Cache-Control', 'no-cache')
      fs.createReadStream(file).pipe(res)
    } catch (e) {
      res.writeHead(400)
      res.end('Bad request')
    }
  })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname !== '/ws' || url.searchParams.get('matchId') !== 'demo') return socket.destroy()
    wss.handleUpgrade(req, socket, head, (ws) =>
      connect(ws, url.searchParams).catch(() => ws.terminate()),
    )
  })
  const event = (b) => JSON.stringify({ type: 'ball', ...b, ballNumber: b.ball, ball: b })
  function send(ws, data) {
    if (ws.readyState !== 1) return
    if (ws.bufferedAmount > 4e6) return ws.close(1013, 'Reconnect with cursor')
    ws.send(data)
  }
  let latest = (await tick(env, defer)).seq
  let chatId = DB.raw.prepare('SELECT max(id) AS id FROM chat').get().id || 0
  async function connect(ws, p) {
    ws.on('error', () => ws.terminate())
    ws.on('message', (m) => {
      if (m.toString() === 'ping') send(ws, '{"type":"pong"}')
    })
    ws.seq = ordinal(p.get('since'))
    ws.chatId = ordinal(p.get('chat'))
    // Queue live updates behind the database replay, then drain in process order.
    ws.queue = []
    for (const b of await after(DB, ws.seq)) deliver(ws, event(b), b.seq, 0)
    for (const m of await messages(DB, ws.chatId))
      deliver(ws, JSON.stringify({ type: 'chat', message: m }), 0, m.id)
    for (const args of ws.queue) deliver(ws, ...args)
    ws.queue = null
  }
  function deliver(ws, data, seq, id) {
    if ((seq && seq <= ws.seq) || (id && id <= ws.chatId)) return
    send(ws, data)
    if (seq) ws.seq = seq
    if (id) ws.chatId = id
  }
  function broadcast(data, seq = 0, id = 0) {
    for (const ws of wss.clients) {
      if (ws.queue) ws.queue.push([data, seq, id])
      else deliver(ws, data, seq, id)
    }
  }
  let working = false,
    lastAI = 0
  const generated = new Set()
  const timer = setInterval(async () => {
    if (working) return
    working = true
    try {
      const b = await tick(env, defer)
      if (b.seq > latest) {
        for (const x of b.seq === latest + 1 ? [b] : await after(DB, latest)) {
          latest = x.seq
          broadcast(event(x), x.seq)
          if (x.wicket) defer(notify(x))
          if (x.ended || x.endOver)
            broadcast(JSON.stringify({ type: 'leaderboard', leaderboard: await ranks(DB) }))
        }
      }
      if (!wss.clients.size) return
      for (const m of await messages(DB, chatId)) {
        chatId = m.id
        broadcast(JSON.stringify({ type: 'chat', message: m }), 0, m.id)
      }
      if ((env.LLM_API_KEY || env.LLM_LOCAL) && Date.now() - lastAI > 400) {
        lastAI = Date.now()
        for (const c of await list(
          DB,
          'SELECT seq,ai FROM deliveries WHERE seq>? AND ai IS NOT NULL',
          latest - 10,
        )) {
          if (!generated.has(c.seq)) {
            broadcast(JSON.stringify({ type: 'commentary', seq: c.seq, text: c.ai }))
            generated.add(c.seq)
          }
        }
        for (const seq of generated) if (seq < latest - 10) generated.delete(seq)
      }
    } catch (e) {
      console.error(e.message)
    } finally {
      working = false
    }
  }, 80)
  await new Promise((resolve, reject) =>
    server
      .once('error', reject)
      .listen(options.port ?? Number(process.env.PORT || 3000), options.host || '0.0.0.0', resolve),
  )
  return {
    server,
    DB,
    url: 'http://127.0.0.1:' + server.address().port,
    close: async () => {
      clearInterval(timer)
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      await new Promise((r) => server.close(r))
      DB.raw.close()
    },
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  start().then(({ url }) => console.log('CricPulse ready at ' + url))
