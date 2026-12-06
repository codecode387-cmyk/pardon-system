// Keeps a copy of display.html on the computer that runs the display (for example the EasyWorship computer),
// so pressing refresh never shows a white screen, even on a slow or dropped connection.
// The newest page is always tried first. The saved copy is only used if the internet does not answer within 2.5 seconds.
// Only the display page is stored. Verses always come live from the relay and are never cached here.

const CACHE = "verse-display-v2";   // new name: throws away the old saved copy
const PAGE = "/display.html";
const WAIT_MS = 2500;               // how long to wait for the internet before using the saved copy

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.add(new Request(PAGE, { cache: "reload" })).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  const isDisplay = req.mode === "navigate" && url.origin === self.location.origin && /^\/display(\.html)?$/.test(url.pathname);
  if (!isDisplay) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      // ask the internet for the newest page and keep a copy of it
      const fresh = fetch(PAGE, { cache: "no-cache" })
        .then(async (r) => {
          if (r && r.ok) {
            // a response that came through a redirect cannot be used to answer a page load, so store a plain copy
            const copy = r.redirected ? new Response(await r.clone().blob(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }) : r.clone();
            await cache.put(PAGE, copy);
            return r.redirected ? copy.clone() : r;
          }
          return null;
        })
        .catch(() => null);

      // wait for the newest page, but not longer than WAIT_MS
      const timeout = new Promise((resolve) => setTimeout(() => resolve("slow"), WAIT_MS));
      const first = await Promise.race([fresh, timeout]);
      if (first && first !== "slow") return first;                       // the newest page arrived in time

      const cached = await cache.match(PAGE);
      if (cached) { e.waitUntil(fresh); return cached; }                 // slow or offline: show the saved copy, keep updating it
      const r = await fresh;                                              // nothing saved yet: wait for the internet
      return r || new Response("Display could not load. Check the internet connection and reload.", { status: 503, headers: { "Content-Type": "text/plain" } });
    })
  );
});
