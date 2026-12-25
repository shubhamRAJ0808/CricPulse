import React, { useId, useEffect, useRef, useState } from 'react'
import {
  Send,
  LockKeyhole,
  Target,
  MessageCircle,
  CheckCircle2,
  Timer,
  ChevronRight,
  Radio,
  Trophy,
  Info,
  RefreshCw,
  Mic,
  Sparkles,
} from 'lucide-react'
import { api, match } from './live'
import { teams, nextPick, pickKey, buckets, period } from '../game/cricket.mjs'
import { formatTime } from './Match'
export function Avatar({ name }) {
  const n = Array.from(name).reduce((n, x) => n + x.charCodeAt(0), 0)
  return (
    <span className={'avatar a' + (n % 4)}>
      {name
        .split(/\s+/)
        .slice(0, 2)
        .map((s) => s[0])
        .join('')
        .toUpperCase()}
    </span>
  )
}
export function Prediction({ b, user, show, offset, picks, refresh, toast, online }) {
  const p = nextPick(b)
  const id = pickKey(p),
    saved = picks.find((x) => pickKey(x) === id)
  const [choice, choose] = useState({}),
    [time, update] = useState(0),
    [busy, wait] = useState(false)
  const active = saved?.bucket || (choice.id === id ? choice.val : null)
  useEffect(() => {
    const tick = () =>
      update(
        Math.max(
          0,
          Math.ceil(
            (b.at +
              (b.ended || b.endOver ? 1 : 7 - b.ball + Number(!b.legal)) * period -
              offset -
              Date.now()) /
              1000,
          ),
        ),
      )
    tick()
    const timer = setInterval(tick, 250)
    return () => clearInterval(timer)
  }, [b.seq, offset])
  async function submit(val) {
    if (!user) return show('Sign in')
    if (!val || saved) return
    wait(true)
    try {
      await api(match + 'predictions', { ...p, bucket: val })
      toast('Prediction saved for over ' + p.over)
      await refresh()
    } catch (e) {
      toast(e.message)
      refresh()
    } finally {
      wait(false)
    }
  }
  return (
    <section className="card predict">
      <div className="split">
        <h2>
          <Target />
          Predict the over
        </h2>
        <button className="plain help" onClick={() => show('Scoring rules')} aria-label="Scoring rules">
          <Info />
        </button>
      </div>
      <p>
        How many runs will <b>{teams[p.innings - 1]}</b> score in <b>over {p.over}</b>
        {p.game !== b.game ? ' next match' : ''}?
      </p>
      <div className="choices">
        {buckets.map((val) => (
          <button
            key={val}
            disabled={!!saved || busy || !online}
            aria-pressed={active === val}
            onClick={() => choose({ id, val })}
          >
            {val.replace('-', '–')}
            <span>runs</span>
          </button>
        ))}
      </div>
      {saved ? (
        <div className="saved" role="status">
          <CheckCircle2 />
          Prediction saved · {saved.bucket} runs
        </div>
      ) : (
        <button
          className="primary"
          onClick={() => submit(active)}
          disabled={!online || busy || (!active && !!user)}
        >
          <LockKeyhole />
          {busy ? 'Saving…' : !online ? 'Offline' : user ? 'Lock prediction' : 'Sign in to predict'}
        </button>
      )}
      <div className="split hint">
        <span>
          <Timer /> {saved ? 'Locks' : 'Closes'} in ~{time}s
        </span>
        <button className="plain" onClick={() => show('Scoring rules')}>
          How to play <ChevronRight />
        </button>
      </div>
    </section>
  )
}
export function Chat({ user, show, chat, setChat, balls, online }) {
  const chatError = useId()
  const [draft, set] = useState(''),
    [sending, wait] = useState(false),
    [error, fail] = useState('')
  const box = useRef(null)
  const lastBig = balls.findLast((x) => x.runs >= 4 || x.wicket) || balls.at(-1)
  useEffect(() => {
    const el = box.current
    if (el) el.scrollTop = el.scrollHeight
  }, [chat.at(-1)?.id])
  async function send(e) {
    e.preventDefault()
    if (!user) return show('Sign in')
    if (!draft.trim() || sending) return
    wait(true)
    fail('')
    try {
      const { message } = await api(match + 'chat', { text: draft })
      setChat((old) => (old.some((x) => x.id === message.id) ? old : old.concat(message)))
      set('')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="card chat">
      <div className="split">
        <h2>
          <MessageCircle />
          Fan chat
        </h2>
        <span className="connected">
          <i />
          {online ? 'Live' : 'Offline'}
        </span>
      </div>
      <div ref={box} className="messages" role="log" aria-label="Fan chat messages" aria-live="polite" aria-relevant="additions">
        {!chat.length && (
          <>
            <div className="message">
              <span className="avatar bot">
                <Radio />
              </span>
              <div>
                <b>Pulse Bot</b>
                <small>{formatTime(lastBig.at)}</small>
                <p>
                  {lastBig.label} · {lastBig.commentary} {lastBig.bat} vs {lastBig.bow}.
                </p>
              </div>
            </div>
            <p className="quiet">Start the conversation with a match take.</p>
          </>
        )}
        {chat.map((m) => (
          <div key={m.id} className="message">
            <Avatar name={m.name} />
            <div>
              <b>
                {m.name}
                {user?.id === m.uid ? ' (you)' : ''}
              </b>
              <small>{formatTime(m.at)}</small>
              <p>{m.text}</p>
            </div>
          </div>
        ))}
      </div>
      <form className="inputline" onSubmit={send}>
        <input
          value={draft}
          disabled={!online || sending}
          maxLength={280}
          onChange={(e) => set(e.target.value)}
          placeholder={user ? 'Say something…' : 'Join the conversation…'}
          aria-label="Chat message"
          aria-invalid={!!error}
          aria-describedby={error ? chatError : undefined}
        />
        <button aria-label="Send message" disabled={!online || sending}>
          <Send />
        </button>
      </form>
      {error && (
        <p id={chatError} className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
export function History({ picks, user, show }) {
  const settled = picks.filter((x) => x.points !== null)
  const hits = settled.filter((x) => x.points === 10)
  let streak = 0
  for (const item of settled) {
    if (item.points !== 10) break
    streak++
  }
  return (
    <section className="card sectionPad">
      <h2>
        <Target />
        My predictions
      </h2>
      {user ? (
        <>
          <div className="nums">
            {[
              ['Recent points', settled.reduce((n, x) => n + x.points, 0)],
              [
                'Accuracy',
                settled.length ? Math.round((100 * hits.length) / settled.length) + '%' : '–',
              ],
              ['Streak', streak],
            ].map(([key, v]) => (
              <div key={key}>
                <small>{key}</small>
                <b>{v}</b>
              </div>
            ))}
          </div>
          <h3>Recent picks</h3>
          {!picks.length && (
            <p className="empty">
              Pick a range before the next over begins. Your results will appear here.
            </p>
          )}
          {picks.map((p) => (
            <div className="record" key={pickKey(p)}>
              <div>
                <b>
                  {teams[p.innings - 1]} · Over {p.over}
                </b>
                <small>
                  Match {p.game} · Your pick {p.bucket}
                </small>
              </div>
              <span>{p.runs != null ? p.runs + ' runs' : 'Pending'}</span>
              <strong>{p.points != null ? '+' + p.points : '–'}</strong>
            </div>
          ))}
        </>
      ) : (
        <div className="empty">
          <p>Sign in to track your predictions, accuracy and streak.</p>
          <button className="primary compact" onClick={() => show('Sign in')}>
            Sign in
          </button>
        </div>
      )}
    </section>
  )
}
export function Leaderboard({ b, user }) {
  const [data, change] = useState(null),
    [error, fail] = useState('')
  function load() {
    api(match + 'leaderboard')
      .then((r) => {
        change(r.leaderboard)
        fail('')
      })
      .catch((e) => fail(e.message))
  }
  useEffect(() => {
    load()
  }, [b.game, b.innings, b.over, b.endOver])
  return (
    <section className="card sectionPad">
      <div className="split">
        <h2>
          <Trophy />
          Leaderboard
        </h2>
        <button className="plain" aria-label="Refresh rankings" onClick={load}>
          <RefreshCw />
        </button>
      </div>
      <p className="sub">All demo matches · Updated after each over</p>
      {error ? (
        <p role="alert" className="error">{error}</p>
      ) : !data ? (
        <p>Loading rankings…</p>
      ) : data.length ? (
        <table>
          <thead>
            <tr>
              <th>Rank</th>
              <th className="fan">Fan</th>
              <th>Picks</th>
              <th>Hits</th>
              <th>Points</th>
            </tr>
          </thead>
          <tbody>
            {data.map((u, i) => (
              <tr className={u.id === user?.id ? 'mine' : ''} key={u.id}>
                <td>#{i + 1}</td>
                <td className="fan">
                  <div className="row">
                    <Avatar name={u.name} />
                    {u.name}
                  </div>
                </td>
                <td>{u.played}</td>
                <td>{u.hits}</td>
                <td>
                  <b>{u.points}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="empty">
          <Trophy />
          <h3>The first spot is open</h3>
          <p>Make a prediction. Rankings appear once the over is scored.</p>
        </div>
      )}
    </section>
  )
}
export function Analyst({ model }) {
  const [q, set] = useState(''),
    [messages, add] = useState([]),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [listening, listen] = useState(false)
  const mic = useRef(null),
    box = useRef(null)
  useEffect(() => () => mic.current?.abort(), [])
  useEffect(() => {
    box.current.scrollTop = box.current.scrollHeight
  }, [messages, busy])
  async function ask(question) {
    if (!question.trim() || busy) return
    wait(true)
    fail('')
    set('')
    try {
      const reply = await api(match + 'ask', { question })
      add((old) => [...old, { question, ...reply }])
    } catch (e) {
      set(question)
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  function voice() {
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Speech) return fail('Voice input isn’t supported in this browser. You can type below.')
    if (listening) {
      mic.current?.stop()
      return
    }
    try {
      const speech = (mic.current = new Speech())
      speech.lang = 'en-IN'
      speech.onend = () => listen(false)
      speech.onerror = () => fail('Couldn’t hear you. Check microphone access or type a question.')
      speech.onresult = (e) => {
        const question = e.results[0][0].transcript
        ask(question)
      }
      speech.start()
      listen(true)
      fail('')
    } catch {
      fail('Microphone unavailable. Please type your question.')
    }
  }
  return (
    <div className="stack">
      <div className="sub titleLine">
        <Sparkles />
        {model ? 'AI with verified match stats' : 'Scorecard answers · Local mode'}
      </div>
      <div className="conversation" ref={box} role="log" aria-label="Ask Pulse answers" aria-live="polite">
        {!messages.length && <p>What would you like to know about this match?</p>}
        {messages.map((m, i) => (
          <div key={i}>
            <div className="question">{m.question}</div>
            <p>{m.answer}</p>
            <small>
              Innings {m.innings} · {m.overs} overs · Delivery #{m.seq}
            </small>
          </div>
        ))}
        {busy && <p>Checking the scorecard…</p>}
      </div>
      <div className="suggest">
        {['Who is the top scorer?', 'Last over summary', 'Required run rate?', 'How many sixes?'].map(
          (x) => (
            <button className="outline" onClick={() => ask(x)} disabled={busy} key={x}>
              {x}
            </button>
          ),
        )}
      </div>
      <form
        className="inputline"
        onSubmit={(e) => {
          e.preventDefault()
          ask(q)
        }}
      >
        <input
          maxLength={240}
          placeholder={listening ? 'Listening…' : 'Ask about this match…'}
          value={q}
          aria-label="Ask Pulse"
          aria-describedby={error ? 'ask-error' : undefined}
          onChange={(e) => set(e.target.value)}
        />
        <button
          className={listening ? 'listening' : ''}
          type="button"
          onClick={voice}
          aria-label="Ask with voice"
          aria-pressed={listening}
        >
          <Mic />
        </button>
        <button aria-label="Send question" disabled={!q.trim() || busy}>
          <Send />
        </button>
      </form>
      {error && (
        <p id="ask-error" role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  )
}
