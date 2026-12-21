const version = 'cricpulse-v1'
self.addEventListener('install', (e) =>
  e.waitUntil(
    caches
      .open(version)
      .then((c) => c.addAll(['/', '/icon.png', '/inter.woff2', '/stadium.webp']))
      .then(() => self.skipWaiting()),
  ),
)
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('message', (e) => {
  if (e.data?.assets)
    e.waitUntil(caches.open(version).then((c) => Promise.allSettled(e.data.assets.map((a) => c.add(a)))))
})
self.addEventListener('fetch', (e) => {
  const r = e.request,
    u = new URL(r.url)
  if (
    r.method !== 'GET' ||
    u.origin !== self.location.origin ||
    /^\/(api|ws|signin|signout|callback)/.test(u.pathname)
  )
    return
  if (r.mode !== 'navigate' && !['image', 'style', 'script', 'font'].includes(r.destination)) return
  e.respondWith(
    (async () => {
      const c = await caches.open(version)
      try {
        const res = await fetch(r)
        if (res.ok && !res.redirected) c.put(r, res.clone()).catch(() => {})
        return res
      } catch {
        return (
          (await c.match(r)) || (r.mode === 'navigate' ? await c.match('/') : null) || Response.error()
        )
      }
    })(),
  )
})
self.addEventListener('push', (e) => {
  const m = e.data.json()
  e.waitUntil(
    self.registration.showNotification('Wicket! ' + m.title, {
      body: m.text,
      icon: '/icon192.png',
      tag: 'ball-' + m.seq,
    }),
  )
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  e.waitUntil(self.clients.openWindow('/'))
})
