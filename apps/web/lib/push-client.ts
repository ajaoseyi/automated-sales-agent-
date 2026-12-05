import type { PushLevel } from "@sa/db";
import { removePushSubscription, savePushSubscription } from "./push-actions";

/** Browser-side Web Push helpers (used by client components only). */

export type PushState = "unsupported" | "needs-install" | "denied" | "off" | "on";

export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && typeof window.Notification === "function";

/** iPhone/iPad Safari only allows push for a site added to the Home Screen. */
export function needsInstall(): boolean {
  if (typeof window === "undefined") return false;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  return ios && !standalone;
}

export async function registerWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    return null;
  }
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registerWorker();
  return reg ? reg.pushManager.getSubscription() : null;
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const b64url = (buf: ArrayBuffer | null) =>
  buf ? btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "";

/** Store a subscription on the server for the signed-in user. */
export async function saveSubscription(sub: PushSubscription, level?: PushLevel) {
  return savePushSubscription({ endpoint: sub.endpoint, p256dh: b64url(sub.getKey("p256dh")), auth: b64url(sub.getKey("auth")), level });
}

/**
 * Ask permission (must run from a click) and subscribe this browser.
 * Returns the final state.
 */
export async function enablePush(vapidKey: string, level?: PushLevel): Promise<{ state: PushState; level?: PushLevel; error?: string }> {
  if (!pushSupported()) return { state: "unsupported" };
  if (needsInstall()) return { state: "needs-install" };
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return { state: permission === "denied" ? "denied" : "off" };
  const reg = await registerWorker();
  if (!reg) return { state: "off", error: "This browser blocked the alert service. Try another browser." };
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another server key can't receive our pushes.
  if (sub && b64url(sub.options.applicationServerKey) !== vapidKey) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  try {
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidKey) });
  } catch {
    return { state: "off", error: "Couldn't turn alerts on in this browser." };
  }
  const r = await saveSubscription(sub, level);
  if (r.error) return { state: "off", error: r.error };
  return { state: "on", level: r.level };
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await removePushSubscription(sub.endpoint).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
