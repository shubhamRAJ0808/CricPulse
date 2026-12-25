import { model, parseObject } from './ai.mjs'

const outcomes = {
  0: 'Dot ball', 1: 'One run', 2: 'Two runs', 3: 'Three runs',
  4: 'Four', 6: 'Six', W: 'Wicket', Wd: 'Wide', Nb: 'No-ball',
}

// A closed grammar permits only these roles in this order. All cricket facts
// come from the simulator. Never save free-form names, verbs or numbers.
const matchup = /^(?:\{bowler\} (?:to|bowls to|delivers to|against) \{batter\}|\{batter\} (?:faces|against|versus|v) \{bowler\})$/
export function validTemplate(line) {
  if (typeof line !== 'string' || line.length > 90 || /[\r\n]/.test(line)) return false
  const parts = line.replace(/[.!]$/, '').split(/(?:[.!:] | [-\u2013\u2014] )/)
  return parts.length === 2 && parts.includes('{outcome}') && parts.some(p => matchup.test(p))
}

function render(line, b) {
  return line.replace('{batter}', b.bat).replace('{bowler}', b.bow).replace('{outcome}', outcomes[b.value])
}

function choose(lines, b, avoid) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[(b.seq + i) % lines.length]
    if (validTemplate(line) && !avoid.includes(render(line, b))) return render(line, b)
  }
}

// This read is local. A missing or damaged cache must never stop a delivery.
export function cachedComment(db, b, previous) {
  try {
    const rows = db.prepare('SELECT template FROM ai_templates WHERE outcome=? ORDER BY template').all(b.value)
    const lines = rows.map(r => r.template).filter(validTemplate)
    const text = choose(lines, b, [previous?.commentary]) || choose(lines, b, [])
    if (text) Object.assign(b, { commentary: text, commentarySource: 'cached_ai_template', generated: true })
    return lines.length
  } catch {
    return 0
  }
}

export const templateInstruction = 'Compose distinct cricket commentary templates in the JSON field "templates" (array of strings). ' +
  'Each string must contain the literal tokens {outcome}, {batter} and {bowler} exactly once. Never substitute the values. ' +
  'Use two clauses in either order separated by ": ", ". ", "! " or " - ". ' +
  'One clause is {outcome}. The other is {bowler} to {batter}, {bowler} bowls to {batter}, ' +
  '{bowler} delivers to {batter}, {batter} faces {bowler} or {batter} against {bowler}. ' +
  'End with . or !. Example: "{bowler} to {batter}: {outcome}!" No other words.'

export async function generateComment(env, b) {
  const fresh = env.LLM_COMMENTARY_MODE === 'fresh'
  const task = fresh ? 'ball:' + b.seq : 'templates:' + b.value
  const result = await model(env, 'commentary', templateInstruction + ' Return only the JSON object.', {
    count: fresh ? 1 : 4, outcome: outcomes[b.value],
    ...(fresh ? {batter: b.bat, bowler: b.bow, delivery: b.seq} : {}),
  }, task)
  applyTemplates(env, b, result)
}

function validatedLines(result) {
  const parsed = parseObject(result)
  const candidates = Array.isArray(parsed) ? parsed : parsed?.templates
  if (!Array.isArray(candidates) || candidates.length > 4) return []
  return [...new Set(candidates.filter(validTemplate))]
}

// Every accepted line is outcome-neutral. Only the simulator supplies facts.
export function templateCoverage(db) {
  const cache = new Map(Object.keys(outcomes).map(key => [key, []]))
  for (const {outcome, template} of db.prepare('SELECT outcome,template FROM ai_templates').all())
    if (validTemplate(template)) cache.get(outcome)?.push(template)
  return cache
}

export async function warmTemplates(env) {
  const db = env.DB.raw
  const cache = templateCoverage(db)
  const missing = [...cache.keys()].filter(key => !cache.get(key).length)
  if (!missing.length) return true
  let lines = [...new Set([...cache.values()].flat())].slice(0, 4)
  if (!lines.length) {
    const result = await model(env, 'commentary', templateInstruction +
      ' Make the templates reusable across all listed outcomes. Return only the JSON object.',
      {count:4, outcomes:missing.map(key => outcomes[key])}, 'templates:universal')
    lines = validatedLines(result)
  }
  if (!lines.length || !db.isOpen) return false
  env.DB.batch(missing.flatMap(key => lines.map(line =>
    env.DB.prepare('INSERT OR IGNORE INTO ai_templates(outcome,template) VALUES(?,?)').bind(key,line))))
  return true
}

export function applyTemplates(env, b, result) {
  const lines = validatedLines(result)
  if (!lines.length) return
  const fresh = env.LLM_COMMENTARY_MODE === 'fresh'
  const db = env.DB.raw
  // Publish templates and the optional delivery annotation in one durable commit.
  db.exec('SAVEPOINT commentary')
  try {
    const insert = db.prepare('INSERT OR IGNORE INTO ai_templates(outcome,template) VALUES(?,?)')
    for (const line of lines) insert.run(b.value, line)
    const nearby = db.prepare("SELECT coalesce(ai,json_extract(data,'$.commentary')) AS text FROM deliveries WHERE seq BETWEEN ? AND ?")
      .all(b.seq - 1, b.seq + 1)
    const text = choose(lines, b, nearby.map(r => r.text))
    if (text) {
      const source = fresh ? 'live_ai' : 'cached_ai_template'
      db.prepare("UPDATE deliveries SET ai=?,data=json_set(data,'$.commentarySource',?) WHERE seq=? AND ai IS NULL")
        .run(text, source, b.seq)
    }
    db.exec('RELEASE commentary')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK TO commentary; RELEASE commentary')
    throw error
  }
}
