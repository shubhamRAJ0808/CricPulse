import { simulate, period, buckets, nextPick, group } from './cricket.mjs'
import { abuse, answer, report } from './analyst.mjs'
import { hasModel } from './ai.mjs'
import { cachedComment, generateComment } from './commentary.mjs'
const sql = (db, s, ...args) => (args.length ? db.prepare(s).bind(...args) : db.prepare(s))
export const row = (db, s, ...args) => sql(db, s, ...args).first()
export const list = async (db, s, ...args) => (await sql(db, s, ...args).all()).results
const json = (obj, status = 200) =>
  Response.json(obj, { status, headers: { 'Cache-Control': 'no-store' } })
function check(condition, error, status = 400) {
  if (!condition) throw Object.assign(new Error(error), { status })
}
const hex = (arr) => Array.from(new Uint8Array(arr), (n) => n.toString(16).padStart(2, '0')).join('')
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)))
const bytes = (s) => new TextEncoder().encode(s)
const digest = async (s) => hex(await crypto.subtle.digest('SHA-256', bytes(s)))
async function hash(password, salt) {
  const key = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits'])
  return hex(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: bytes(salt), iterations: 100000, hash: 'SHA-256' },
      key,
      256,
    ),
  )
}
// Reconcile persisted sessions before accepting traffic. Fan sessions and
// administrator sessions with unchanged credentials survive a restart.
export async function reconcileAdmin(env) {
  const db = env.DB.raw
  env.ADMIN_EMAIL = env.ADMIN_EMAIL?.trim().toLowerCase()
  for (const admin of db.prepare("SELECT id,email,salt,hash FROM fans WHERE role='admin'").all()) {
    const active = env.ADMIN_EMAIL === admin.email && env.ADMIN_PASSWORD
    if (active && await hash(env.ADMIN_PASSWORD, admin.salt) === admin.hash) continue
    db.prepare('DELETE FROM sessions WHERE uid=?').run(admin.id)
    if (active) {
      const salt = random()
      db.prepare('UPDATE fans SET salt=?,hash=? WHERE id=?')
        .run(salt, await hash(env.ADMIN_PASSWORD, salt), admin.id)
    }
  }
}

