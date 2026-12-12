const CACHE = "agy-shell-v65";
const ASSETS = [
  "/",
  "/index.html",
  "/css/tokens.css",
  "/css/base.css",
  "/css/chat.css",
  "/css/sheets.css",
  "/css/sidebar.css",
  "/css/harness.css",
  "/css/desktop-settings.css",
  "/css/liquid-glass.css",
  "/js/state.js",
  "/js/liquid-glass.js",
  "/js/translate.js",
  "/js/markdown.js",
  "/js/quota.js",
  "/js/chat.js",
  "/js/sidebar.js",
  "/js/modals.js",
  "/js/settings-desktop.js",
  "/js/acp.js",
  "/js/main.js",
  "/js/harness.js",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png"
];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS).catch(() => {}))
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname === "/sw.js" || url.pathname === "/acp" || url.pathname === "/health" || url.pathname.startsWith("/api/")) {
    return;
  }
  e.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((resp) => {
        if (resp && resp.status === 200) {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return resp;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match("/")))
  );
});
