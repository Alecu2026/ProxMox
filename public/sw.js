/* Service worker Proxmox Monitor.
 *
 * Face trei lucruri și atât:
 *  1. păstrează în cache fișierele statice (/_next/static/*, /icons/*), care au nume cu hash și nu se schimbă: aplicația pornește mai repede;
 *  2. dacă nu ai internet când deschizi aplicația, arată /offline.html în loc de eroarea browserului;
 *  3. afișează notificările de sistem (pe telefon, „new Notification()” nu merge — doar prin service worker) și deschide mașina când apeși pe ele.
 *
 * NU ține în cache paginile și NICIODATĂ /api/*: datele de monitorizare trebuie să fie mereu cele de acum.
 */
const VERSION = "pvmon-v2";
const STATIC_CACHE = `${VERSION}-static`;
const PRECACHE = ["/offline.html", "/icons/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return; // date vii: direct la rețea

  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(() => caches.match("/offline.html")));
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(STATIC_CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});

// notificare trimisă de server (Web Push): ajunge și când aplicația e închisă
self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { body: event.data.text() };
  }
  event.waitUntil(
    self.registration.showNotification(d.title || "Proxmox Monitor", {
      body: d.body || "",
      tag: d.tag,
      renotify: !!d.tag,
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      data: { url: d.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) {
          return c.focus().then((w) => (w && "navigate" in w ? w.navigate(target) : undefined));
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
