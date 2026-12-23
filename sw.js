"use strict";

/* Service worker: a small helper script the browser keeps in the background.
   It sits between the app and the internet. The first time you visit, it saves a copy of
   every file the app needs in a box called the "cache". After that it hands out the saved
   copies, so the app opens even with no internet.

   To publish a new version of the app: change a file, then raise the number in CACHE_NAME
   (v1 -> v2). The new service worker then saves fresh copies and deletes the old box. */
const CACHE_NAME = "family-budget-v7";

// Relative paths (no leading "/"), so this also works when the app lives in a sub-folder
// like https://name.github.io/budget-tracker/
const FILES = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "logic.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png",
  "icons/favicon.svg",
];

// 1. Install: save all the files
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(FILES)));
  self.skipWaiting(); // do not wait for old tabs to close
});

// 2. Activate: delete boxes from older versions of THIS app only.
// Other apps on the same website (like github.io) keep their own boxes, so never touch those.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names.filter((n) => n.startsWith("family-budget-") && n !== CACHE_NAME).map((n) => caches.delete(n)),
        ),
      )
      .then(() => self.clients.claim()) // start helping the open pages right away
  );
});

// 3. Fetch: for every request, use the saved copy first; if there is none, ask the internet
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (new URL(request.url).origin !== self.location.origin) return; // only our own files

  event.respondWith(
    // ignoreSearch: "style.css?v=1" and "style.css" are the same saved file
    caches.match(request, { ignoreSearch: true }).then((saved) => {
      if (saved) return saved;
      return fetch(request).catch(() => {
        // No internet and not saved: for a page, show the app; otherwise give up quietly
        if (request.mode === "navigate") return caches.match("index.html");
        return Response.error();
      });
    })
  );
});
