import { pipeline } from 'node:stream/promises'
import http from 'node:http'
import { isIP } from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import webpush from 'web-push'
import { templateCoverage, warmTemplates } from './game/commentary.mjs'
import { hasModel } from './game/ai.mjs'
import { database } from './sqlite.mjs'
import { api, reconcileAdmin, tick, pages, tip, messages, ordinal, ranks } from './game/service.mjs'
import { limiter } from './game/limits.mjs'
import { period, total } from './game/cricket.mjs'

// Opt in only for explicitly trusted proxy addresses. Each proxy must
// overwrite X-Forwarded-For or append the address of its direct peer.
function clientAddress(req, trusted) {
  let peer = req.socket.remoteAddress
  const chain = (req.headers['x-forwarded-for'] || '').split(',')
  while (chain.length && trusted.has(peer)) {
    const next = chain.pop().trim()
    if (!isIP(next)) break
    peer = next
  }
  return peer
}

export async function start(options = {}) {
  const DB = database(options.file || process.env.DB_FILE || 'cricpulse.sqlite',
    options.env?.SQLITE_SYNCHRONOUS ?? process.env.SQLITE_SYNCHRONOUS)
  const env = { ...process.env, ...options.env, DB, allow: limiter(), moderating: new Map() }
  const journal = DB.raw.prepare('PRAGMA journal_mode').get().journal_mode
  const sync = DB.raw.prepare('PRAGMA synchronous').get().synchronous
  const covered = [...templateCoverage(DB.raw).values()].filter(lines => lines.length).length
  console.error('SQLite journal=%s synchronous=%s commentary=%d/9', journal, ['OFF','NORMAL','FULL','EXTRA'][sync], covered)
  await reconcileAdmin(env)
  const trusted = new Set((env.TRUSTED_PROXY_IPS || '').split(',').map(ip => ip.trim()).filter(ip => isIP(ip)))
  const defer = (p) => Promise.resolve(p).catch((e) => console.error(e.message))
  const web = fileURLToPath(new URL('./web/', import.meta.url))
  DB.raw.exec(
    'CREATE TABLE IF NOT EXISTS subscriptions (endpoint TEXT PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, data TEXT)',
  )
  DB.raw.prepare("INSERT OR IGNORE INTO settings VALUES('epoch',?)").run(crypto.randomUUID())
  env.epoch = DB.raw.prepare("SELECT data FROM settings WHERE key='epoch'").get().data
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
          clientAddress(req, trusted),
        )
        res.writeHead(response.status, Object.fromEntries(response.headers))
        await pipeline(response.body, res)
        return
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
      if (res.headersSent) return res.destroy()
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
  const event = (b, timing) => JSON.stringify({ type: 'ball', ...b, ballNumber: b.ball, ball: b, timing })
  const first = await tick(env, defer)
  let latest = first.seq
  let nextAt = first.at + period
  const timings = new Map()
  env.onCommitted = (seq, timing) => timings.set(seq, timing)
  let chatId = DB.raw.prepare('SELECT max(id) AS id FROM chat').get().id || 0

  // One writer per client. Awaiting ws.send's callback yields to socket backpressure.
  async function deliver(ws, data, seq, id) {
    if ((seq && seq <= ws.seq) || (id && id <= ws.chatId)) return
    if (ws.readyState !== 1) throw Error('Socket closed')
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => ws.terminate(), 30000)
      ws.send(data, { binary: false }, error => {
        clearTimeout(timeout)
        if (error) reject(error)
        else resolve()
      })
    })
    if (seq) ws.seq = seq
    if (id) ws.chatId = id
  }

  async function drain(ws) {
    ws.writing = true
    while (ws.pending.length) {
      const args = ws.pending.shift()
      ws.bytes -= args[3]
      await deliver(ws, ...args)
    }
    ws.writing = false
  }

  function enqueue(ws, data, seq = 0, id = 0, bytes = Buffer.byteLength(data)) {
    if (ws.readyState !== 1) return
    ws.bytes += bytes
    if (ws.pending.length >= 1024 || ws.bytes > 2 * 1024 * 1024)
      return ws.close(1013, 'Reconnect with cursor')
    ws.pending.push([data, seq, id, bytes])
    if (!ws.writing) drain(ws).catch(() => ws.terminate())
  }

  async function connect(ws, p) {
    ws.on('error', () => ws.terminate())
    ws.on('message', m => {
      if (m.toString() === 'ping') enqueue(ws, '{"type":"pong"}')
    })
    const through = tip(DB)
    ws.seq = p.has('since') ? Math.min(through, ordinal(p.get('since'))) : through
    ws.chatId = ordinal(p.get('chat'))
    ws.pending = []
    ws.bytes = 0
    ws.writing = true
    const chat = await messages(DB, ws.chatId)
    for await (const page of pages(DB, ws.seq, through))
      for (const b of page) await deliver(ws, event(b), b.seq, 0)
    for (const m of chat)
      await deliver(ws, JSON.stringify({ type: 'chat', message: m }), 0, m.id)
    await drain(ws)
  }

  function broadcast(data, seq = 0, id = 0) {
    // Share one UTF-8 encoding while preserving text frames and per-client backpressure.
    const payload = Buffer.from(data)
    for (const ws of wss.clients) enqueue(ws, payload, seq, id, payload.length)
  }
  env.onReport = report => broadcast(JSON.stringify({ type: 'report', report }))
  const head = DB.raw.prepare('SELECT seq FROM deliveries ORDER BY seq DESC LIMIT 1')
  const chatHead = DB.raw.prepare('SELECT max(id) AS id FROM chat')
  const updates = DB.raw.prepare(
    "SELECT seq,ai,json_extract(data,'$.commentarySource') AS source FROM deliveries WHERE seq>? AND ai IS NOT NULL")
  const generated = new Set()
  let lastAI = 0, timer, closed = false
  // Wake at the actual simulation deadline. Keep the old 80 ms ceiling
  // for admin advances, chat and writes made outside this scheduler.
  function schedule(retry = false) {
    if (!closed) timer = setTimeout(poll, retry ? 80 : Math.max(1, Math.min(80, nextAt - Date.now())))
  }
  async function poll() {
    let failed = false
    try {
      if (Date.now() >= nextAt || head.get().seq > latest) {
        const b = await tick(env, defer)
        nextAt = b.at + period
        const batches = b.seq === latest + 1 ? [[b]] : pages(DB, latest, b.seq)
        for await (const batch of batches) {
          for (const x of batch) {
            latest = x.seq
            // Only live broadcasts have a transmission timestamp. Cursor
            // replay deliberately carries the original ball without a new one.
            const timing = { ...timings.get(x.seq), broadcastAt: Date.now() }
            timings.delete(x.seq)
            broadcast(event(x, timing), x.seq)
            if (x.wicket) defer(notify(x))
            if (x.ended || x.endOver)
              broadcast(JSON.stringify({ type: 'leaderboard', leaderboard: await ranks(DB) }))
          }
        }
      }
      if (!wss.clients.size) return
      if (chatHead.get().id > chatId) {
        for (const m of await messages(DB, chatId)) {
          chatId = m.id
          broadcast(JSON.stringify({ type: 'chat', message: m }), 0, m.id)
        }
      }
      if ((env.LLM_API_KEY || env.LLM_LOCAL) && Date.now() - lastAI > 400) {
        lastAI = Date.now()
        for (const c of updates.all(latest - 10)) {
          if (!generated.has(c.seq)) {
            broadcast(JSON.stringify({ type: 'commentary', seq: c.seq, text: c.ai, commentarySource: c.source || 'live_ai' }))
            generated.add(c.seq)
          }
        }
        for (const seq of generated) if (seq < latest - 10) generated.delete(seq)
      }
    } catch (e) {
      failed = true
      console.error(e.message)
    } finally {
      schedule(failed)
    }
  }
  schedule()
  await new Promise((resolve, reject) =>
    server
      .once('error', reject)
      .listen(options.port ?? Number(process.env.PORT || 3000), options.host || '0.0.0.0', resolve),
  )
  // Defer network access until after startup. Only retry while coverage is incomplete.
  let warmTimer
  async function warm() {
    if (closed) return
    try {
      if (await warmTemplates(env)) {
        if (!closed) console.error('Validated commentary coverage 9/9')
        return
      }
    } catch {
      if (!closed) console.warn('Commentary warm-up unavailable')
    }
    if (!closed && hasModel(env)) warmTimer = setTimeout(warm, 60000).unref()
  }
  if (covered < 9 && (covered || hasModel(env))) warmTimer = setTimeout(warm, 0).unref()
  return {
    server,
    DB,
    url: 'http://127.0.0.1:' + server.address().port,
    close: async () => {
      closed = true
      clearTimeout(warmTimer)
      clearTimeout(timer)
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      await new Promise((r) => server.close(r))
      DB.raw.close()
    },
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  start().then(({ url }) => console.log('CricPulse ready at ' + url))