async function auth(db, env, path, body) {
  const { email: raw, password, name } = body
  const email = String(raw || '')
    .trim()
    .toLowerCase()
  check(email.length < 255 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid email.')
  check(
    typeof password === 'string' && password.length >= 6 && password.length <= 200,
    'Use a password of 6–200 characters.',
  )
  const signup = path.endsWith('signup')
  const admin = env.ADMIN_EMAIL?.toLowerCase() === email && !!env.ADMIN_PASSWORD
  if (admin) check(!signup && password === env.ADMIN_PASSWORD, 'This account is reserved.', 403)
  if (signup || admin) {
    check(
      admin || (typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 40),
      'Enter a name of up to 40 characters.',
    )
    const salt = random()
    const r = await sql(
      db,
      'INSERT OR IGNORE INTO fans(id,name,email,salt,hash,role) VALUES(?,?,?,?,?,?)',
      crypto.randomUUID(),
      admin ? 'Match admin' : name.trim(),
      email,
      salt,
      await hash(password, salt),
      admin ? 'admin' : 'fan',
    ).run()
    check(!signup || r.meta.changes, 'This email already has an account.', 409)
  }
  const u = await row(db, 'SELECT * FROM fans WHERE email=?', email)
  check(
    u &&
      ((admin && u.role === 'admin') ||
        (!admin && u.role === 'fan' && (await hash(password, u.salt)) === u.hash)),
    'Email or password is incorrect.',
    401,
  )
  const token = random()
  await sql(
    db,
    'INSERT INTO sessions VALUES(?,?,?)',
    await digest(token),
    u.id,
    Date.now() + 7 * 86400000,
  ).run()
  return json({ token, user: { id: u.id, email, name: u.name, role: u.role } })
}
export const readBall = (r) => ({
  commentarySource: r.ai ? 'live_ai' : 'local_fallback',
  ...JSON.parse(r.data),
  ...(r.ai ? { commentary: r.ai, generated: true } : {}),
})
export function tip(db) {
  return db.raw.prepare('SELECT max(seq) AS seq FROM deliveries').get().seq || 0
}

// A fixed inclusive upper bound separates the snapshot from later broadcasts.
export async function* pages(db, since, through = tip(db)) {
  while (since < through) {
    const rows = await list(db,
      'SELECT seq,data,ai FROM deliveries WHERE seq>? AND seq<=? ORDER BY seq LIMIT 128',
      since, through)
    if (!rows.length) return
    since = rows.at(-1).seq
    yield rows.map(readBall)
    await new Promise(resolve => setImmediate(resolve))
  }
}

async function* ballJSON(db, since, through, metadata) {
  yield '{"balls":['
  let separator = ''
  for await (const page of pages(db, since, through)) {
    yield separator + page.map(b => JSON.stringify(b)).join(',')
    separator = ','
  }
  yield metadata ? '],' + JSON.stringify(metadata).slice(1) : ']}'
}

function ballResponse(db, since, through, metadata) {
  return new Response(ballJSON(db, since, through, metadata), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

const history = async (db, g) =>
  (await list(db, 'SELECT data,ai FROM deliveries WHERE game=? ORDER BY seq', g)).map(readBall)
export const messages = (db, since = 0) =>
  list(
    db,
    'SELECT * FROM (SELECT c.id, f.name,c.uid,c.message AS text,c.at FROM chat c JOIN fans f ON f.id=c.uid WHERE c.id>? ORDER BY c.id DESC LIMIT 80) ORDER BY id',
    since,
  )
export async function ranks(db) {
  return list(
    db,
    'SELECT f.id,f.name,sum(p.points) AS points,count(p.points) AS played,sum(p.points=10) AS hits FROM picks p JOIN fans f ON p.uid=f.id WHERE p.points IS NOT NULL GROUP BY f.id ORDER BY points DESC,hits DESC,played,f.name LIMIT 100',
  )
}
// Identical contenders compute identical deliveries from a private per-installation
// seed. Unique sequence numbers arbitrate concurrent requests on different workers.
function draw(seed, seq) {
  let v = (seed + Math.imul(seq, 0x9e3779b9)) | 0
  v = Math.imul(v ^ (v >>> 16), 0x21f0aaad)
  v = Math.imul(v ^ (v >>> 15), 0x735a2d97)
  return ((v ^ (v >>> 15)) >>> 0) / 4294967296
}
export async function summarize(env, b) {
  const db = env.DB
  const { summary, source } = await report(
    env,
    (await history(db, b.game)).filter((x) => x.innings === b.innings),
  )
  await sql(
    db,
    'INSERT OR REPLACE INTO reports(game,innings,summary,source) VALUES(?,?,?,?)',
    b.game,
    b.innings,
    JSON.stringify(summary), source,
  ).run()
  env.onReport?.({ game: b.game, innings: b.innings, summary: JSON.stringify(summary), source })
}
export async function tick(env, defer, force = false) {
  const db = env.DB
  const tickStartedAt = Date.now()
  const record = await row(db, 'SELECT data,ai FROM deliveries ORDER BY seq DESC LIMIT 1')
  let last = record ? readBall(record) : null
  const now = Date.now()
  if (last && !force && now - last.at < period) return last
  if (!last)
    await sql(
      db,
      'INSERT OR IGNORE INTO timeline VALUES(1,?,?)',
      now - 180 * period,
      crypto.getRandomValues(new Uint32Array(1))[0],
    ).run()
  const clock = await row(db, 'SELECT * FROM timeline WHERE id=1')
  const incoming = []
  const generated = []
  // After an unobserved worker suspension, resume the clock with bounded work.
  let due = last ? last.at + period : clock.origin
  if (now - due > 250 * period) due = now - 180 * period
  if (force && due > now) due = now
  while (due <= now) {
    const roll = draw(clock.extra, (last?.seq || 0) + 1)
    last = simulate(last, due, () => roll)
    if (env.onCommitted) generated.push(Date.now())
    incoming.push(last)
    due += period
  }
  const live = record && incoming.length === 1
  let variants = 0
  for (const [i, ball] of incoming.entries())
    variants = cachedComment(db.raw, ball, i ? incoming[i-1] : record && readBall(record))
  const ops = []
  for (let i = 0; i < incoming.length; i += 18) {
    const pack = incoming.slice(i, i + 18)
    ops.push(
      sql(
        db,
        'INSERT OR IGNORE INTO deliveries(seq,game,at,data) VALUES ' +
          pack.map(() => '(?,?,?,?)').join(','),
        ...pack.flatMap((b) => [b.seq, b.game, b.at, JSON.stringify(b)]),
      ),
    )
  }
  for (const b of incoming) {
    if (b.endOver || b.ended) {
      const i = group(b.overRuns)
      ops.push(
        sql(
          db,
          "UPDATE picks SET runs=?,points=CASE WHEN bucket=? THEN 10 WHEN bucket='6-10' OR ?=1 THEN 3 ELSE 0 END WHERE game=? AND innings=? AND over=? AND points IS NULL",
          b.overRuns,
          buckets[i],
          i,
          b.game,
          b.innings,
          b.over,
        ),
      )
      // The innings can end on ball six while a pick for the next over is open.
      if (b.ended)
        ops.push(
          sql(
            db,
            'DELETE FROM picks WHERE game=? AND innings=? AND over>? AND points IS NULL',
            b.game,
            b.innings,
            b.over,
          ),
        )
    }
  }
  if (ops.length) {
    const batchStartedAt = Date.now()
    const writes = await db.batch(ops)
    if (env.onCommitted && writes[0].meta.changes) {
      const committedAt = Date.now()
      for (const [i, b] of incoming.entries()) {
        env.onCommitted(b.seq, { tickStartedAt, generatedAt: generated[i], batchStartedAt, committedAt, sqlite: writes.sqlite })
      }
    }
    if (live && writes[0].meta.changes && hasModel(env)) {
      // Let the tick return before scheduling any network or quota work.
      const later = fn => defer(new Promise(resolve => setImmediate(resolve)).then(() => fn(env, last)).catch(() => {}))
      if (last.ended) later(summarize)
      if (variants < 3 || env.LLM_COMMENTARY_MODE === 'fresh') later(generateComment)
    }
    if (!writes[0].meta.changes)
      last = readBall(await row(db, 'SELECT data,ai FROM deliveries ORDER BY seq DESC LIMIT 1'))
  }
  return last
}
export const ordinal = (s) => (Number.isSafeInteger(+s) && +s >= 0 ? +s : 0)
export async function api(request, env, defer, peer = 'local') {
  try {
    const url = new URL(request.url),
      path = url.pathname,
      post = request.method === 'POST',
      db = env.DB
    // A small clock sample must never advance the simulation or schedule AI.
    if (!post && path === '/api/clock') return json({ seq: tip(db), now: Date.now() })
    if (path === '/api/health') return json({ status: 'ok' })
    let body = {}
    if (post) {
      const raw = await request.text()
      check(raw.length <= 4096, 'Request too large.', 413)
      try {
        body = JSON.parse(raw || '{}')
      } catch {
        check(false, 'Invalid JSON.')
      }
      check(body && typeof body === 'object', 'Invalid request.')
    }
    if (post && ['/api/auth/signup', '/api/auth/login'].includes(path)) {
      const login = path.endsWith('/login')
      check(env.allow(path + ':' + peer, login ? 60 : 10), 'Too many attempts. Try again in a minute.', 429)
      if (login) {
        const email = String(body.email || '').trim().toLowerCase().slice(0, 255)
        check(env.allow('login:' + peer + ':' + email, 8), 'Too many login attempts. Try again in a minute.', 429)
      }
      return await auth(db, env, path, body)
    }
    const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1]
    const key = token ? await digest(token) : null
    const user = key
      ? await row(
          db,
          'SELECT f.id,f.name,f.email,f.role FROM fans f JOIN sessions s ON s.uid=f.id WHERE digest=? AND expires>?',
          key,
          Date.now(),
        )
      : null
    if (path === '/api/auth/logout' && post) {
      if (key) await sql(db, 'DELETE FROM sessions WHERE digest=?', key).run()
      return json({ ok: true })
    }
    if (path === '/api/me') {
      check(user, 'Please sign in again.', 401)
      return json({ user })
    }
    const route = path.split('/')[4]
    check(
      path === '/api/matches' || /^\/api\/matches\/demo(\/[^/]+)?$/.test(path),
      'Match not found.',
      404,
    )
    if ((post && !['ask'].includes(route)) || route === 'picks') check(user, 'Sign in to continue.', 401)
    if (post && route === 'simulate') {
      check(user.role === 'admin', 'Admin only.', 403)
      return json({ ball: await tick(env, defer, true) })
    }
    if (post && route === 'ask')
      check(env.allow(user ? 'ask:user:' + user.id : 'ask:peer:' + peer, 20),
        'Too many questions. Try again in a minute.', 429)
    const b = await tick(env, defer)
    if (!post) {
      if (path === '/api/matches')
        return json({
          matches: [
            {
              id: 'demo',
              name: 'India vs Australia',
              teams: ['India', 'Australia'],
              status: 'live',
              seq: b.seq,
              scoreboard: b,
              score: b.score,
              wickets: b.wickets,
              overs: b.overs,
              runRate: b.runRate,
            },
          ],
        })
      if (route === 'balls')
        return ballResponse(db, ordinal(url.searchParams.get('since')), tip(db))
      if (route === 'chat')
        return json({ messages: await messages(db, ordinal(url.searchParams.get('since'))) })
      if (route === 'leaderboard') return json({ leaderboard: await ranks(db) })
      if (route === 'picks')
        return json({
          picks: await list(
            db,
            'SELECT * FROM picks WHERE uid=? ORDER BY game DESC,innings DESC,over DESC LIMIT 120',
            user.id,
          ),
        })
      if (route === 'sync') {
        const since = ordinal(url.searchParams.get('since'))
        const epoch = url.searchParams.get('epoch')
        const cursor = ordinal(url.searchParams.get('cursor'))
        const reset = Math.max(since, cursor) > b.seq || !!(epoch && epoch !== env.epoch)
        const [chat, reports] = await Promise.all([
          messages(db, reset ? 0 : ordinal(url.searchParams.get('chat'))),
          list(db, 'SELECT * FROM reports WHERE game=?', b.game),
        ])
        // A fresh snapshot starts just before the first delivery of this game.
        // A reconnect can span many games, so stream the same pages as /balls.
        const from = !since || reset
          ? db.raw.prepare('SELECT min(seq) AS first FROM deliveries WHERE game=?').get(b.game).first - 1
          : since
        return ballResponse(db, from, b.seq, {
          chat, reports, reset, epoch: env.epoch, seq: b.seq, now: Date.now(), model: hasModel(env),
        })
      }
    }
    if (post && route === 'predictions') {
      const p = nextPick(b)
      check(buckets.includes(body.bucket), 'Choose 0-5, 6-10 or 11+.')
      check(
        p.over === body.over && p.innings === body.innings && (!body.game || body.game === p.game),
        'This over is locked or not open yet.',
        409,
      )
      // Atomic check at insertion prevents a race with the first ball of the over.
      const r = await sql(
        db,
        'INSERT OR IGNORE INTO picks(uid,game,innings,over,bucket) SELECT ?,?,?,?,? WHERE (SELECT MAX(seq) FROM deliveries)=?',
        user.id,
        p.game,
        p.innings,
        p.over,
        body.bucket,
        b.seq,
      ).run()
      check(r.meta.changes, 'Already predicted or the match moved on. Refresh your pick.', 409)
      return json({ prediction: { ...p, bucket: body.bucket } })
    }
    if (post && route === 'chat') {
      const msg = typeof body.text === 'string' ? body.text.trim() : ''
      check(msg && msg.length <= 280, 'Use 1–280 characters.')
      const warning = 'Five messages in ten seconds. Take a short break.'
      // Reserve in-flight slots synchronously. Keep the conditional INSERT as
      // the final authority even if other writers commit during moderation.
      const pending = env.moderating
      const active = pending.get(user.id) || 0
      const recent = db.raw.prepare('SELECT count(*) AS n FROM chat WHERE uid=? AND at>?')
        .get(user.id, Date.now() - 10000).n
      check(active + recent < 5, warning, 429)
      check(env.allow('chat:' + user.id, 40), 'Too many chat attempts. Please pause.', 429)
      pending.set(user.id, active + 1)
      try {
        check(!(await abuse(env, msg)), 'Keep it friendly. Please rephrase that message.', 422)
        const now = Date.now()
        const res = await sql(
          db,
          'INSERT INTO chat(uid,message,at) SELECT ?,?,? WHERE (SELECT count(*) FROM chat WHERE uid=? AND at>?)<5',
          user.id, msg, now, user.id, now - 10000,
        ).run()
        check(res.meta.changes, warning, 429)
        return json({
          message: { id: res.meta.last_row_id, name: user.name, uid: user.id, text: msg, at: now },
        })
      } finally {
        const left = pending.get(user.id) - 1
        if (left) pending.set(user.id, left)
        else pending.delete(user.id)
      }
    }
    if (post && route === 'ask') {
      const q = body.question
      check(
        typeof q === 'string' && q.trim() && q.length <= 240,
        'Ask a question in 240 characters or fewer.',
      )
      const balls = await history(db, b.game)
      return json({
        answer: await answer(env, q, balls),
        seq: balls.at(-1).seq,
        overs: balls.at(-1).overs,
        innings: balls.at(-1).innings,
      })
    }
    return json({ error: 'Unknown endpoint.' }, 404)
  } catch (e) {
    if (!e.status) console.error(e.message)
    return json(
      { error: e.status ? e.message : 'Match service unavailable. Try again.' },
      e.status || 500,
    )
  }
}
