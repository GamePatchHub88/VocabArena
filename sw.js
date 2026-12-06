/* Service Worker بسيط وآمن: يجعل الموقع يُفتح فوراً وحتى دون اتصال. لا يخزّن طلبات /api أبداً. */
const V = "va-v2", SHELL = ["/", "/favicon.svg", "/icon-512.png", "/apple-touch-icon.png", "/manifest.webmanifest"];
self.addEventListener("install", e => { e.waitUntil(caches.open(V).then(c => Promise.allSettled(SHELL.map(u => c.add(u)))).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api")) return;
  if (r.mode === "navigate") {   // الصفحة: الشبكة أولاً (لنحصل على آخر إصدار) ثم النسخة المحفوظة عند انقطاع الاتصال
    e.respondWith(fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put("/", cp)); } return res; }).catch(() => caches.match("/")));
    return;
  }
  e.respondWith(caches.match(r).then(hit => {   // الملفات الثابتة: من الذاكرة فوراً مع تحديثها في الخلفية
    const net = fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); } return res; }).catch(() => hit);
    return hit || net;
  }));
});
