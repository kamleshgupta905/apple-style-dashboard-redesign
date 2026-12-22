import { useEffect, useRef } from "react";
import { supabase } from "./supabase";

/**
 * Emit an in-app realtime sync signal when local API mutations complete.
 * Guarantees instant UI updates alongside Supabase postgres_changes.
 */
export function emitRealtimeEvent(table: string, detail?: any) {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent("smr:realtime", { detail: { table, ...detail } }));
    if (table === "smr_leads") localStorage.setItem("smr:traffic-change", String(Date.now()));
  } catch {}
}

// PHP callbacks can finish without a Postgres event. One lightweight check
// per visible tab covers all mounted traffic views, including nested dialogs.
const listeners = new Set<() => void>();
function watchOutcomes(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) startWatching();
  return () => {
    listeners.delete(notify);
    if (!listeners.size) stopWatching();
  };
}
let stopWatching = () => {};
function startWatching() {
  let revision: string | undefined;
  let pending = false;
  let lastCheck = Date.now();
  const controller = new AbortController();
  const refresh = () => listeners.forEach(fn => fn());
  const check = async () => {
    if (pending || document.hidden) return;
    if (Date.now() - lastCheck >= 20000) {
      lastCheck = Date.now();
      refresh();
    }
    pending = true;
    const request = new AbortController();
    const timeout = window.setTimeout(() => request.abort(), 6000);
    const abort = () => request.abort();
    controller.signal.addEventListener("abort", abort);
    try {
      const res = await fetch("/api/index.php?route=survey/outcome-revision", {
        cache: "no-store", signal: request.signal,
      });
      if (!res.ok) return;
      const next = (await res.json()).revision;
      if (typeof next !== "string" || controller.signal.aborted) return;
      if (revision !== undefined && revision !== next) refresh();
      revision = next;
    } catch { /* Retry on the next tick. */ }
    finally {
      controller.signal.removeEventListener("abort", abort);
      clearTimeout(timeout);
      pending = false;
    }
  };
  const resume = () => { if (!document.hidden) { refresh(); void check(); } };
  const storage = (e: StorageEvent) => { if (e.key === "smr:traffic-change") refresh(); };
  window.addEventListener("storage", storage);
  window.addEventListener("online", resume);
  document.addEventListener("visibilitychange", resume);
  const timer = window.setInterval(check, 3000);
  void check();
  stopWatching = () => {
    clearInterval(timer);
    controller.abort();
    window.removeEventListener("storage", storage);
    window.removeEventListener("online", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}

/**
 * Universal Supabase Realtime Hook
 * Subscribes to postgres_changes on one or more tables + local mutation broadcasts,
 * using a fresh callback ref and a 250ms debounce to coalesce bulk bursts.
 */
export function useRealtime(
  tables: string | string[],
  onChange: (payload: any) => void,
  enabled: boolean = true,
) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const key = Array.isArray(tables) ? tables.join(",") : tables;

  useEffect(() => {
    if (!enabled) return;

    const tableList = Array.isArray(tables) ? tables : [tables];
    const tableSet = new Set(tableList);
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const trigger = (payload: any) => {
      if (debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        onChangeRef.current(payload);
      }, 250);
    };

    const channelId = `realtime_${tableList.join("_")}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const channel = supabase.channel(channelId);

    tableList.forEach((table) => {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table },
        (payload) => trigger(payload),
      );
    });

    let connected = false;
    channel.subscribe(status => {
      if (status === "SUBSCRIBED") {
        if (connected) trigger({ eventType: "RECONNECTED" });
        connected = true;
      }
    });
    const unsubscribe = tableSet.has("smr_leads")
      ? watchOutcomes(() => trigger({ table: "smr_leads", eventType: "OUTCOME" }))
      : undefined;

    const handleLocalEvent = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (!detail?.table || tableSet.has(detail.table)) {
        trigger(detail || { eventType: "LOCAL_MUTATION" });
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener("smr:realtime", handleLocalEvent);
    }

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      if (typeof window !== "undefined") {
        window.removeEventListener("smr:realtime", handleLocalEvent);
      }
      unsubscribe?.();
      supabase.removeChannel(channel);
    };
  }, [key, enabled]);
}
