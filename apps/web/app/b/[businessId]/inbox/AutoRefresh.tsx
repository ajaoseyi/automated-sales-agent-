"use client";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

/**
 * Re-render the page from the server every `ms` while the tab is visible:
 * new messages, ticks and status changes show up without a reload. The next
 * refresh waits for the previous one to land.
 */
export function AutoRefresh({ ms }: { ms: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  useEffect(() => {
    if (pending) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      t = setTimeout(() => {
        if (document.visibilityState === "visible") start(() => router.refresh());
        else schedule();
      }, ms);
    };
    schedule();
    const onVisible = () => {
      if (document.visibilityState === "visible") start(() => router.refresh());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (t) clearTimeout(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ms, pending, router]);
  return null;
}
