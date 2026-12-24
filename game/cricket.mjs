// All match state is reconstructed from ordered delivery records. The public over
// field is one-based; cricket notation counts completed overs and legal balls.
export const period = 2900
export const buckets = ['0-5', '6-10', '11+']
export const teams = ['Australia', 'India']
export const sides = [
  [
    'Travis Head',
    'Mitchell Marsh',
    'Josh Inglis',
    'Glenn Maxwell',
    'Tim David',
    'Marcus Stoinis',
    'Matthew Wade',
    'Pat Cummins',
    'Mitchell Starc',
    'Adam Zampa',
    'Josh Hazlewood',
  ],
  [
    'Abhishek Sharma',
    'Sanju Samson',
    'Tilak Varma',
    'Suryakumar Yadav',
    'Hardik Pandya',
    'Rinku Singh',
    'Axar Patel',
    'Ravi Bishnoi',
    'Arshdeep Singh',
    'Jasprit Bumrah',
    'Varun Chakravarthy',
  ],
]
export const overs = (n) => Math.floor(n / 6) + '.' + (n % 6)
export const rate = (r, n) => (n ? ((6 * r) / n).toFixed(2) : '0.00')
export const total = (b) => (b ? b.score + '/' + b.wickets : '0/0')
export const group = (n) => (n < 6 ? 0 : n < 11 ? 1 : 2)
export const points = (bucket, runs) => [10, 3, 0][Math.abs(buckets.indexOf(bucket) - group(runs))]
export function nextPick(b) {
  if (b.ended || b.over === 20)
    return { game: b.game + Number(b.innings === 2), innings: 3 - b.innings, over: 1 }
  return { game: b.game, innings: b.innings, over: b.over + 1 }
}
export const pickKey = (p) => [p.game, p.innings, p.over].join('/')
export function result(b) {
  if (!b.ended || b.innings === 1) return ''
  if (b.score >= b.target)
    return 'India won by ' + (10 - b.wickets) + ' wicket' + (b.wickets === 9 ? '' : 's')
  if (b.score === b.target - 1) return 'Match tied'
  return 'Australia won by ' + (b.target - b.score - 1) + ' run' + (b.target - b.score === 2 ? '' : 's')
}
export function headline(b) {
  if (b.innings === 1)
    return b.ended ? 'India need ' + (b.score + 1) + ' runs to win' : 'Australia are batting first'
  return (
    result(b) ||
    'India need ' +
      (b.target - b.score) +
      ' run' +
      (b.target - b.score === 1 ? '' : 's') +
      ' from ' +
      (120 - b.legalBalls) +
      ' ball' +
      (b.legalBalls === 119 ? '' : 's')
  )
}
export function simulate(prev, at, rand = Math.random) {
  const fresh = !prev || prev.ended
  const innings = fresh ? (prev ? 3 - prev.innings : 1) : prev.innings
  const game = (prev?.game || 0) + Number(fresh && innings === 1)
  const target = innings === 1 ? null : fresh ? prev.score + 1 : prev.target
  const old = fresh ? null : prev
  const before = old?.legalBalls || 0
  const over = Math.floor(before / 6) + 1
  const ball = (before % 6) + 1
  const [a, c] = old?.pair || [0, 1]
  const bat = sides[innings - 1][a],
    bow = sides[2 - innings][[9, 8, 7, 10, 5, 9, 8, 7, 10, 5, 9, 8, 7, 10, 5, 9, 8, 7, 10, 5][over - 1]]
  const roll = rand()
  const extra = roll < 0.023 ? 'Wd' : roll < 0.034 ? 'Nb' : ''
  const freeHit = old?.freeHit || false
  const wicket = !freeHit && roll >= 0.034 && roll < 0.079
  const legal = !extra
  const runs = extra
    ? 1
    : wicket || roll < 0.36
      ? 0
      : roll < 0.714
        ? 1
        : roll < 0.814
          ? 2
          : roll < 0.821
            ? 3
            : roll < 0.948
              ? 4
              : 6
  const wickets = (old?.wickets || 0) + Number(wicket)
  const legalBalls = before + Number(legal)
  const score = (old?.score || 0) + runs
  const endOver = legal && ball === 6
  const ended = legalBalls === 120 || wickets === 10 || (target !== null && score >= target)
  const pair = [wicket ? wickets + 1 : a, c]
  if (!extra && runs % 2) pair.reverse()
  if (endOver) pair.reverse()
  const value = wicket ? 'W' : extra || String(runs)
  const prose = {
    W: ['Bowled! ' + bow + ' breaks through.', 'Out! ' + bat + ' is bowled by ' + bow + '.'],
    0: [
      'A dot ball. No room for a single.',
      'No run. ' + bow + ' keeps ' + bat + ' quiet.',
      'Nothing added to the total.',
      'A dot for ' + bow + '.',
    ],
    1: ['One run from this delivery.', 'One run for ' + bat + '.', 'Just a single for ' + bat + '.'],
    2: [
      'Good running. They get back for two.',
      'Two more for ' + bat + '.',
      'A pair of runs added to the total.',
    ],
    3: ['They run hard for three.', 'Three runs for ' + bat + '.'],
    4: [
      'Four! ' + bat + ' finds the boundary.',
      'A boundary for ' + bat + '. Four more!',
      'Four runs! ' + bow + ' concedes a boundary.',
    ],
    6: [
      'Six! ' + bat + ' clears the rope.',
      'All the way for six!',
      'Six more for ' + bat + '. What a hit!',
    ],
    Wd: ['Wide. One extra and the ball must be bowled again.', 'Wide from ' + bow + '.'],
    Nb: ['No-ball. One extra.', 'No-ball from ' + bow + '.'],
  }
  const seq = (prev?.seq || 0) + 1
  return {
    seq,
    game,
    matchId: 'demo',
    innings,
    over,
    ball,
    label: over - 1 + '.' + ball,
    at,
    legal,
    legalBalls,
    overs: overs(legalBalls),
    runs,
    extra,
    wicket,
    score,
    wickets,
    runRate: Number(rate(score, legalBalls)),
    target,
    bat,
    bow,
    pair,
    freeHit: extra === 'Nb' || (extra === 'Wd' && freeHit),
    value,
    ended,
    endOver,
    overRuns: (old?.over === over ? old.overRuns : 0) + runs,
    commentarySource: 'local_fallback',
    commentary: prose[value][seq % prose[value].length],
  }
}
export function stats(balls) {
  const batting = {},
    bowling = {},
    byOver = [],
    outs = []
  let extras = 0,
    partnership = 0
  for (const b of balls) {
    const a = (batting[b.bat] ??= { name: b.bat, r: 0, n: 0, four: 0, six: 0, out: '' })
    const p = (bowling[b.bow] ??= { name: b.bow, r: 0, n: 0, w: 0, dots: 0 })
    if (b.extra) extras += b.runs
    else {
      a.n++
      a.r += b.runs
      p.n++
      if (!b.runs) p.dots++
    }
    p.r += b.runs
    if (b.runs === 4) a.four++
    if (b.runs === 6) a.six++
    if (b.wicket) {
      a.out = b.bow
      p.w++
      outs.push(b)
      partnership = 0
    } else partnership += b.runs
    byOver[b.over - 1] = b.overRuns
  }
  const last = balls.at(-1)
  if (last && !last.ended)
    for (const id of last.pair) {
      const name = sides[last.innings - 1][id]
      batting[name] ??= { name, r: 0, n: 0, four: 0, six: 0, out: '' }
    }
  return {
    batters: Object.values(batting),
    bowlers: Object.values(bowling),
    byOver,
    outs,
    extras,
    partnership,
    last,
  }
}
export function highlightOptions(balls) {
  const { batters, bowlers, byOver, last } = stats(balls)
  if (!last) return []
  const high = batters.sort((a, b) => b.r - a.r)[0],
    best = bowlers.sort((a, b) => b.w - a.w || a.r - b.r)[0]
  const max = Math.max(...byOver)
  const over = byOver.indexOf(max) + 1
  const faced = high.n + (high.n === 1 ? ' ball' : ' balls')
  const runs = max + (max === 1 ? ' run' : ' runs')
  return [
    [high.name + ' scored ' + high.r + ' from ' + faced + '.',
      high.name + ' led the batting with ' + high.r + ' off ' + faced + '.'],
    best.w ? [best.name + ' took ' + best.w + ' for ' + best.r + '.',
      best.name + ' finished with figures of ' + best.w + ' for ' + best.r + '.']
      : ['No wickets fell.', 'The batting side lost no wickets.'],
    ['The biggest over was over ' + over + ' with ' + runs + '.',
      'Over ' + over + ' produced ' + runs + ', the most in the innings.'],
  ]
}

export function highlights(balls) {
  return highlightOptions(balls).map(group => group[0])
}
