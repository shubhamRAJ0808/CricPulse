'use client'
import React, { useLayoutEffect, useEffect, useState, useRef } from 'react'
import {
  Radio,
  Target,
  Trophy,
  Bell,
  BellRing,
  UserRound,
  X,
  Moon,
  Sun,
  Sparkles,
  MessageCircle,
  LogOut,
  Eye,
  EyeOff,
} from 'lucide-react'
import { Hero, Replay, MatchBody, Catchup } from './Match'
import { History, Leaderboard, Prediction, Chat, Analyst, Avatar } from './Play'
import { api, match, store, useLive } from './live'
function Logo() {
  return (
    <span className="logo">
      <svg viewBox="0 0 51 40" width="47" height="38" fill="currentColor" aria-hidden="true">
        <path d="M6 11h16l-3 4H4zm-4 7h16l-1 4H0zm5 7h11l1 4H5z" />
        <circle cx="32" cy="20" r="17" />
        <g fill="none" stroke="var(--card)" strokeWidth="2.2">
          <path d="M43 5Q24 12 23 36M38 3Q19 10 19 33" />
          <path d="M41 3Q22 11 21 36" strokeWidth="1.2" strokeDasharray="2 2" />
        </g>
      </svg>
      Cric<span>Pulse</span>
    </span>
  )
}
function Dialog({ title, close, children }) {
  const el = useRef(null)
  useLayoutEffect(() => {
    const d = el.current
    d.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      d.close()
      document.body.style.overflow = ''
    }
  }, [])
  return (
    <dialog
      ref={el}
      aria-label={title}
      onCancel={close}
      onKeyDown={e => {
        if (e.key !== 'Tab') return
        const items = [...e.currentTarget.querySelectorAll('button,input,select,textarea,a[href]')]
          .filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length)
        if (items.length && e.target === (e.shiftKey ? items[0] : items.at(-1))) {
          e.preventDefault()
          const next = e.shiftKey ? items.at(-1) : items[0]
          next.focus()
        }
      }}
      onClick={(e) => {
        if (e.target === el.current) close()
      }}
    >
      <div className="dialog">
        <div className="split">
          <h2>
            {title === 'Ask Pulse' && <Sparkles />}
            {title}
          </h2>
          <button className="plain" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
