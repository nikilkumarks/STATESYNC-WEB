const CACHE_PREFIX = "statesync-";
const SHELL_CACHE = "statesync-shell-v2";
const ASSET_CACHE = "statesync-assets-v1";
const PRIVATE_SHELL_CACHE = "statesync-private-shell-v2";
const APP_SHELL = ["/", "/offline.html", "/manifest.webmanifest", "/icon.svg"];
const PRIVATE_PATH = /^\/(dashboard|devices|recovery|settings|workspace)(\/|$)/;
const STATIC_ASSET_PATH = /^\/(?:_next\/static\/|favicon\.ico$|icon\.svg$|manifest\.webmanifest$)/;
const MAX_CACHED_ASSETS = 250;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) =>
              key.startsWith(CACHE_PREFIX) &&
              key !== SHELL_CACHE &&
              key !== ASSET_CACHE &&
              key !== PRIVATE_SHELL_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "STATESYNC_CLEAR_PRIVATE_SHELL") {
    event.waitUntil(caches.delete(PRIVATE_SHELL_CACHE));
    return;
  }
  if (event.data?.type === "STATESYNC_CACHE_PRIVATE_ROUTE") {
    if (typeof event.data.path !== "string") {
      return;
    }
    const url = new URL(event.data.path, self.location.origin);
    if (url.origin === self.location.origin && PRIVATE_PATH.test(url.pathname) && !url.search) {
      event.waitUntil(cachePrivateRouteShell(url));
    }
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag !== "statesync-pending-operations") {
    return;
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: "STATESYNC_SYNC_REQUESTED" });
      }
    }),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/auth/") ||
    request.headers.has("rsc") ||
    request.headers.has("next-action")
  ) {
    return;
  }

  if (request.mode === "navigate") {
    if (PRIVATE_PATH.test(url.pathname)) {
      event.respondWith(networkFirstPrivateShell(request));
      return;
    }

    if (url.search.length === 0 && (url.pathname === "/" || url.pathname === "/login" ||
      url.pathname === "/register" || url.pathname === "/forgot-password" ||
      url.pathname === "/reset-password")) {
      event.respondWith(networkFirstShell(request));
      return;
    }

    event.respondWith(networkFirstShell(request));
    return;
  }

  if (STATIC_ASSET_PATH.test(url.pathname)) {
    event.respondWith(cacheFirstAsset(request));
  }
});

async function networkFirstPrivateShell(request) {
  try {
    const response = await fetch(request);
    if (shouldCacheDocument(request, response)) {
      const cache = await caches.open(PRIVATE_SHELL_CACHE);
      await storeResponse(cache, request, response);
    }
    return response;
  } catch {
    const cached = await caches.match(request, { cacheName: PRIVATE_SHELL_CACHE });
    return cached ?? offlineFallback();
  }
}

async function cachePrivateRouteShell(url) {
  try {
    const cache = await caches.open(PRIVATE_SHELL_CACHE);
    const request = new Request(url.href, {
      credentials: "include",
      headers: { accept: "text/html" },
    });
    if (await cache.match(request)) {
      return;
    }
    const response = await fetch(request);
    if (shouldCacheDocument(request, response)) {
      await storeResponse(cache, request, response);
    }
  } catch (error) {
    console.warn("StateSync could not warm this offline route shell.", error);
  }
}

async function networkFirstShell(request) {
  try {
    const response = await fetch(request);
    if (shouldCacheDocument(request, response)) {
      const cache = await caches.open(SHELL_CACHE);
      await storeResponse(cache, request, response);
    }
    return response;
  } catch {
    const cached = await caches.match(request, { cacheName: SHELL_CACHE });
    if (cached) {
      return cached;
    }
    return offlineFallback();
  }
}

function shouldCacheDocument(request, response) {
  const requestUrl = new URL(request.url);
  const responseUrl = new URL(response.url);
  const vary = response.headers.get("vary")?.toLowerCase().split(",").map((value) => value.trim()) ?? [];
  return response.ok &&
    !response.redirected &&
    responseUrl.origin === requestUrl.origin &&
    responseUrl.pathname === requestUrl.pathname &&
    response.headers.get("content-type")?.includes("text/html") === true &&
    !response.headers.has("set-cookie") &&
    !vary.includes("*") &&
    !vary.includes("cookie");
}

async function cacheFirstAsset(request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response.ok) {
    await storeResponse(cache, request, response);
    try {
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_CACHED_ASSETS)).map((key) =>
        cache.delete(key),
      ));
    } catch (error) {
      console.warn("StateSync could not trim its asset cache.", error);
    }
  }
  return response;
}

async function storeResponse(cache, request, response) {
  try {
    await cache.put(request, response.clone());
  } catch (error) {
    console.warn("StateSync could not cache this response; the online response is still available.", error);
  }
}

async function offlineFallback() {
  const fallback = await caches.match("/offline.html", { cacheName: SHELL_CACHE });
  return fallback ?? Response.error();
}
