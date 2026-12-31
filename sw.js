const CACHE_NAME = "hk-today-route-play-v4";
const SHELL = [
  "./",
  "./index.html",
  "./guide.html",
  "./privacy.html",
  "./styles.css?v=1",
  "./route-engine.js?v=1",
  "./cloud-sync.js?v=1",
  "./app.js?v=1",
  "./manifest.webmanifest?v=1",
  "./icons/icon-192.png?v=55",
  "./icons/icon-512.png?v=55",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  const isDynamic = url.searchParams.has("shared_text") || url.searchParams.has("shared_url") || url.searchParams.has("import");
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res && res.status === 200 && !isDynamic) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || (e.request.mode === "navigate" ? caches.match("./index.html") : undefined)))
  );
});