function Login({ show, signup, finish }) {
  const [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [reveal, toggle] = useState(false)
  async function submit(e) {
    e.preventDefault()
    wait(true)
    fail('')
    const data = Object.fromEntries(new FormData(e.target))
    try {
      const auth = await api('/api/auth/' + (signup ? 'signup' : 'login'), data)
      store('auth', auth)
      finish(auth.user)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <form className="stack" onSubmit={submit} aria-describedby={error ? 'auth-error' : undefined}>
      {signup && (
        <label>
          Display name
          <input name="name" autoComplete="name" required maxLength="40" placeholder="Your name" />
        </label>
      )}
      <label>
        Email
        <input type="email" name="email" autoComplete="email" required placeholder="you@example.com" />
      </label>
      <label>
        Password
        <span className="password">
          <input
            name="password"
            aria-label="Password"
            type={reveal ? 'text' : 'password'}
            autoComplete={signup ? 'new-password' : 'current-password'}
            required
            minLength={6}
            maxLength={200}
            placeholder="At least 6 characters"
          />
          <button
            type="button"
            aria-label={reveal ? 'Hide password' : 'Show password'}
            onClick={() => toggle(!reveal)}
            className="plain"
          >
            {reveal ? <EyeOff /> : <Eye />}
          </button>
        </span>
      </label>
      {error && (
        <p id="auth-error" className="error" role="alert">
          {error}
        </p>
      )}
      <button className="primary" disabled={busy}>
        {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
      </button>
      <button
        type="button"
        className="plain link"
        onClick={() => {
          fail('')
          show(signup ? 'Sign in' : 'Create account')
        }}
      >
        {signup ? 'Already registered? Sign in' : 'New to CricPulse? Create account'}
      </button>
    </form>
  )
}
function Alerts() {
  const [on, toggle] = useState(!!store('alerts')),
    [msg, set] = useState(''),
    [busy, wait] = useState(false)
  async function flip() {
    wait(true)
    try {
      if (!('Notification' in window) || !navigator.serviceWorker)
        throw Error('Notifications require a compatible browser with HTTPS.')
      if (!on && (await Notification.requestPermission()) !== 'granted')
        throw Error('Notifications are blocked. Enable them in your browser settings.')
      const sw = await navigator.serviceWorker.ready
      if (on) {
        const sub = await sw.pushManager?.getSubscription()
        if (sub) await sub.unsubscribe()
        store('push', false)
      } else {
        const config = await api('/api/push').catch(() => null)
        if (config?.publicKey && sw.pushManager) {
          const sub = await sw.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: config.publicKey,
          })
          await api('/api/push', sub.toJSON())
          store('push', true)
        } else store('push', false)
      }
      store('alerts', !on)
      toggle(!on)
      set('')
    } catch (e) {
      set(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack">
      <p>
        {on
          ? store('push')
            ? 'Wicket push notifications are on for this device.'
            : 'Wicket alerts are on while this page is open.'
          : 'Get a notification when a wicket falls in the demo match.'}
      </p>
      <button className="primary" disabled={busy} onClick={flip}>
        {busy ? 'Please wait…' : on ? 'Turn off alerts' : 'Enable wicket alerts'}
      </button>
      {msg && <p className="error" role="alert">{msg}</p>}
    </div>
  )
}
export default function App() {
  const live = useLive(),
    { balls, chat, setChat, status, catchup, setCatch, offset, model, reports } = live
  const b = balls.at(-1)
  const [mounted, mount] = useState(false)
  const [user, setUser] = useState(null),
    [dark, theme] = useState(false),
    [tab, go] = useState('Match Centre'),
    [dialog, setDialog] = useState({}),
    [notice, say] = useState(''),
    [picks, setPicks] = useState([])
  const timeout = useRef(null)
  const dialogOpener = useRef(null)
  const show = (title, v, opener) => {
    if (!dialog.title) dialogOpener.current = opener || document.activeElement
    setDialog({ title, v, revision: live.revision })
  }
  useLayoutEffect(() => {
    if (!dialog.title && dialogOpener.current) {
      const trigger = dialogOpener.current.isConnected ? dialogOpener.current
        : document.querySelector('header .profile, header .signin')
      trigger?.focus({ preventScroll: true })
      dialogOpener.current = null
    }
  }, [dialog.title])
  const close = () => setDialog({})
  function toast(s) {
    clearTimeout(timeout.current)
    say(s)
    timeout.current = setTimeout(() => say(''), 3400)
  }
  function changeTheme(v) {
    store('dark', v)
    theme(v)
    document.documentElement.dataset.theme = v ? 'night' : 'day'
  }
  function login(u) {
    setUser(u)
    close()
    toast('Welcome, ' + u.name)
  }
  function logout() {
    api('/api/auth/logout', {}).catch(() => {})
    store('auth', null)
    setUser(null)
    setPicks([])
    close()
  }
  function refresh() {
    if (!user) return
    return api(match + 'picks')
      .then((x) => setPicks(x.picks))
      .catch((e) => {
        if (e.status === 401) logout()
      })
  }
  useEffect(() => {
    mount(true)
    changeTheme(!!store('dark'))
    const u = store('auth')?.user
    if (u) {
      setUser(u)
      api('/api/me').catch((e) => {
        if (e.status === 401) logout()
      })
    }
  }, [])
  useEffect(() => {
    refresh()
  }, [user, b?.game, b?.innings, b?.over, b?.endOver, b?.ended])
  useEffect(() => {
    setDialog(d => d.title === 'Delivery' ? {} : d)
  }, [live.revision])
  const title = dialog.title === 'Delivery' && dialog.revision !== live.revision ? null : dialog.title
  const navigate = (name) => {
    go(name)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  const play = b ? (
    <Prediction
      b={b}
      user={user}
      show={show}
      offset={offset}
      picks={picks}
      refresh={refresh}
      toast={toast}
      online={status === 'Live'}
    />
  ) : null
  const chatBox = b ? (
    <Chat
      user={user}
      show={show}
      chat={chat}
      setChat={setChat}
      balls={balls}
      online={status === 'Live'}
    />
  ) : null
  return (
    <>
      <header>
        <div className="shell headerInner">
          <button className="plain" aria-label="CricPulse home" onClick={() => navigate('Match Centre')}>
            <Logo />
          </button>
          <nav>
            {[
              ['Match Centre', Radio],
              ['Predictions', Target],
              ['Leaderboard', Trophy],
            ].map(([name, Icon]) => (
              <button
                key={name}
                aria-current={name === tab ? 'page' : undefined}
                onClick={() => navigate(name)}
              >
                <Icon />
                {name}
              </button>
            ))}
          </nav>
          <div className="tools">
            <button
              className="plain theme"
              title="Toggle theme"
              aria-label="Toggle theme"
              onClick={() => changeTheme(!dark)}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
            <button
              className="plain"
              title="Wicket alerts"
              aria-label="Wicket alerts"
              onClick={() => show('Wicket alerts')}
            >
              {mounted && store('alerts') ? <BellRing /> : <Bell />}
            </button>
            <i />
            {user ? (
              <button
                className="plain profile"
                onClick={() => show('Your account')}
                aria-label="Your account"
              >
                <Avatar name={user.name} />
                <strong>{user.name}</strong>
              </button>
            ) : (
              <button className="signin" onClick={() => show('Sign in')}>
                <UserRound /> Sign in
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="shell">
        {status === 'Offline' && (
          <div className="catch card" role="alert">
            Offline ·{' '}
            {b
              ? 'Showing your saved score from ' + new Date(b.at).toLocaleString()
              : 'Waiting for a connection'}
            . Reconnecting…{' '}
            <button className="plain" onClick={() => location.reload()}>
              Retry
            </button>
          </div>
        )}
        {!b ? (
          <section className="card placeholder">
            <Radio />
            <h2>{status === 'Offline' ? 'No match data available' : 'Connecting to the match…'}</h2>
          </section>
        ) : (
          <>
            <Hero balls={balls} status={status} show={show} toast={toast} />
            {catchup && <Catchup data={catchup} show={show} close={() => setCatch(null)} />}
            <div className={'layout ' + (tab === 'Predictions' ? 'predPage' : '')}>
              <div className="left">
                {tab === 'Match Centre' ? (
                  <MatchBody key={live.revision + ':' + b.game} balls={balls} show={show} reports={reports} />
                ) : tab === 'Predictions' ? (
                  <History picks={picks} user={user} show={show} />
                ) : (
                  <Leaderboard b={b} user={user} />
                )}
              </div>
              <aside>
                {play}
                {chatBox}
              </aside>
            </div>
            <div className="mobileTools">
              <button onClick={e => show('Ask Pulse', undefined, e.currentTarget)}>
                <Sparkles />
                Ask Pulse
              </button>
              <button onClick={() => show('Fan chat')}>
                <MessageCircle />
                Fan chat
              </button>
            </div>
            <footer>CricPulse · Simulated T20 match · No real-money play</footer>
          </>
        )}
      </main>
      {title && (
        <Dialog key={title} title={title} close={close}>
          {['Sign in', 'Create account'].includes(title) && (
            <Login signup={title === 'Create account'} finish={login} show={show} />
          )}
          {title === 'Your account' && user && (
            <div className="stack">
              <strong>{user.name}</strong>
              <p>
                {user.email} · {user.role}
              </p>
              {user.role === 'admin' && (
                <button
                  className="outline"
                  onClick={() =>
                    api(match + 'simulate', {})
                      .then(() => toast('Delivery added'))
                      .catch((e) => toast(e.message))
                  }
                >
                  Simulate next ball
                </button>
              )}
              <button className="primary" onClick={logout}>
                <LogOut />
                Sign out
              </button>
            </div>
          )}
          {title === 'Wicket alerts' && <Alerts />}
          {title === 'Ask Pulse' && <Analyst model={model} />}
          {title === 'Fan chat' && chatBox}
          {title === 'Share match' && (
            <input
              value={location.origin}
              readOnly
              onFocus={(e) => e.target.select()}
              aria-label="Match link"
            />
          )}
          {title === 'Delivery' && <Replay balls={balls} v={dialog.v} />}
          {title === 'Scoring rules' && (
            <div className="stack rules">
              <p>
                Choose one runs range for the next over. Your pick is final once submitted. Entries close
                on the first delivery, including a wide or no-ball.
              </p>
              <p>
                <b>10 points</b> for the correct range
                <br />
                <b>3 points</b> for a neighbouring range
                <br />
                <b>0 points</b> otherwise
              </p>
              <p>
                Extras count. Results are posted at the end of the over. If an innings finishes early,
                picks for unplayed overs are void.
              </p>
              <p>All games here are simulated. Points have no cash value.</p>
            </div>
          )}
        </Dialog>
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </>
  )
}
