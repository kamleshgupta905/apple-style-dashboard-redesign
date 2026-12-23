import { useEffect, useState } from "react";
import { Copy, Check, Database, BookOpen } from "lucide-react";
import { isAccessKey32 } from "../lib/partnerKey";
import { useRealtime } from "../lib/useRealtime";
import { useQuery } from "../lib/useQuery";

export function VendorFeed() {
  const [copied, setCopied] = useState(false);
  const [input, setInput] = useState("");
  const [credential, setCredential] = useState("");
  const query = useQuery(async () => {
    if (!credential) return null;
    const response = await fetch("/api/supply/projects", {
      headers: { "access-key": credential }, cache: "no-store", redirect: "error",
    });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403
      ? "Check your partner key and account status." : "The partner feed is unavailable. Try again.");
    return response.json();
  }, [credential]);
  useRealtime(["smr_projects", "smr_vendor_allotments", "smr_leads"], query.reload, !!credential);
  const { loading, error } = query;
  const feedData = credential && !error && !loading ? query.data : null;

  useEffect(() => {
    const previous = document.title;
    document.title = "VMH GROUP · Partner Survey JSON Feed";
    return () => { document.title = previous; };
  }, []);

  const copyJson = () => {
    if (!feedData) return;
    navigator.clipboard?.writeText(JSON.stringify(feedData, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="min-h-screen w-full bg-[#0b0c0e] text-[#eef0f3] p-4 sm:p-8 font-mono text-xs">
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 rounded-xl bg-[#13151a] border border-white/10">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 shrink-0 rounded-lg bg-indigo-500/15 border border-indigo-500/25 text-indigo-400 flex items-center justify-center">
              <Database className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white flex items-center gap-2.5 font-sans">
                <span>VMH GROUP · Partner Survey Feed</span>
                <span className="text-[11px] font-mono text-emerald-400 tabular-nums">
                  · {feedData?.total ?? feedData?.total_active_surveys ?? 0} Live Studies
                </span>
              </div>
              <div className="text-[11px] text-white/55 flex items-center gap-1.5 mt-0.5 truncate">
                <span>GET /api/supply/projects</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!feedData}
              onClick={copyJson}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium transition cursor-pointer font-sans"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? "Copied JSON" : "Copy JSON"}
            </button>
            <a
              href="#/api-docs"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition font-sans"
            >
              <BookOpen className="w-3.5 h-3.5" />
              Partner API Docs
            </a>
          </div>
        </div>

        <form className="flex flex-wrap gap-3 items-center" onSubmit={e => {
          e.preventDefault();
          if (!isAccessKey32(input)) return;
          if (credential === input.trim()) void query.reload();
          setCredential(input.trim());
          setInput("");
        }}>
          <input type="password" autoComplete="new-password" aria-label="Partner access key" placeholder="Partner access key"
            className="rounded-lg p-3 bg-white/10" value={input} onChange={e => setInput(e.target.value)} />
          <button disabled={!isAccessKey32(input)} className="rounded-lg bg-indigo-600 p-3 disabled:opacity-50">Load feed</button>
          {credential && <button type="button" onClick={() => { setCredential(""); setInput(""); }}>Clear key</button>}
        </form>
        <div className="relative rounded-xl bg-[#090d13] border border-white/10 p-5 overflow-x-auto shadow-2xl">
          {loading ? (
            <div className="py-20 text-center text-white/45 font-sans">Loading partner supply inventory...</div>
          ) : (
            <pre className="text-emerald-400/95 leading-relaxed text-[12px] font-mono tabular-nums">
              {error || (feedData ? JSON.stringify(feedData, null, 2) : "Enter your partner key to see live assignments.")}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
