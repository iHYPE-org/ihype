const CACHE_VERSION = 'ihype-fc86c656';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const PAGE_CACHE = `${CACHE_VERSION}-pages`;

// Tickets cache is intentionally version-independent so purchased ticket pages
// and their QR codes survive SW updates and are never wiped by the activate
// cleanup below. A user must be able to show their ticket at the venue door
// even with no connectivity.
const TICKETS_CACHE = 'ihype-tickets';

const STATIC_ASSETS = [
  '/manifest.json',
  '/icons/icon-180.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

const CORE_PAGES = [
  '/',
  /* `/hype` was here and is REMOVED (2026-09-03). It is not a page — it is a
     307 to `/` (next.config.mjs), which is already the entry above it. Two
     things are wrong with precaching a redirect. The copy is a duplicate of
     the homepage stored under a second key, so it buys nothing; and the
     response it stores has `redirected: true`, which `FetchEvent.respondWith`
     refuses for a NAVIGATION request — so serving it offline fails with a
     TypeError instead of rendering, the one situation this cache exists for.
     Only real, non-redirecting pages belong in this list; a test asserts it. */
  // `/tickets` used to be precached here. It is a signed-in page listing one
  // account's tickets, so precaching it stored one person's HTML for the next
  // person on a shared device (security sweep, 2026-09-02). Individual ticket
  // pages (/tickets/<id>) are still stored in TICKETS_CACHE on first view, so
  // the offline wallet is unaffected.
  // Precached so the real offline page is available when there is no network.
  // Install runs on a first visit while still online, so by the time it is
  // needed it is already here. See offlineFallback().
  '/offline'
];

// Never cached. These are the signed-in surfaces: their HTML is personalized,
// so a cached copy is both a staleness source and a copy of one account's page
// sitting in the Cache API after they sign out — which on a shared device the
// next person can be served.
//
// Keep this in step with PROTECTED_PREFIXES in src/lib/auth-redirects.ts. It
// cannot import from src (this file is served verbatim from /public), so the
// two lists are aligned by hand and this comment is the only thing linking
// them. `/app` and `/admin` were both missing: `/app` because it only became
// the landing surface in DESIGN_SYNC row 269, and `/admin` since the service
// worker was written.
const NETWORK_ONLY_PATHS = [
  '/app',
  '/admin',
  '/home',
  '/listen',
  '/workbench',
  '/dashboard',
  '/login',
  '/register',
  '/forgot',
  '/index.html',
  '/api',
  // Signed-in surfaces outside /app that were being written to PAGE_CACHE
  // (security sweep, 2026-09-02). The denylist is a second line: the caching
  // helpers below also refuse any response the server marks private/no-store,
  // which is what every dynamic signed-in page carries. `/tickets/<id>` is
  // deliberately NOT here: it is the offline wallet (the QR at the door with
  // no signal), served from TICKETS_CACHE below and cleared on sign-out by
  // CLEAR_PRIVATE. The /tickets index is dynamic and refused by isCacheable.
  '/settings',
  '/me',
  '/payouts',
  '/payout',
  '/support',
  '/advertise/dashboard',
  '/events/new',
  '/verify',
  '/verify-email',
  '/welcome'
];

// A response the server marked as private, or told us not to store, is one
// account's page and must never land in the Cache API. Next.js sends exactly
// this header on every dynamically rendered page, so honouring it protects
// signed-in surfaces the denylist above does not name.
function isCacheable(response) {
  // 200 exactly, not `ok`: a 206 is `ok`, and Cache.put rejects it.
  if (!response || response.status !== 200) return false;
  const cacheControl = (response.headers.get('Cache-Control') || '').toLowerCase();
  if (cacheControl.includes('no-store') || cacheControl.includes('private')) return false;
  if (response.headers.get('Set-Cookie')) return false;
  return true;
}

// True when a previous SW was already active — i.e. this is an update, not a first install.
let isUpdate = false;
// In-flight warm requests must not republish a private page after sign-out.
let privateCacheEpoch = 0;

/*
 * Two messages from the page, both about the ticket cache.
 *
 * WARM_TICKETS: pre-caches the holder's own ticket pages so one they have
 * never opened still opens at the door. The cache-fallback below already
 * covered a ticket that had been viewed while online; the case it missed is
 * the one that matters — buy on the bus, arrive in a basement, open it for the
 * first time with no signal.
 *
 * CLEAR_PRIVATE: drops the ticket and page caches on sign-out. Ticket pages
 * are personalised and carry a QR that admits someone to a show, and
 * TICKETS_CACHE is deliberately version-independent so an SW update cannot
 * wipe it — which also meant nothing ever wiped it. On a shared device the
 * next person signing in could be served the previous account's ticket. That
 * is exactly the risk NETWORK_ONLY_PATHS exists to prevent for /app and
 * /admin, and the door use case is why these two cannot simply join that list.
 */
self.addEventListener('message', (event) => {
  const data = event.data || {};

  /* WARM_DOOR is the organiser's counterpart: the door scanner page for one
     show, cached so the phone that downloaded the guest list can open the
     scanner with no signal. Same loop, same private cache, same asset warming;
     `isOfflinePrivatePage` is what admits either kind of path. */
  if ((data.type === 'WARM_TICKETS' || data.type === 'WARM_DOOR') && Array.isArray(data.paths)) {
    /* The page may hand us a MessageChannel port. When it does, we answer with
       what was ACTUALLY stored (2026-09-10). A fan-facing "Save my tickets"
       control cannot report success from the fact that a postMessage was sent:
       this worker may be an older version, the fetch may 404 a transferred
       ticket, or storage may be full, and every one of those looks identical
       from the page. A control that says "Saved" over an empty cache is worse
       than no control, because the fan stops worrying and arrives at a door
       with nothing. No port means a legacy caller: behave exactly as before. */
    const port = event.ports && event.ports[0];
    const paths = data.paths.slice(0, 50).filter((path) => typeof path === 'string' && isOfflinePrivatePage(path));
    const epoch = privateCacheEpoch;
    event.waitUntil((async () => {
      let stored = 0;
      let failed = 0;
      // The page waits 20 seconds for WARM_RESULT. Leave time to report a
      // real failure instead of letting an unavailable chunk hang the save.
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 18_000);
      try {
        const cache = await caches.open(TICKETS_CACHE);
        const statics = await caches.open(STATIC_CACHE);
        for (const path of paths) {
          if (controller.signal.aborted || epoch !== privateCacheEpoch) { failed++; continue; }
          try {
            const response = await fetch(path, { credentials: 'same-origin', signal: controller.signal });
            if (response.status !== 200 || response.redirected) { failed++; continue; }
            /* Atomic readiness: the page's HTML alone is not a saved ticket.
               Hydration needs its own route/layout scripts and styles. A warm
               previously published the HTML before those assets finished; the
               phone could lose signal in that interval and hydrate into the
               offline error page. Publish only after every referenced asset is
               present. A failed refresh leaves an existing copy untouched. */
            const ready = await warmPageAssets(await response.clone().text(), statics, controller.signal);
            if (!ready || controller.signal.aborted || epoch !== privateCacheEpoch) { failed++; continue; }
            await cache.put(path, response);
            if (epoch === privateCacheEpoch) stored++;
            else failed++;
          } catch {
            // Offline, unavailable asset, refused cache write, or missing ticket.
            failed++;
          }
        }
      } catch {
        // Cache storage refused outright (private mode, quota).
        failed += paths.length - stored - failed;
      } finally {
        clearTimeout(deadline);
      }
      if (epoch !== privateCacheEpoch) {
        // The account signed out and the cache was purged while this ran.
        stored = 0;
        failed = paths.length;
      }
      if (port) {
        try { port.postMessage({ type: 'WARM_RESULT', stored, failed }); } catch { /* page went away */ }
      }
    })());
    return;
  }

  /* WARM_ASSETS: the page reports the static assets IT ALREADY LOADED and the
     worker stores any it does not hold. This exists for the first visit of a
     session: the worker claims a page on activate, AFTER that page's own
     scripts were fetched, so nothing it loaded — including the chunks the
     shell pulls in by dynamic import at runtime, which no HTML names — went
     through the fetch handler or into the static cache. Measured 2026-09-10:
     the door page, opened once online and then with the network cut,
     hydrated into the error boundary because the map layer's chunks were
     never stored. Same-origin `/_next/static/` only; the page cannot make the
     worker cache anything else. */
  if (data.type === 'WARM_ASSETS' && Array.isArray(data.urls)) {
    event.waitUntil((async () => {
      const statics = await caches.open(STATIC_CACHE);
      for (const raw of data.urls.slice(0, 200)) {
        if (typeof raw !== 'string') continue;
        let url;
        try { url = new URL(raw, location.origin); } catch { continue; }
        if (url.origin !== location.origin || !url.pathname.startsWith('/_next/static/')) continue;
        try {
          if (await statics.match(url.pathname)) continue;
          const asset = await fetch(url.pathname);
          if (asset.ok) await statics.put(url.pathname, asset);
        } catch {
          // Offline already, or the asset is gone. The rest still help.
        }
      }
    })());
    return;
  }

  if (data.type === 'CLEAR_PRIVATE') {
    privateCacheEpoch++;
    event.waitUntil(Promise.all([caches.delete(TICKETS_CACHE), caches.delete(PAGE_CACHE)]));
  }
});

