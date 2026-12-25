import React, { useState, useEffect } from 'react'
import {
  Radio,
  Activity,
  Table2,
  ChartNoAxesCombined,
  Share2,
  Maximize,
  Minimize,
  Sparkles,
  ChevronDown,
  ChevronRight,
  X,
  History,
} from 'lucide-react'
import { headline, stats, total, teams, rate, overs, highlights, sides } from '../game/cricket.mjs'

export const formatTime = (at) =>
  new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
export function Ball({ b, onClick }) {
  const label = b.value === 'W' ? 'Wicket' : b.extra || b.value + (b.runs === 1 ? ' run' : ' runs')
  const cls = 'dot d' + b.value
  return onClick ? (
    <button
      title={b.label + ' · ' + label}
      aria-label={'View ball ' + b.label + ', ' + label}
      onClick={onClick}
      className={cls}
    >
      {b.value}
    </button>
  ) : (
    <span className={cls}>{b.value}</span>
  )
}
export function Hero({ balls, status, show, toast }) {
  const b = balls.at(-1)
  const [focus, setFocus] = useState(false)
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape') setFocus(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const first = balls.findLast((x) => x.innings === 1)
  const recent = balls.filter((x) => x.innings === b.innings).slice(-12)
  const last5 = balls.filter(
    (x) =>
      x.innings === b.innings &&
      (x.legalBalls > Math.max(0, b.legalBalls - 30) ||
        (!x.legal && x.legalBalls === Math.max(0, b.legalBalls - 30))),
  )
  async function share() {
    const data = {
      title: 'CricPulse',
      text: 'India vs Australia • ' + headline(b),
      url: location.origin,
    }
    try {
      if (navigator.share) await navigator.share(data)
      else {
        await navigator.clipboard.writeText(data.url)
        toast('Match link copied')
      }
    } catch (e) {
      if (e.name !== 'AbortError') show('Share match')
    }
  }
  function side(i, score) {
    const name = teams[i - 1]
    return (
      <div className={'side side' + i}>
        <img alt="" className="flag" src={i === 2 ? '/in.svg' : '/au.svg'} />
        <div className="team">
          <div className="country">
            {name}
            {b.innings === i && !b.ended && <span title="Batting" className="batIcon" />}
          </div>
          <div className="teamScore">
            {score ? (
              <>
                <b>{total(score)}</b>
                <span>({score.overs})</span>
              </>
            ) : (
              <span className="waiting">Yet to bat</span>
            )}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className={'matchCard card ' + (focus ? 'focus' : '')}>
      <section className="hero" aria-label="Live score">
        <div className="heroHead">
          <span className={'live ' + (status !== 'Live' ? 'offline' : '')}>
            <i />
            {status}
          </span>
          <span className="fixture">
            T20 demo <em>•</em> <span className="venue">Melbourne Cricket Ground</span>
            <span className="short">MCG</span>
          </span>
          <div className="headTools">
            <button title="Share match" aria-label="Share match" onClick={share}>
              <Share2 />
            </button>
            <button
              title={focus ? 'Exit focus view' : 'Focus view'}
              aria-label="Toggle focus view"
              onClick={() => setFocus(!focus)}
            >
              {focus ? <Minimize /> : <Maximize />}
            </button>
          </div>
        </div>
        <div className="scoreRow">
          {side(2, b.innings === 2 ? b : null)}
          <span className="versus">VS</span>
          {side(1, first)}
        </div>
        <div className="summary" role="status" aria-live="polite" aria-atomic="true">
          <span className="srOnly">Delivery {b.seq}. {b.innings === 1 ? 'Australia' : 'India'} {b.score} runs for {b.wickets} wickets after {b.overs} overs. </span>
          {headline(b)}
        </div>
        <div className="rates">
          <span>
            CRR <b>{rate(b.score, b.legalBalls)}</b>
          </span>
          {b.target && !b.ended && (
            <span>
              RRR <b>{rate(b.target - b.score, 120 - b.legalBalls)}</b>
            </span>
          )}
          {b.target ? (
            <span>
              Target <b>{b.target}</b>
            </span>
          ) : (
            <span>
              Balls left <b>{120 - b.legalBalls}</b>
            </span>
          )}
        </div>
      </section>
      <div className="recent">
        <strong>Recent balls</strong>
        <div className={recent.length < 10 ? 'ballRow partial' : 'ballRow'}>
          {recent.map((v, i) => (
            <React.Fragment key={v.seq}>
              {i > 0 && recent[i - 1].over !== v.over && <i />}
              <Ball b={v} onClick={() => show('Delivery', v)} />
            </React.Fragment>
          ))}
        </div>
        <button className="replayLink" onClick={() => show('Delivery', b)}>
          <History />
          Replay
        </button>
        <div className="lastFive">
          {b.legalBalls >= 30 ? 'Last 5 overs' : 'This innings'}{' '}
          <b>
            {last5.reduce((n, x) => n + x.runs, 0)}/{last5.filter((x) => x.wicket).length}
          </b>
        </div>
      </div>
    </div>
  )
}
export function Replay({ v, balls }) {
  const [seq, go] = useState(v.seq)
  const index = balls.findIndex((x) => x.seq === seq),
    b = balls[index] || v
  return (
    <div className="stack">
      <div className="snapshot">
        <span>
          {teams[b.innings - 1]} · {b.overs} overs
        </span>
        <h2>{total(b)}</h2>
        {headline(b)}
      </div>
      <div className="row">
        <Ball b={b} />
        <b>
          {b.bow} to {b.bat}
        </b>
      </div>
      <p>{b.commentary}</p>
      <small>
        {b.commentarySource === 'live_ai' ? 'Generated for this delivery'
          : b.commentarySource === 'cached_ai_template' ? 'AI-assisted template'
            : b.generated ? 'AI commentary' : 'Local commentary'}
      </small>
      {index >= 0 && (
        <>
          <label>
            Replay delivery {index + 1} of {balls.length}
          </label>
          <input
            type="range"
            aria-label="Replay delivery"
            aria-valuetext={`Delivery ${index + 1} of ${balls.length}`}
            min={0}
            max={balls.length - 1}
            value={index}
            onChange={(e) => go(balls[+e.target.value].seq)}
          />
          <div className="split">
            <button className="outline" disabled={!index} onClick={() => go(balls[index - 1].seq)}>
              Previous
            </button>
            <button
              className="outline"
              disabled={index === balls.length - 1}
              onClick={() => go(balls[index + 1].seq)}
            >
              Next ball
            </button>
          </div>
        </>
      )}
    </div>
  )
}
export function Catchup({ data, close, show }) {
  return (
    <div className="catch card">
      <div className="row">
        <History />
        <strong>While you were away</strong>
        <button className="plain push" onClick={close} aria-label="Dismiss recap">
          <X />
        </button>
      </div>
      <p>
        {data.count} deliveries recovered · {data.runs} {data.runs === 1 ? 'run' : 'runs'} ·{' '}
        {data.wickets} {data.wickets === 1 ? 'wicket' : 'wickets'}
        {data.crossed ? ' · A new match began.' : ''}
      </p>
      {data.high.map((b) => (
        <button className="plain playBack" key={b.seq} onClick={() => show('Delivery', b)}>
          {b.label} · {b.value === 'W' ? 'Wicket' : b.value + ' runs'} <ChevronRight />
        </button>
      ))}
    </div>
  )
}
const short = (name) => name.split(' ').at(-1)
function Feed({ balls, show }) {
  const [filter, change] = useState('All balls'),
    [limit, more] = useState(20)
  const feed = [...balls]
    .reverse()
    .filter((x) => filter === 'All balls' || (filter === 'Wickets' ? x.wicket : x.runs >= 4))
  return (
    <>
      <div className="feedHead">
        <h2>Live commentary</h2>
        <span className="select">
          <select
            aria-label="Filter deliveries"
            value={filter}
            onChange={(e) => {
              change(e.target.value)
              more(20)
            }}
          >
            {['All balls', 'Boundaries', 'Wickets'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <ChevronDown />
        </span>
      </div>
      {!feed.length && <p className="empty">No {filter.toLowerCase()} in this innings yet.</p>}
      {feed.slice(0, limit).map((b, i) => (
        <React.Fragment key={b.seq}>
          {(b.endOver || b.ended) && filter === 'All balls' && (
            <div className="over">
              <b>{b.ended ? 'End of innings' : 'End of over ' + b.over}</b>
              <span>
                {b.overRuns} {b.overRuns === 1 ? 'run' : 'runs'}
              </span>
              <strong>
                {b.innings === 2 ? 'IND' : 'AUS'} {total(b)}
              </strong>
            </div>
          )}
          <button className="event" onClick={() => show('Delivery', b)}>
            <span className="ballNo">{b.label}</span>
            <Ball b={b} />
            <span className="eventText">
              <strong>
                {short(b.bow)} to {short(b.bat)}
                {b.wicket ? (
                  <em className="out"> OUT!</em>
                ) : b.runs >= 4 ? (
                  <em className={'bigHit t' + b.runs}>{b.runs === 6 ? ' SIX!' : ' FOUR!'}</em>
                ) : null}
              </strong>
              <span>{b.commentary}</span>
            </span>
            <span className="stamp">{formatTime(b.at)}</span>
          </button>
        </React.Fragment>
      ))}
      {feed.length > limit && (
        <button className="load plain" onClick={() => more(limit + 20)}>
          Show older balls <ChevronDown />
        </button>
      )}
    </>
  )
}
function Scorecard({ balls, show }) {
  const { batters, bowlers, extras, outs, last } = stats(balls)
  if (!last) return <p className="empty">Waiting for the first delivery.</p>
  return (
    <div className="scorecard">
      <div className="totalRow">
        <h2>{teams[last.innings - 1]}</h2>
        <strong>
          {total(last)} <small>({last.overs} ov)</small>
        </strong>
      </div>
      <table>
        <thead>
          <tr>
            {['Batting', 'R', 'B', '4s', '6s', 'SR'].map((x) => (
              <th key={x}>{x}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {batters.map((a) => (
            <tr key={a.name}>
              <td>
                <strong>
                  {a.name}
                  {!last.ended && sides[last.innings - 1][last.pair[0]] === a.name ? ' *' : ''}
                </strong>
                <small>{a.out ? 'b ' + a.out : 'Not out'}</small>
              </td>
              <td>
                <b>{a.r}</b>
              </td>
              <td>{a.n}</td>
              <td>{a.four}</td>
              <td>{a.six}</td>
              <td>{a.n ? ((100 * a.r) / a.n).toFixed(1) : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="extra">
        Extras <b>{extras}</b> · Wides {balls.filter((x) => x.extra === 'Wd').length} · No-balls{' '}
        {balls.filter((x) => x.extra === 'Nb').length}
      </p>
      <table>
        <thead>
          <tr>
            {['Bowling', 'O', 'Dots', 'R', 'W', 'Econ'].map((x) => (
              <th key={x}>{x}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bowlers.map((p) => (
            <tr key={p.name}>
              <td>
                <strong>{p.name}</strong>
              </td>
              <td>{overs(p.n)}</td>
              <td>{p.dots}</td>
              <td>{p.r}</td>
              <td>
                <b>{p.w}</b>
              </td>
              <td>{rate(p.r, p.n)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Fall of wickets</h3>
      {outs.length ? (
        outs.map((x) => (
          <button className="plain wicketRow" key={x.seq} onClick={() => show('Delivery', x)}>
            {total(x)} · {x.bat} ({x.overs})<ChevronRight />
          </button>
        ))
      ) : (
        <p>No wickets yet.</p>
      )}
    </div>
  )
}
function Insights({ balls, report }) {
  const { byOver, last, partnership } = stats(balls)
  const [selected, set] = useState(-1)
  if (!last) return null
  const idx = selected >= 0 && selected < byOver.length ? selected : byOver.length - 1
  const sum = (arr) => arr.reduce((s, x) => s + x, 0)
  const recent = sum(byOver.slice(-3)),
    prev = sum(byOver.slice(-6, -3))
  return (
    <div className="insights stack">
      <h2>Scoring momentum</h2>
      <div className="chart">
        {byOver.map((r, i) => (
          <button
            key={i}
            className={idx === i ? 'marked' : ''}
            onClick={() => set(i)}
            aria-label={'Over ' + (i + 1) + ', ' + r + ' runs'}
          >
            <b>{r}</b>
            <i style={{ height: Math.max(2, (70 * r) / Math.max(1, ...byOver)) + '%' }} />
            <small>{i + 1}</small>
          </button>
        ))}
      </div>
      <div className="row">
        <b>Over {idx + 1}</b>
        {balls
          .filter((b) => b.over === idx + 1)
          .map((b) => (
            <Ball key={b.seq} b={b} />
          ))}
      </div>
      <p className="insightNote">
        {byOver.length >= 6
          ? 'The last three overs produced ' +
            recent +
            ' runs, ' +
            (recent === prev
              ? 'the same as'
              : Math.abs(recent - prev) + (recent > prev ? ' more than' : ' fewer than')) +
            ' the previous three.'
          : 'The first ' + last.legalBalls + ' legal deliveries produced ' + last.score + ' runs.'}{' '}
        {last.target && !last.ended
          ? 'India need ' + rate(last.target - last.score, 120 - last.legalBalls) + ' runs per over.'
          : ''}
      </p>
      <div className="nums">
        {[
          ['Partnership', partnership],
          ['Boundaries', balls.filter((b) => b.runs >= 4).length],
          ['Dot balls', balls.filter((b) => !b.runs).length],
        ].map(([l, v]) => (
          <div key={l}>
            <small>{l}</small>
            <b>{v}</b>
          </div>
        ))}
      </div>
      <h3>{last.ended ? 'Innings highlights' : 'Story so far'}</h3>
      {report?.source === 'live_ai' && <small>AI-selected highlights from the scorecard</small>}
      {(report ? JSON.parse(report.summary) : highlights(balls)).map((x) => (
        <div className="row insight" key={x}>
          <Activity />
          {x}
        </div>
      ))}
    </div>
  )
}
export function MatchBody({ balls, show, reports }) {
  const b = balls.at(-1)
  const [tab, setTab] = useState('Commentary'),
    [inn, setInn] = useState(0)
  const n = inn || b.innings
  const current = balls.filter((x) => x.innings === n)
  return (
    <section className="card mainCard">
      <div className="tabbar">
        {[
          ['Commentary', Radio],
          ['Scorecard', Table2],
          ['Analysis', ChartNoAxesCombined],
        ].map(([l, Icon]) => (
          <button
            key={l}
            className={tab === l ? 'selected' : ''}
            aria-pressed={tab === l}
            onClick={() => setTab(l)}
          >
            <Icon />
            {l}
          </button>
        ))}
        <button className="ask" onClick={e => show('Ask Pulse', undefined, e.currentTarget)}>
          <Sparkles />
          Ask Pulse
        </button>
      </div>
      {b.innings === 2 && tab !== 'Commentary' && (
        <div className="innings">
          {[1, 2].map((i) => (
            <button className={n === i ? 'active' : ''} key={i} onClick={() => setInn(i)}>
              {teams[i - 1]}
            </button>
          ))}
        </div>
      )}
      {tab === 'Commentary' ? (
        <Feed balls={balls} show={show} />
      ) : tab === 'Scorecard' ? (
        <Scorecard balls={current} show={show} />
      ) : (
        <Insights key={n} balls={current} report={reports.find((x) => x.game === b.game && x.innings === n)} />
      )}
    </section>
  )
}
