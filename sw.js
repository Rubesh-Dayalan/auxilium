/* Auxilium: the page always comes from the network when online; the course files are cached once (their names change with each version). */
const C = "aux-course-20270102-offer";
self.addEventListener("install", (e) => { self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  if (/\/app-[^/]+\.txt$/.test(u.pathname)) {
    e.respondWith(caches.open(C).then((c) => c.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
    return;
  }
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const rc = r.clone(); caches.open(C).then((c) => c.put(e.request, rc)); } return r; }).catch(() => caches.match(e.request).then((h) => h || caches.match("./"))));
});
