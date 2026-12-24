import { database } from '../sqlite.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { abuse } from '../game/analyst.mjs'

const abusive = [
  'You idiot!', 'f.u.c.k you', 'You a$$hole', 'kys', 'You moron', 'kill yourself',
  'you are a loser', 'b!tch', 'sh*t', 'chutiya', 'chuutiyaa', 'ch*tiya', 'madarchod',
  'behenchod', 'bhenchod', 'bhai tu bhosdike', 'gandu', 'bsdk', 'चूतिया है',
  'तू मादरचोद', 'बहनचोद', 'हरामी', 'तू कमीना है', 'गांडू', 'you i\u200bdiot',
]
const friendly = [
  'Good shot!', 'Class batting', 'No abuse please', 'Please report abusive messages',
  'Even the losers played well', 'BC Lions fan here', 'MC Stan supports India',
  'What a comeback!', 'That was a massive six', 'Nice bowling, Bumrah!',
  'Bhai kya shot hai!', 'Kya baat hai yaar', 'Aaj toh kamaal kar diya',
  'बहुत बढ़िया खेला', 'वाह क्या छक्का है!', 'भारत जीत सकता है', 'शानदार गेंदबाजी',
  'Mast hai!', 'The required rate is 7.4!', 'Shivam is a classic batter',
]
for (const [messages, blocked] of [[abusive, true], [friendly, false]])
  for (const text of messages)
    test('local moderation ' + (blocked ? 'blocks ' : 'allows ') + text, async () => {
      assert.equal(await abuse({}, text), blocked)
    })
test('moderation falls back safely when the provider is unavailable', async t => {
  const mock = t.mock.method(global, 'fetch', async () => { throw Error('offline') })
  const DB = database(':memory:')
  t.after(() => DB.raw.close())
  assert.equal(await abuse({ LLM_LOCAL: true, DB }, 'Shandaar shot'), false)
  assert.equal(await abuse({ LLM_LOCAL: true }, 'तू हरामी है'), true)
  assert.equal(mock.mock.callCount(), 1)
})
