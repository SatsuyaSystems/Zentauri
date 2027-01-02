// Zentauri is an online control panel. Keep authentication, APIs, WebSockets,
// downloads and all assets on the browser's normal network path. No Cache API.
self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET' || request.mode !== 'navigate') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || !['/', '/index.html'].includes(url.pathname)) return
  event.respondWith(fetch(request, { cache: 'no-store' }))
})

self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('Zentauri Home', {
      body: 'Shared service availability changed. Open Home to review.',
      tag: 'zentauri-services',
      icon: '/app-icon-192.png',
    }),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow('/#/home'))
})