self.addEventListener('install', (event) => {
  isUpdate = Boolean(self.registration.active);
  event.waitUntil(
    Promise.all([
      caches.open(STATIC_CACHE).then((cache) => cache.addAll(STATIC_ASSETS)),
      caches.open(PAGE_CACHE).then((cache) => cache.addAll(CORE_PAGES))
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            // Exclude TICKETS_CACHE — it is version-independent and must never
            // be deleted during SW updates so offline ticket access is preserved.
            .filter((key) => key.startsWith('ihype-') && key !== STATIC_CACHE && key !== PAGE_CACHE && key !== TICKETS_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
      .then(async () => {
        if (!isUpdate) return;
        // Navigate all open windows to reload fresh content after an update.
        // Works even when the page code pre-dates the controllerchange listener.
        const clients = await self.clients.matchAll({ type: 'window' });
        for (const client of clients) {
          try { client.navigate(client.url); } catch { /* older browser — page-side reload handles it */ }
        }
      })
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (url.origin !== location.origin) return;

  /* MEDIA NEVER GOES THROUGH THIS WORKER (2026-09-24, DESIGN_SYNC row 513).
     A media element asks for audio with `Range: bytes=0-`, and `/cdn` answers
     a range with a 206. The catch-all at the bottom of this handler used to
     route that request into networkWithCacheFallback, which awaited
     `cache.put` on it — and the Cache API REJECTS a 206 by specification
     ("Partial response (status code 206) is unsupported" in Chromium). The
     rejection landed in the catch, `caches.match` found nothing, and the
     audio element was handed the cached /offline HTML page. So in Chrome,
     Android Chrome and the Android app's WebView, every uploaded track failed
     to decode on every visit after the first (the first is uncontrolled),
     and the player skipped through the queue and stopped. Nothing measured
     it: the e2e station plays a static /audio/samples file, which answers
     200 even to a range request, so the put succeeded in every test.
     Nothing offline needs audio, a whole master is up to 60 MB of the
     origin's storage quota (the same quota the offline ticket wallet lives
     in), and waiting for a full file to be stored before handing it to the
     player is a slower start, not a cache. */
  if (request.headers.has('range') || request.destination === 'audio' || request.destination === 'video') return;

  /* BEFORE the network-only gate, not after. `/app` is network-only — it is a
     signed-in surface — and the ticket now lives under it, so the early return
     below used to swallow the one page this whole cache exists for. The wallet
     did not "work for tickets you had already opened", as the comments here
     claimed: it did not work at all, at any door, for any ticket. */
  if (request.destination === 'document' && isOfflinePrivatePage(url.pathname)) {
    // The one place a private page is stored on purpose — see the note on
    // NETWORK_ONLY_PATHS. Sign-out clears this cache.
    const aliasKey = canonicalTicketPath(url.pathname);
    event.respondWith(networkWithCacheFallback(request, TICKETS_CACHE, {
      storePrivate: true,
      aliasKey: aliasKey === url.pathname ? null : aliasKey,
    }));
    return;
  }

  if (isNetworkOnly(url.pathname)) return;

  if (isStaticAsset(url.pathname)) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  if (request.destination === 'document' || url.pathname.endsWith('.html')) {
    // Ticket pages are handled above, before the network-only gate. Every
    // other document is network-first: the show page used to be served
    // stale-first from this cache, which rendered a member's previous RSVP,
    // hype and on-sale count and replayed ad play tokens bound to an earlier
    // render (row 513). It is a personalised render and is not stored at all
    // now that next.config.mjs no longer marks it public.
    event.respondWith(networkWithCacheFallback(request, PAGE_CACHE));
    return;
  }

  event.respondWith(networkWithCacheFallback(request, STATIC_CACHE));
});

function isNetworkOnly(pathname) {
  return NETWORK_ONLY_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

/**
 * One holder's own ticket, at the URL the app actually serves it from.
 *
 * `/tickets/<id>` is a REDIRECT to `/app/me/tickets/<id>` and has been since
 * the MMM cutover, so every rule in this file that keyed on the old prefix was
 * keyed on a 307. Both are matched: the new path is what gets cached and
 * served, the old one still resolves for a link already in someone's inbox.
 *
 * The trailing segment is required. `/app/me/tickets` on its own is not a
 * detail page (there is no such route — the list lives at `/app/me?section=
 * tickets`), and an index of one account's tickets is exactly the thing the
 * 2026-09-02 sweep took OUT of the precache. One ticket, deliberately stored;
 * never the list.
 */
function isTicketDetail(pathname) {
  return /^\/app\/me\/tickets\/[^/]+$/.test(pathname) || /^\/tickets\/[^/]+$/.test(pathname);
}

/**
 * The ONE key a ticket page is stored under, for either of the two URLs that
 * reach it.
 *
 * `/tickets/<id>` is not a legacy address. `buildTicketVerificationUrl()`
 * returns it, so it is the link in every confirmation email AND the string
 * every QR encodes (see src/lib/door-manifest.ts) — while the route itself is
 * a 307 to `/app/me/tickets/<id>` in next.config.mjs.
 *
 * ONLINE that costs nothing: the browser follows the redirect and the second
 * navigation is served, and stored, under the canonical path. OFFLINE IT
 * CANNOT — following a redirect needs the network — so a member opening their
 * own emailed link at a door with no signal asked the cache for a key nothing
 * had ever been stored under, and got the offline page, while a clean copy of
 * their ticket sat in the same cache one key away. That is precisely the
 * journey this cache exists for: bought on the bus, opened at the door.
 *
 * The wallet warms the canonical path only (MmmTickets.tsx), and that is
 * right — one ticket, one copy. So the translation belongs HERE, on the
 * lookup, rather than in a second warm that would store the same page twice.
 */
function canonicalTicketPath(pathname) {
  const legacy = /^\/tickets\/([^/]+)$/.exec(pathname);
  return legacy ? `/app/me/tickets/${legacy[1]}` : pathname;
}

/**
 * The door scanner for one show — the organiser's side of the same basement.
 *
 * `/app/me/shows/<slug>/scan` is where a venue checks tickets, and it is
 * behind the `/app` network-only gate like the ticket page. The scanner keeps
 * the show's guest list (hashed — see src/lib/door-manifest.ts) in the page's
 * own storage; what the worker has to provide is the page itself, with its
 * scripts, so the list can be READ with no signal. Stored only when the
 * organiser presses "Download for the door" (WARM_DOOR) or has opened the page
 * online, and cleared with the tickets on sign-out.
 */
function isDoorPage(pathname) {
  return /^\/app\/me\/shows\/[^/]+\/scan$/.test(pathname);
}

/** The two private pages this cache stores on purpose. Everything else under
 *  `/app` stays network-only. */
function isOfflinePrivatePage(pathname) {
  return isTicketDetail(pathname) || isDoorPage(pathname);
}

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response.status === 200) {
    await storeQuietly(cacheName, request, response);
  }

  return response;
}

/* A cache write that fails — quota, a private window, a response the Cache
   API refuses — must never cost the member the response the network already
   gave them. Before row 513 an awaited `cache.put` rejection fell into the
   caller's catch and the member was served the offline page over a good
   answer. */
async function storeQuietly(cacheName, request, response) {
  try {
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  } catch {
    // Not stored. The response is still returned.
  }
}

async function networkWithCacheFallback(request, cacheName, options = {}) {
  try {
    const response = await fetch(request);
    const storable = options.storePrivate ? Boolean(response && response.status === 200) : isCacheable(response);
    if (storable && request.method === 'GET') {
      await storeQuietly(cacheName, request, response);
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) return cached;
    /* THE OFFLINE ANSWER IS A REDIRECT, NOT THE OTHER PAGE'S DOCUMENT, and the
       difference is the whole fix.

       Only the ticket branch passes `aliasKey`, and only when the request came
       in on the emailed/QR URL. The obvious move is to return the canonical
       page's cached document here — and it was written that way first, and
       `e2e/offline-ticket.spec.ts` failed on it three times. The document is
       for `/app/me/tickets/<id>` while the address bar says `/tickets/<id>`,
       so Next's client router reconciles by fetching the payload for the URL
       it can see, which offline cannot land: the server-rendered ticket is
       hydrated away, exactly as in the 2026-09-05 chunk failure. A cached page
       is not the ticket unless the URL agrees with it.

       So answer the way the network would have: a redirect. `Response.redirect`
       is a 302 we synthesize — its `redirected` flag is false, so
       `respondWith` accepts it for a navigation (unlike a response that was
       itself fetched through a redirect, which is why `/hype` left
       CORE_PAGES) — the browser follows it, and that second navigation reaches
       this worker under the canonical key with the address bar matching. No
       loop is possible: the canonical path is not the legacy one, so it
       carries no alias and falls through to `offlineFallback()` if it really
       was never stored. */
    if (options.aliasKey) {
      const alias = await caches.match(options.aliasKey);
      if (alias) return Response.redirect(new URL(options.aliasKey, self.location.origin).href, 302);
    }
    return await offlineFallback();
  }
}

function isStaticAsset(pathname) {
  // Exclude .json — manifest.json is pre-cached in STATIC_ASSETS; other .json
  // files are typically API responses that must not be cached by the SW.
  return /\.(css|js|png|jpe?g|svg|webp|woff2?)$/i.test(pathname);
}

self.addEventListener('push', (event) => {
  let data = { title: 'iHYPE', body: 'Something new is happening on iHYPE.' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch { /* ignore */ }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      // WORKBENCH_PATH. A push with no explicit url should open the app
      // surface, not the module deck the cutover moved off (row 269).
      data: { url: data.url || '/app/map' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/app/map';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});

/**
 * The offline response.
 *
 * Prefers the real `/offline` page, which is design-mapped (Offline.dc.html),
 * translated, brand-tokened, and auto-retries with backoff — and which nothing
 * reached until this was wired up: the app had two offline experiences, and the
 * one users actually got was the crude inline copy below.
 *
 * The inline copy is kept, but only as the last resort it was always meant to
 * be. It covers the one case the cached page cannot: a visitor whose very first
 * request happens with no network, so `install` never ran and nothing is in the
 * cache. That is why this is not simply a redirect to `/offline` — a redirect
 * with nothing cached to redirect to is a dead end.
 */
/**
 * Every `/_next/static/...` script and stylesheet a page's HTML names, fetched
 * into the static cache if not already there. Fonts referenced from inside the
 * CSS are deliberately not chased: the fallback face still renders the ticket.
 */
async function warmPageAssets(html, statics, signal) {
  const urls = new Set();
  for (const match of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.(?:js|css))"/g)) urls.add(match[1]);
  /* The RSC flight payload names a route's OWN client chunks as bare
     "static/chunks/…js" strings, never as script tags — measured 2026-09-10
     on the door page: its page chunk, the /app layout chunk and one shared
     chunk were loaded by the browser, referenced nowhere with src=, and so
     never stored; offline, React hydrated from the shared chunks, could not
     load the route's, and threw into the error boundary. The ticket page
     escaped this only because the wallet's <Link>s prefetch its chunk while
     online, which then lands in this cache by the ordinary cache-first rule;
     a page nothing links to on the same visit gets no such luck. Brackets in
     a dynamic segment are stored percent-encoded, because that is how the
     browser requests them. */
  for (const match of html.matchAll(/static\/chunks\/[^"'\\\s<>]+\.js/g)) {
    urls.add(`/_next/${match[0]}`.replace(/\[/g, '%5B').replace(/\]/g, '%5D'));
  }
  let ready = true;
  for (const url of urls) {
    if (signal?.aborted) return false;
    try {
      if (await statics.match(url)) continue;
      const asset = await fetch(url, { signal });
      if (!asset.ok) { ready = false; continue; }
      await statics.put(url, asset);
    } catch {
      // Keep already fetched static assets for a retry, but do not publish
      // ticket HTML (or count a successful save) with a missing dependency.
      ready = false;
    }
  }
  return ready && !signal?.aborted;
}

async function offlineFallback() {
  try {
    const cached = await caches.match('/offline');
    if (cached) return cached;
  } catch {
    // Cache API unavailable (private mode, storage pressure) — fall through.
  }
  return new Response(
    `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>iHYPE offline</title>
<style>
/* A service worker cannot read globals.css, so these are the :root tokens
   written out by hand, each labelled with the token it mirrors. A guard in
   wiring-guards.test.ts compares every labelled value against :root, so a
   ground move that leaves this screen behind fails the suite — the way the
   capacitor and themeColor copies already do. This screen is only ever seen
   with no network and no cached /offline, which is exactly when it cannot
   fetch the stylesheet that would otherwise paint it. */
body{margin:0;box-sizing:border-box;background:#ffffff /* --bg */;color:#0a0a0a /* --ink */;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;min-height:100dvh;display:grid;place-items:center;padding:2rem;text-align:center}
h1{font-size:1.75rem;font-weight:700;letter-spacing:-.01em;margin:0 0 .75rem}
p{color:#545458 /* --ink-3 */;line-height:1.55;max-width:400px;margin:0 auto 1.5rem}
a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 1.5rem;background:#e0263e /* --accent */;color:#ffffff /* --ink-on-accent */;border-radius:999px /* --radius-pill */;text-decoration:none;font-weight:600}
</style>
</head>
<body>
<div>
  <h1>You're offline.</h1>
  <p>iHYPE needs a connection to load this page.</p>
  <a href="/">Back to iHYPE</a>
</div>
</body>
</html>`,
    {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    }
  );
}
