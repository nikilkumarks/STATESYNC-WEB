"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const PRIVATE_ROUTE = /^\/(dashboard|devices|recovery|settings|workspace)(\/|$)/;

export function OfflineRouteCache() {
  const pathname = usePathname();

  useEffect(() => {
    if (!PRIVATE_ROUTE.test(pathname) || !("serviceWorker" in navigator)) {
      return;
    }
    const requestRouteCache = () => {
      navigator.serviceWorker.controller?.postMessage({
        type: "STATESYNC_CACHE_PRIVATE_ROUTE",
        path: pathname,
      });
    };
    requestRouteCache();
    navigator.serviceWorker.addEventListener("controllerchange", requestRouteCache);
    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", requestRouteCache);
    };
  }, [pathname]);

  return null;
}
