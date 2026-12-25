import { useEffect, useState } from 'react'
export const match = '/api/matches/demo/'
export function store(k, v) {
  try {
    if (v === undefined) return JSON.parse(localStorage.getItem('cp-' + k))
    if (v === null) localStorage.removeItem('cp-' + k)
    else localStorage.setItem('cp-' + k, JSON.stringify(v))
  } catch {
    return null
  }
}
export async function api(path, data) {
  const token = store('auth')?.token
  const res = await fetch(path, {
    method: data ? 'POST' : 'GET',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(data ? { 'Content-Type': 'application/json' } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  })
  const value = await res.json().catch(() => ({ error: 'Please reconnect and try again.' }))
  if (!res.ok) throw Object.assign(new Error(value.error || 'Request failed.'), { status: res.status })
  return value
}
export function notifyWicket(b) {
  if (
    !store('alerts') ||
    store('push') ||
    !('Notification' in window) ||
    Notification.permission !== 'granted'
  )
    return
  navigator.serviceWorker?.ready.then((r) =>
    r.showNotification('Wicket! ' + b.bat, {
      body: b.commentary,
      tag: 'ball-' + b.seq,
      icon: '/icon.png',
    }),
  )
}
export function cacheState(value) {
  if (Array.isArray(value)) return { balls: value, epoch: 'legacy' }
  if (Array.isArray(value?.balls) && typeof value.epoch === 'string') return value
  return { balls: [], epoch: '' }
}

// Fetch a small overlap for late commentary but validate the actual cursor.
export function syncPath(cursor, chat, epoch) {
  const since = cursor > 4 ? cursor - 4 : cursor
  return match + 'sync?' + new URLSearchParams({ since, cursor, chat, epoch })
}

export function useLive() {
  const [balls, setBalls] = useState([]),
    [chat, setChat] = useState([]),
    [status, setStatus] = useState('Connecting'),
    [catchup, setCatch] = useState(null),
    [offset, setOffset] = useState(0),
    [model, setModel] = useState(false),
    [revision, setRevision] = useState(0),
    [reports, setReports] = useState([])
  useEffect(() => {
    const cached = cacheState(store('score'))
    let lastFetch = 0
    let dead = false,
      socket,
      retry,
      check,
      attempt = 0,
      items = cached.balls,
      epoch = cached.epoch,
      cursor = items.at(-1)?.seq || 0,
      chatId = 0,
      seen = Date.now(),
      lastTry = 0,
      busy = false,
      missed = cursor
    setBalls(items)
    function merge(newBalls) {
      if (newBalls.length && newBalls.some((x) => x.generated)) {
        const updated = new Map(newBalls.filter((x) => x.generated).map((x) => [x.seq, x]))
        if (items.some((x) => updated.has(x.seq) && x.commentary !== updated.get(x.seq).commentary)) {
          items = items.map((x) => updated.get(x.seq) || x)
          store('score', { balls: items, epoch })
          setBalls(items)
        }
      }
      const fresh = newBalls.filter((x) => x.seq > cursor)
      if (!fresh.length) return
      const last = fresh.at(-1)
      if (cursor && fresh.length === 1 && last.wicket) notifyWicket(last)
      if (missed && fresh.length > 1) {
        setCatch({
          count: fresh.length,
          runs: fresh.reduce((n, b) => n + b.runs, 0),
          wickets: fresh.filter((b) => b.wicket).length,
          high: fresh.filter((x) => x.wicket || x.runs >= 4).slice(-4),
          crossed: items.at(-1)?.game !== last.game,
        })
      }
      missed = 0
      cursor = last.seq
      items = items.concat(fresh).filter((x) => x.game === last.game)
      store('score', { balls: items, epoch })
      setBalls(items)
    }
    function addChat(rows) {
      if (!rows.length) return
      chatId = Math.max(chatId, rows.at(-1).id)
      setChat((old) =>
        Array.from(new Map([...old, ...rows].map((x) => [x.id, x])).values())
          .sort((a, b) => a.id - b.id)
          .slice(-80),
      )
    }
    function open() {
      if (dead || socket || !navigator.onLine) return
      lastTry = Date.now()
      try {
        socket = new WebSocket(
          (location.protocol === 'https:' ? 'wss://' : 'ws://') +
            location.host +
            '/ws?matchId=demo&since=' +
            cursor +
            '&chat=' +
            chatId,
        )
      } catch {
        socket = null
        return
      }
      const current = socket
      const valid = () => !dead && socket === current
      socket.onopen = () => {
        if (valid()) {
          seen = Date.now()
          setStatus('Live')
          attempt = 0
        }
      }
      socket.onmessage = (e) => {
        if (!valid()) return
        seen = Date.now()
        const msg = JSON.parse(e.data)
        if (msg.type === 'ball') {
          if (msg.seq > cursor + 1) {
            sync()
            return
          }
          merge([msg.ball])
          setStatus('Live')
        }
        if (msg.type === 'report' && msg.report.game === items.at(-1)?.game) {
          setReports(rows => [...rows.filter(r => r.game === msg.report.game &&
            r.innings !== msg.report.innings), msg.report])
        }
        if (msg.type === 'chat') addChat([msg.message])
        if (msg.type === 'commentary') {
          items = items.map((x) =>
            x.seq === msg.seq ? { ...x, generated: true, commentary: msg.text, commentarySource: msg.commentarySource } : x,
          )
          store('score', { balls: items, epoch })
          setBalls(items)
        }
      }
      socket.onerror = () => current.close()
      socket.onclose = () => {
        if (!valid()) return
        socket = null
        if (!dead) {
          missed = cursor
          attempt++
          sync()
        }
      }
    }
    async function sync() {
      if (dead || busy) return
      clearTimeout(retry)
      busy = true
      try {
        lastFetch = Date.now()
        const data = await api(syncPath(cursor, chatId, epoch))
        if (dead) return
        epoch = data.epoch
        if (data.reset) {
          // Invalidate handlers before close. Old queued messages may still fire.
          const stale = socket
          socket = null
          stale?.close()
          items = []
          cursor = chatId = missed = attempt = lastTry = 0
          store('score', null)
          setBalls([])
          setChat([])
          setCatch(null)
          setRevision(v => v + 1)
        }
        merge(data.balls)
        addChat(data.chat)
        setStatus('Live')
        setModel(data.model)
        // A report may arrive over the socket while this snapshot is in flight.
        setReports(rows => [...data.reports, ...rows.filter(r => !data.reset &&
          r.game === items.at(-1)?.game && !data.reports.some(x => x.game === r.game && x.innings === r.innings))])
        setOffset(data.now - Date.now())
        if (!socket && Date.now() - lastTry > Math.min(attempt * 5000, 60000)) open()
      } catch {
        if (!dead) {
          setStatus('Offline')
          missed = cursor
        }
      } finally {
        busy = false
        if (!dead && socket?.readyState !== 1) retry = setTimeout(sync, navigator.onLine ? 850 : 3500)
      }
    }
    const offline = () => {
      setStatus('Offline')
      missed = cursor
      socket?.close()
    }
    const resume = () => {
      if (document.visibilityState === 'visible') {
        missed = cursor
        sync()
      }
    }
    window.addEventListener('online', resume)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', resume)
    check = setInterval(() => {
      if (socket?.readyState === 1) socket.send('ping')
      if (Date.now() - seen > 9000 && socket?.readyState === 1) socket.close()
      if ((!socket || Date.now() - (items.at(-1)?.at || 0) > 5200) && Date.now() - lastFetch > 2000)
        sync()
    }, 4300)
    sync()
    if (
      'serviceWorker' in navigator &&
      (location.protocol === 'https:' || location.hostname === 'localhost')
    ) {
      navigator.serviceWorker
        .register('/sw.js')
        .then(() => navigator.serviceWorker.ready)
        .then((r) =>
          r.active?.postMessage({
            assets: [...document.querySelectorAll('script[src],link[rel=stylesheet]')]
              .map((el) => el.src || el.href)
              .filter((x) => x.startsWith(location.origin)),
          }),
        )
        .catch(() => {})
    }
    return () => {
      dead = true
      clearTimeout(retry)
      clearInterval(check)
      socket?.close()
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [])
  return { revision, balls, chat, setChat, status, catchup, setCatch, offset, model, reports }
}
