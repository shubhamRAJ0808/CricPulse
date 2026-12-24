import { database } from '../sqlite.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { simulate } from '../game/cricket.mjs'
import { answer } from '../game/analyst.mjs'

function fixture(rolls) {
  const balls = []
  for (const roll of rolls) balls.push(simulate(balls.at(-1), balls.length, () => roll))
  return balls
}

const rolls = [0.01, 0.97, 0.9, 0.5, 0.97, 0.9, 0.2, 0.04, 0.5]
const balls = fixture(rolls)
const chase = fixture([...rolls, ...Array(112).fill(0.2), 0.9])
const no = /can’t verify/
for (const [question, expected, data = balls] of [
  ['Abhi score kya hai?', /Australia are 23\/1/],
  ['Travis Head ne kitne run banaye?', /Travis Head scored 11 off 4/],
  ['Sabse zyada runs kisne banaye?', /Travis Head with 11 off 4/],
  ['Bumrah ne kitne wicket liye?', /0 wickets for 22/],
  ['Kitne wickets gire hain?', /lost 1 wicket/],
  ['India ko jeetne ke liye kitne runs chahiye?', /need 20 runs from 119 balls/, chase],
  ['Pichle over mein kya hua?', /Over 1 brought 22 runs/],
  ['Kitne chauke lage?', /2 fours/],
  ['Abhi batting kaun kar raha hai?', /Mitchell Marsh and Josh Inglis/],
  ['Kaun jeetega?', no],
  ['Smith ne kitne runs banaye?', no],
  ['Who is the top scorer?', /Travis Head with 11 off 4/],
  ['Who hit the most sixes?', /Travis Head with 1 six and Mitchell Marsh with 1 six/],
  ['Most fours?', /Travis Head.*Mitchell Marsh/],
  ['How many runs did Head score?', /Travis Head scored 11 off 4/],
  ["Travis Head's strike rate?", /275\.00/],
  ['How many wickets has Arshdeep Singh taken?', /1 wicket for 1 run in 0.2/],
  ["Bumrah's bowling figures?", /0 wickets for 22 runs in 1.0/],
  ['Who is batting?', /Mitchell Marsh and Josh Inglis/],
  ['Who is bowling?', /Arshdeep Singh is bowling/],
  ['How many extras?', /1 extra/],
  ['Current partnership?', /worth 1 run/],
  ['Both teams scores?', /Australia are 23\/1.*India are 4\/0/, chase],
  ['Current run rate?', /17\.25/],
  ['Required run rate?', /1\.01/, chase],
  ['Last completed over?', /Over 1 brought 22 runs and 0 wickets/],
  ['How many runs does Australia need to win?', no, chase],
  ['How many wickets did India take?', /India took 1 wicket/, chase],
  ['How many wickets did India lose?', /India have lost 0 wickets/, chase],
  ['Who is bowling for India?', /Arshdeep Singh is bowling/],
  ['Who took the most wickets for India?', /Arshdeep Singh with 1 wicket/],
  ['How many runs did Head score for Australia?', /Travis Head scored 11/],
  ['Required and current run rates?', /24.00.*1.01/, chase],
  ['Target for India?', /Target: 24/, chase.slice(0, -1)],
  ['Who leads with the bat?', /Travis Head/],
  ['What is the target?', /Target: 24/, chase],
  ['How many runs left?', /need 20 runs from 119 balls/, chase],
  ['Match highlights', /Australia:.*India:/, chase],
  ['Who is on strike?', /Mitchell Marsh is on strike/],
  ['Most sixes and fours?', /Sixes: Travis Head.*Mitchell Marsh.*Fours: Travis Head.*Mitchell Marsh/],
  ['How many fours?', /2 fours/],
  ['Score for India?', no],
  ['How many runs did Rohit Sharma score?', no, chase],
  ['How many runs did Smith score?', no],
  ['Singh wickets?', no],
  ['Mitchell runs?', no],
  ['Starc bowling figures?', no],
  ['Who will win?', no],
  ['Most sixes vs India?', no],
  ['Did Head score 90?', no],
  ['Head runs for India?', no],
  ['What is the weather?', no],
  ['Current run rate?', /unavailable/, balls.slice(0, 1)],
  ['Head strike rate?', /unavailable/, balls.slice(0, 1)],
  ['Last over summary', /completed over yet/, balls.slice(0, 3)],
  ['Required rate?', /not been set/],
  ['Who is the top scorer?', no, []],
]) test('Ask Pulse: ' + question, async () => assert.match(await answer({}, question, data), expected))

test('deterministic questions bypass the provider, unsupported model choices fail closed', async t => {
  const provider = t.mock.method(global, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: 'score' } }] }))
  const env = { LLM_LOCAL: true, DB: database(':memory:') }
  t.after(() => env.DB.raw.close())
  assert.match(await answer(env, 'Top scorer?', balls), /Travis Head/)
  assert.match(await answer(env, 'What is Smith scoring?', balls), no)
  assert.equal(provider.mock.callCount(), 0)
  assert.match(await answer(env, 'Who has the batting lead?', balls), no)
  assert.equal(provider.mock.callCount(), 1)
  provider.mock.mockImplementation(async () => Response.json({ choices: [{ message: { content: 'top' } }] }))
  assert.match(await answer(env, 'Who has the batting lead?', balls), /Travis Head/)
  provider.mock.mockImplementation(async () => Response.json({ choices: [{ message: { content: 'rate' } }] }))
  assert.match(await answer(env, 'Abhi scoring ki raftaar kya hai?', balls), /17\.25/)
  assert.match(await answer(env, 'How fast are they scoring?', balls), /17\.25/)
})
