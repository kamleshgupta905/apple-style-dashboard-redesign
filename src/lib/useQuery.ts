import { useCallback, useEffect, useRef, useState } from "react";

/** Minimal data hook: loads on mount, supports reload + optional polling. */
export function useQuery<T>(fn: () => Promise<T>, deps: unknown[] = [], opts: { poll?: number; retryMs?: number } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const alive = useRef(true);
  const generation = useRef(0);
  const pending = useRef(false);
  const queued = useRef(false);

  const run = useCallback(async (silent = false) => {
    if (silent && pending.current) {
      queued.current = true;
      return;
    }
    const sequence = ++generation.current;
    pending.current = true;
    queued.current = false;
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const r = await fnRef.current();
      if (!alive.current || sequence !== generation.current) return;
      setData(r);
      setError(null);
    } catch (e: any) {
      if (!alive.current || sequence !== generation.current) return;
      setError(e?.message || "Something went wrong");
    } finally {
      if (alive.current && sequence === generation.current) {
        pending.current = false;
        setLoading(false);
        setRefreshing(false);
        if (queued.current) void run(true);
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    run();
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    if (!opts.poll) return;
    const t = setInterval(() => run(true), opts.poll);
    return () => clearInterval(t);
  }, [opts.poll, run]);

  useEffect(() => {
    if (!opts.retryMs || !error || loading || refreshing || opts.poll) return;
    const retry = () => { if (!document.hidden && !pending.current) void run(true); };
    const timer = window.setInterval(retry, opts.retryMs);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [error, loading, refreshing, opts.retryMs, opts.poll, run]);

  return { data, loading, refreshing, error, reload: () => run(true), reset: () => run(false), setData };
}
