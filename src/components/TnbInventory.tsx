import { useEffect, useState } from "react";
import { ArrowUpRight, ChevronDown, History } from "lucide-react";
import { api } from "../lib/api";
import { useQuery } from "../lib/useQuery";
import { Card } from "./ui";

type Change = {
  id: number; time: number; initial: boolean; count: number; added: string[]; removed: string[];
};
type Inventory = {
  status: { ok: boolean; checked: number; recorded: boolean; count: number; lastSuccess?: number } | null;
  monitor?: { checked: number; checks: number; delayed: boolean; gapStart: number; gapEnd: number } | null;
  current: { id: string; name: string }[];
  history: { events: Change[]; more: boolean } | null;
};

const indiaTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true,
});
const stamp = (seconds: number) => indiaTime.format(seconds * 1000) + " IST";

export function TnbInventory() {
  const [pages, setPages] = useState<number[]>([]);
  const before = pages[pages.length - 1];
  const q = useQuery(async () => (await api.get<{ data: Inventory }>(
    "/zamplia/tnb-history", { before },
  )).data, [before], { poll: 15000 });
  useEffect(() => {
    const resume = () => { if (!document.hidden) void q.reload(); };
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [q.reload]);

  const { status, history, current, monitor } = q.data ?? {};
  const events = history?.events ?? [];
  const latest = events[0];
  const verified = !!status?.ok && !q.error;
  return (
    <Card className="mt-4 p-4 sm:p-5 lg:mt-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            TNB surveys
            {verified && <span className="rounded-md bg-accent/10 px-2 py-1 text-xs tabular-nums text-accent" aria-live="polite">{status.count} available</span>}
          </h2>
          <p role="status" className="mt-1 text-xs text-ink-2">
            {q.error ? q.error : !q.data ? "Checking TNB…" : !status ? "TNB feed is inactive."
              : !status.ok ? "Couldn’t verify the latest inventory. Retrying automatically."
              : "Checked " + stamp(status.checked)}
          </p>
          {q.data && !q.error && status && (
            <p role="status" className={monitor && !monitor.delayed ? "mt-1 text-xs text-ink-2" : "mt-1 text-xs text-orange"}>
              {monitor ? (monitor.delayed ? "Background checks delayed. Last success " : "Last background check ") + stamp(monitor.checked)
                : "Waiting for the first background check."}
            </p>
          )}
        </div>
        <a className="inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline" href="#/surveys?client=TNB_GLOBAL">
          View surveys <ArrowUpRight size={15} />
        </a>
      </div>
      {verified && !!current?.length && (
        <div className="mt-3 max-h-48 divide-y divide-line overflow-y-auto">
          {current.map(row => (
            <div className="flex flex-wrap gap-x-3 gap-y-1 py-2 text-sm" key={row.id}>
              <span className="font-mono text-ink">{row.id}</span>
              <span className="min-w-0 break-words text-ink-2">{row.name}</span>
            </div>
          ))}
        </div>
      )}
      {q.data && (!history || (verified && !status.recorded)) &&
        <p className="mt-2 text-sm text-orange">Couldn’t update survey history. Retrying automatically.</p>}
      <details className="group mt-3 border-t border-line pt-3 text-sm">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 font-medium text-ink">
          <History size={15} /> Survey history
          {!before && latest && !latest.initial &&
            <span className="text-xs font-normal text-ink-2">Last change · {latest.added.length} added · {latest.removed.length} removed</span>}
          <ChevronDown size={16} className="ml-auto group-open:rotate-180" />
        </summary>
        <p className="mt-2 text-xs text-ink-2">Times show when we first saw each change in TNB’s feed. Local pauses don’t change these counts.</p>
        {monitor && <p className="mt-2 text-xs text-ink-2">{monitor.checks.toLocaleString()} successful background checks</p>}
        {!!monitor?.gapEnd && <p className="mt-2 text-xs text-orange">
          Last gap in background checks · {stamp(monitor.gapStart)} to {stamp(monitor.gapEnd)}. Brief changes may have been missed.
        </p>}
        <div className="mt-2 max-h-80 divide-y divide-line overflow-y-auto" key={before ?? 0}>
          {q.loading ? <p className="py-3">Loading history…</p> : events.map(e => (
            <div key={e.id} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-xs text-ink-2">{stamp(e.time)}</span>
                <span className="font-medium tabular-nums text-ink">{e.initial ? "Starting count" : "Total"} · {e.count}</span>
              </div>
              {!e.initial && <details className="mt-1">
                <summary className="cursor-pointer tabular-nums">
                  <span className="text-green">{e.added.length} added</span> · <span className="text-orange">{e.removed.length} removed</span>
                </summary>
                {!!e.added.length && <p className="mt-1 break-words text-xs">Added · {e.added.join(", ")}</p>}
                {!!e.removed.length && <p className="mt-1 break-words text-xs">Removed · {e.removed.join(", ")}</p>}
              </details>}
            </div>
          ))}
          {!q.loading && !events.length && <p className="py-2 text-ink-2">No survey history yet.</p>}
        </div>
        <div className="flex gap-4 font-semibold text-accent">
          {before && <button onClick={() => setPages(p => p.slice(0, -1))}>Newer</button>}
          {!q.loading && history?.more && <button onClick={() => setPages(p => [...p, events[events.length - 1].id])}>Older</button>}
        </div>
      </details>
    </Card>
  );
}
