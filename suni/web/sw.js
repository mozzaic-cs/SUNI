// SUNI — service worker. ONE job: when a page load cannot reach SUNI at all,
// show the saved offline page instead of the browser's connection error.
//
// It caches nothing else and touches nothing but top-level page loads: every
// API call, script and image goes to the network exactly as without it, so a
// stale copy of SUNI can never be served. A server that answers — even with
// an error or a login redirect — is passed through untouched.
'use strict';
const CACHE = 'suni-offline-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.add(new Request(OFFLINE, { cache: 'reload' })))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.mode !== 'navigate' || req.method !== 'GET') return;
  event.respondWith(
    fetch(req).catch(() =>
      caches.match(OFFLINE).then((r) => r || Response.error())
    )
  );
});
