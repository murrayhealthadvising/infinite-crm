// Infinite CRM — Service Worker
//
// Conservative strategy: we don't want the SW to serve stale pages during
// deploys (we already have safeLazy chunk-reload for that). Instead we use
// the SW only to:
//
//   1. Cache the app shell (HTML + favicon + manifest) with a
//      "network-first, falls back to cache" strategy. If the network is
//      fine the user always gets fresh HTML. If the network is DOWN or
//      sketchy, they still see the app shell and any cached chunks from
//      previous visits.
//
//   2. Cache built JS/CSS chunks with "cache-first, falls back to network"
//      — they're hash-named so once cached they're valid forever. This is
//      a big win on mobile where dropped connections mid-page-load would
//      otherwise crash the app.
//
//   3. Ignore API calls entirely (Supabase, Cloudflare Worker, PitchPrfct
//      proxy, PDF uploads). Those go straight to the network. We don't
//      want to cache "stale leads" responses.
//
// The SW is deliberately dumb and small. If anything in here seems like it
// could cause weird behavior in production, we can unregister it instantly
// by renaming the file — Workbox not needed.

const APP_CACHE  = 'infinite-app-v1'
const CHUNK_CACHE = 'infinite-chunks-v1'

// Install — nothing to pre-cache. Caches fill lazily as the user navigates.
self.addEventListener('install', (e) => {
  self.skipWaiting()
})

// Activate — nuke old caches from prior SW generations.
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.map(k => (k !== APP_CACHE && k !== CHUNK_CACHE) ? caches.delete(k) : null))
    await self.clients.claim()
  })())
})

// Decide which strategy to use for a given request.
function strategyFor(url) {
  // Only handle same-origin GETs. Cross-origin (Supabase, Cloudflare,
  // Google fonts, PitchPrfct) always network-only.
  if (url.origin !== self.location.origin) return 'network-only'
  if (url.pathname.startsWith('/assets/') && /\.(js|css|svg|png|woff2?)$/.test(url.pathname)) {
    return 'cache-first'
  }
  // Anything else (/, /leads, /index.html, /manifest.json, etc.) is network-first
  return 'network-first'
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return  // let POST/PUT/DELETE through untouched
  const url = new URL(req.url)
  const s = strategyFor(url)
  if (s === 'network-only') return

  if (s === 'cache-first') {
    e.respondWith((async () => {
      const cache = await caches.open(CHUNK_CACHE)
      const cached = await cache.match(req)
      if (cached) return cached
      try {
        const net = await fetch(req)
        if (net.ok) cache.put(req, net.clone()).catch(() => {})
        return net
      } catch {
        // Offline AND nothing cached — surface the error
        return Response.error()
      }
    })())
    return
  }

  // network-first — try the network, fall back to cache on failure
  e.respondWith((async () => {
    try {
      const net = await fetch(req)
      if (net.ok && (url.pathname === '/' || url.pathname.endsWith('.html') || url.pathname === '/manifest.json')) {
        const cache = await caches.open(APP_CACHE)
        cache.put(req, net.clone()).catch(() => {})
      }
      return net
    } catch {
      const cache = await caches.open(APP_CACHE)
      const cached = await cache.match(req)
      if (cached) return cached
      // Last resort — serve the root as a fallback for SPA routes
      const rootFallback = await cache.match('/')
      if (rootFallback) return rootFallback
      return Response.error()
    }
  })())
})

// Message handler — the page can post {type:'skip-waiting'} after a deploy
// to activate the new SW immediately without waiting for all tabs to close.
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'skip-waiting') self.skipWaiting()
})
