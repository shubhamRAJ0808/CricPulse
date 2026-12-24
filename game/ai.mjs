const day = 86_400_000
const minute = 60_000
const services = new WeakMap()
const local = env => /^(1|true)$/i.test(String(env.LLM_LOCAL))
export const hasModel = env => !!env.LLM_API_KEY?.trim() || local(env)

function limit(value, fallback, max, min = 0) {
  if (value == null || value === '' || !Number.isSafeInteger(+value)) return fallback
  return Math.max(min, Math.min(max, +value))
}

function config(env) {
  const ollama = local(env)
  const daily = limit(env.LLM_DAILY_LIMIT, 85, 85)
  const caps = {}
  // Each feature owns a slice. Even with custom ceilings, preserve capacity
  // for the three foreground/recap features before allowing background work.
  let available = daily
  for (const [name, share] of Object.entries({ask: 30, moderation: 25, summary: 12})) {
    const base = Math.floor(share * daily / 85)
    caps[name] = limit(env['LLM_' + name.toUpperCase() + '_LIMIT'], base, base)
    available -= caps[name]
  }
  caps.commentary = limit(env.LLM_COMMENTARY_LIMIT, available, available)
  return {
    daily, caps, ollama,
    url: env.LLM_URL || (ollama ? 'http://127.0.0.1:11434/v1/chat/completions'
      : 'https://api.groq.com/openai/v1/chat/completions'),
    model: env.LLM_MODEL || (ollama ? 'qwen2.5:1.5b' : 'openai/gpt-oss-20b'),
    rpm: limit(env.LLM_REQUESTS_PER_MINUTE, 5, 85),
    tpm: limit(env.LLM_TOKENS_PER_MINUTE, 8000, 1_000_000),
    concurrency: limit(env.LLM_CONCURRENCY, 2, 8, 1),
    timeout: limit(env.LLM_TIMEOUT_MS, 8000, 25000, 100),
  }
}

// Groq reset values include compound durations such as 14m24s and 2.295s.
function duration(value) {
  if (!value) return 0
  if (/^\d+(\.\d+)?$/.test(value)) return Math.ceil(+value * 1000)
  const units = {ms: 1, s: 1000, m: minute, h: 3600000, d: day}
  let ms = 0
  for (const [, n, unit] of value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g))
    ms += +n * units[unit]
  return Math.ceil(ms)
}

function cooldown(res, now, tokens) {
  if (!res) return minute
  const get = name => res.headers.get(name)
  const retry = get('retry-after')
  let wait = retry && !/^\d+(\.\d+)?$/.test(retry)
    ? Math.max(0, Date.parse(retry) - now) || 0 : duration(retry)
  for (const [kind, minimum] of [['requests', 1], ['tokens', tokens]]) {
    const remaining = get('x-ratelimit-remaining-' + kind)
    if (remaining !== null && +remaining < minimum)
      wait = Math.max(wait, duration(get('x-ratelimit-reset-' + kind)) || minute)
  }
  if (res.status === 429 && !wait)
    wait = Math.max(minute, ...['requests', 'tokens'].map(k => duration(get('x-ratelimit-reset-' + k))))
  if (!res.ok && res.status !== 429) wait = Math.max(wait, res.status >= 500 ? minute : 3600000)
  return wait
}

function reserve(db, cfg, feature, tokens, task) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const now = Date.now()
    db.prepare('DELETE FROM ai_attempts WHERE at<=?').run(now - day)
    const rows = db.prepare('SELECT * FROM ai_attempts').all()
    const recent = rows.filter(r => r.at > now - minute)
    const blocked = db.prepare('SELECT until_ms FROM ai_backoff WHERE id=1').get()
    if (blocked?.until_ms > now || rows.length >= cfg.daily ||
        rows.filter(r => r.feature === feature).length >= cfg.caps[feature] ||
        recent.length >= cfg.rpm || recent.reduce((n, r) => n + r.tokens, tokens) > cfg.tpm ||
        rows.filter(r => r.busy_until > now).length >= cfg.concurrency ||
        (task && rows.some(r => r.task === task && r.at > now - 3600000))) return
    return db.prepare('INSERT INTO ai_attempts(feature,at,tokens,busy_until,task) VALUES(?,?,?,?,?)')
      .run(feature, now, tokens, now + cfg.timeout + 1000, task).lastInsertRowid
  } finally {
    db.exec('COMMIT')
  }
}

function createService(env) {
  const cfg = config(env)
  const db = env.DB.raw
  const pending = new Map()
  async function send(feature, body, tokens, task) {
    const url = new URL(cfg.url)
    if (url.protocol !== 'https:' && !(cfg.ollama && url.protocol === 'http:')) return ''
    const id = reserve(db, cfg, feature, tokens, task)
    if (!id) return ''
    let res
    try {
      res = await fetch(cfg.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(cfg.timeout),
        headers: {
          'Content-Type': 'application/json',
          ...(!cfg.ollama && env.LLM_API_KEY ? {Authorization: 'Bearer ' + env.LLM_API_KEY.trim()} : {}),
        },
        body,
      })
      if (!res.ok) {
        await res.body?.cancel()
        return ''
      }
      const choice = (await res.json())?.choices?.[0]
      const value = choice?.message?.content
      return (!choice?.finish_reason || choice.finish_reason === 'stop') &&
        typeof value === 'string' && value.length <= 2000 ? value.trim() : ''
    } finally {
      const now = Date.now()
      const wait = cooldown(res, now, tokens)
      if (wait) db.prepare('INSERT INTO ai_backoff VALUES(1,?) ON CONFLICT(id) DO UPDATE SET until_ms=max(until_ms,excluded.until_ms)')
        .run(now + wait)
      db.prepare('UPDATE ai_attempts SET busy_until=0,status=? WHERE id=?').run(res?.status ?? 0, id)
    }
  }
  return (feature, system, data, task) => {
    if (!Object.hasOwn(cfg.caps, feature)) return ''
    const messages = [{role: 'system', content: system}, {role: 'user', content: JSON.stringify(data)}]
    const body = JSON.stringify({
      model: cfg.model, messages,
      ...(cfg.ollama ? {max_tokens: 400} : {max_completion_tokens: 400}),
      ...(!cfg.ollama && /^(openai\/)?gpt-oss-(20|120)b$/.test(cfg.model) ? {reasoning_effort: 'low'} : {}),
    })
    // Bound prompt tokens conservatively by UTF-8 bytes plus framing and output.
    const tokens = Buffer.byteLength(body) + 512
    const key = task || feature + body
    if (!pending.has(key)) {
      const job = send(feature, body, tokens, task).catch(() => '').finally(() => pending.delete(key))
      pending.set(key, job)
    }
    return pending.get(key)
  }
}

export async function model(env, feature, system, data, task = null) {
  if (!hasModel(env) || !env.DB?.raw) return ''
  if (!services.has(env)) services.set(env, createService(env))
  return services.get(env)(feature, system, data, task)
}

// Some completed responses omit the closing array bracket immediately
// before the final object brace. Repair only that delimiter. Callers still
// validate every label, placeholder or fact against an explicit allowlist.
export function parseObject(reply) {
  try {
    return JSON.parse(reply)
  } catch {
    if (reply.endsWith('"}')) {
      try { return JSON.parse(reply.slice(0, -1) + ']}') } catch { /* reject */ }
    }
  }
}
