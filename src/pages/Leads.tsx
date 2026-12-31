import { useMemo, useState } from "react";
import { Download, Pause, Play } from "lucide-react";
import { api, isVendorAccount, isCompleteSt, isOverquotaSt, isSecuritySt, isTerminateSt, type Lead } from "../lib/api";
import { useQuery } from "../lib/useQuery";
import { exportCSV, formatDate, num, timeAgo } from "../lib/utils";
import { useRealtime } from "../lib/useRealtime";
import {
  Button,
  Card,
  CopyButton,
  CountUp,
  DataTable,
  EmptyState,
  ErrorState,
  Modal,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  type Column,
} from "../components/ui";
import { Stacked } from "../components/charts";
import { PERMS, usePermissions } from "../lib/permissions";
import { cn } from "../utils/cn";

interface Summary {
  total_clicks: number;
  total_completes: number;
  total_terminates: number;
  total_overquota: number;
  conversion_rate: number;
}

export function Leads() {
  const { can, user } = usePermissions();
  const isVendor = isVendorAccount(user);
  const [live, setLive] = useState(true);

  const vendorsQuery = useQuery(async () => (await api.get<{ data: any[] }>("/vendors")).data || [], []);
  const uName = (user?.username || "").toLowerCase().trim();
  const rName = (user?.name || "").toLowerCase().trim();
  const uEmail = (user?.email || "").toLowerCase().trim();
  const uVendorCode = String(user?.vendor_code || user?.vendor_id || user?.supplier_id || "").toLowerCase().trim();

  const matchedVendor = useMemo(() => {
    if (!isVendor) return null;
    return (vendorsQuery.data || []).find((v: any) => {
      const vc = String(v.vendor_code || v.vendor_id || "").toLowerCase().trim();
      const vn = (v.vendor_name || v.name || "").toLowerCase().trim();
      const ve = (v.email || "").toLowerCase().trim();
      const vid = String(v.id || "").toLowerCase().trim();
      return (
        (uVendorCode && (vc === uVendorCode || vid === uVendorCode || vn === uVendorCode)) ||
        (vc && (vc === uName || vc === rName)) ||
        (vn && (vn === uName || vn === rName)) ||
        (ve && uEmail && ve === uEmail)
      );
    }) || null;
  }, [isVendor, vendorsQuery.data, uVendorCode, uName, rName, uEmail]);

  const vendorIdentifiers = useMemo(() => {
    const set = new Set<string>();
    if (uVendorCode) set.add(uVendorCode);
    if (user?.vendor_code) set.add(String(user.vendor_code).toLowerCase().trim());
    if (user?.vendor_id) set.add(String(user.vendor_id).toLowerCase().trim());
    if (user?.supplier_id) set.add(String(user.supplier_id).toLowerCase().trim());
    if (matchedVendor) {
      if (matchedVendor.vendor_code) set.add(String(matchedVendor.vendor_code).toLowerCase().trim());
      if (matchedVendor.vendor_id) set.add(String(matchedVendor.vendor_id).toLowerCase().trim());
      if (matchedVendor.vendor_name) set.add(matchedVendor.vendor_name.toLowerCase().trim());
      if (matchedVendor.name) set.add(matchedVendor.name.toLowerCase().trim());
      if (matchedVendor.id != null) set.add(String(matchedVendor.id).toLowerCase().trim());
    }
    if (uName) set.add(uName);
    if (rName) set.add(rName);
    return set;
  }, [uVendorCode, user, matchedVendor, uName, rName]);

  const activeVendorCode =
    user?.vendor_code ||
    matchedVendor?.vendor_code ||
    user?.supplier_id ||
    user?.username ||
    "VND";

  const q = useQuery(
    async () => {
      const r = await api.get<{ data: Lead[]; summary: Summary }>("/leads", { history: true });
      return { leads: r.data || [], summary: r.summary };
    },
    [],
    { poll: live ? 10000 : undefined },
  );

  // Live Supabase Realtime Stream: auto-refresh immediately when any lead or entrance is recorded
  useRealtime("smr_leads", () => q.reload(), live);

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [vendor, setVendor] = useState("all");
  const [open, setOpen] = useState<Lead | null>(null);

  // Filter leads strictly for this vendor if isVendor is true
  const filteredLeads = useMemo(() => {
    const raw = q.data?.leads || [];
    if (!isVendor) return raw;
    if (vendorsQuery.loading && !vendorsQuery.data) return [];
    return raw.filter((l: any) => {
      const lvc = String(l.vendor_code || "").toLowerCase().trim();
      const lvn = (l.vendor_name || "").toLowerCase().trim();
      const lvid = String(l.vendor_id || "").toLowerCase().trim();
      return (
        (lvc && vendorIdentifiers.has(lvc)) ||
        (lvn && vendorIdentifiers.has(lvn)) ||
        (lvid && vendorIdentifiers.has(lvid))
      );
    });
  }, [q.data?.leads, isVendor, vendorsQuery.loading, vendorsQuery.data, vendorIdentifiers]);

  const vendors = useMemo(() => [...new Set(q.data?.leads?.map((l) => l.vendor_code) || [])], [q.data?.leads]);
  const statuses = useMemo(() => [...new Set(filteredLeads.map((l) => l.status))], [filteredLeads]);

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    return filteredLeads.filter(
      (l) =>
        (status === "all" || l.status === status) &&
        (isVendor || vendor === "all" || l.vendor_code === vendor) &&
        (!t || [l.uid, l.transaction_id, l.ip_address, l.project_id, l.project_name, l.country, isVendor ? "" : l.client_name].some((x) => String(x ?? "").toLowerCase().includes(t))),
    );
  }, [filteredLeads, search, status, vendor, isVendor]);

  const s = q.data?.summary;
  const cols: Column<Lead>[] = [
    { key: "created_at", header: "Time", sortValue: (l) => l.created_at, render: (l) => (
        <div>
          <p className="font-medium">{timeAgo(l.created_at)}</p>
          <p className="text-[12px] text-ink-3">{formatDate(l.created_at)}</p>
        </div>
      ) },
    { key: "uid", header: "Respondent", primary: true, render: (l) => <span className="font-mono text-[13px] font-semibold">{l.uid}</span> },
    { key: "project_name", header: "Study", render: (l) => <span className="block max-w-[240px]"><span className="block font-mono">#{l.project_id}</span><span className="block truncate">{isVendor ? "VMH GROUP · VMH Research Study" : [l.client_name, l.project_name].filter(Boolean).join(" · ")}</span></span> },
    ...(!isVendor
      ? [{ key: "vendor_code", header: "Vendor", render: (l: Lead) => <span className="font-mono text-[12.5px]">{l.vendor_code}</span> }]
      : []),
    { key: "country", header: "Country", sortValue: (l) => l.country || "" },
    { key: "ip", header: "IP", hideMobile: true, render: (l) => <span className="block max-w-[140px] truncate font-mono text-[12px] text-ink-3">{l.ip_address}</span> },
    { key: "status", header: "Status", sortValue: (l) => l.status, render: (l) => <StatusBadge status={l.status} /> },
  ];

  const tiles = useMemo(() => {
    if (!isVendor && s) {
      return [
        { label: "Clicks", value: num(s?.total_clicks) },
        { label: "Completes", value: num(s?.total_completes), tone: "text-green" },
        { label: "Terminates", value: num(s?.total_terminates), tone: "text-red" },
        { label: "Conversion", value: num(s?.conversion_rate), suffix: "%", tone: "text-accent" },
      ];
    }
    const clicks = filteredLeads.length;
    const completes = filteredLeads.filter((l) => isCompleteSt(l.status)).length;
    const terminates = filteredLeads.filter(
      (l) => isTerminateSt(l.status) || isOverquotaSt(l.status) || isSecuritySt(l.status),
    ).length;
    const conv = clicks > 0 ? Number(((completes / clicks) * 100).toFixed(1)) : 0;
    return [
      { label: "My Inbound Clicks", value: clicks },
      { label: "My Completes", value: completes, tone: "text-green" },
      { label: "Terminates / Screenouts", value: terminates, tone: "text-red" },
      { label: "Conversion (IR)", value: conv, suffix: "%", tone: "text-accent" },
    ];
  }, [isVendor, s, filteredLeads]);

  if (q.error && !q.data) return <ErrorState message={q.error} onRetry={q.reset} />;

  const counts = (bucket: string) => {
    return filteredLeads.filter((l) => {
      const s = String(l.status || "").toLowerCase().trim();
      if (bucket === "Complete") return ["complete", "completed", "10"].includes(s);
      if (bucket === "Pending") return ["pending", "started", ""].includes(s);
      if (bucket === "Terminates") return ["terminate", "terminates", "terminated", "overquota", "quota full", "quotafull", "20", "30"].includes(s);
      if (bucket === "Security") return ["security", "security terminate", "quality_terminate", "40", "blocked"].includes(s);
      return l.status === bucket;
    }).length;
  };

  return (
    <div>
      <PageHeader
        title={isVendor ? "My Traffic Stream" : "Traffic stream"}
        subtitle={
          isVendor
            ? `Every respondent from your panel (${activeVendorCode}) routed through the gateway, in real time.`
            : "Every respondent routed through the gateway, in real time."
        }
        actions={
          <>
            <Button variant="secondary" icon={live ? <Pause size={15} /> : <Play size={15} />} onClick={() => setLive((v) => !v)}>
              {live ? "Pause live" : "Go live"}
            </Button>
            {can(PERMS.LEADS_EXPORT) && (
              <Button
                variant="secondary"
                icon={<Download size={15} />}
                onClick={() =>
                  exportCSV(
                    "traffic-leads",
                    ["Time", "UID", "Study ID", "Study", "Vendor", "Country", "IP", "Status", "Reason"],
                    rows.map((l) => [l.created_at, l.uid, l.project_id, l.project_name, l.vendor_code, l.country, l.ip_address, l.status, l.reason]),
                  )
                }
              >
                Export
              </Button>
            )}
          </>
        }
      />

      {q.error && <p role="status" className="mb-3 text-sm text-orange">Showing the last successful update. {q.error}</p>}
      <div className="stagger mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {tiles.map((t) => (
          <Card key={t.label} className="p-4 sm:p-5">
            <p className="text-[13px] font-medium text-ink-3">{t.label}</p>
            <p className={cn("mt-0.5 text-[28px] font-bold tracking-tight tabular", t.tone)}>
              <CountUp value={t.value} suffix={t.suffix} />
            </p>
          </Card>
        ))}
      </div>

      {filteredLeads.length > 0 && (
        <Card className="anim-fade-up mb-5 p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[14px] font-semibold">Outcome mix</p>
            <div className="flex items-center gap-1.5 text-[12px] text-ink-3">
              <span className={cn("h-2 w-2 rounded-full", live ? "bg-green" : "bg-ink-3/40")} />
              {live ? "Auto-refresh · 10s" : "Paused"}
            </div>
          </div>
          <Stacked
            parts={[
              { label: "Complete", value: counts("Complete"), color: "var(--green)" },
              { label: "Pending", value: counts("Pending"), color: "var(--orange)" },
              { label: "Terminates", value: counts("Terminates"), color: "var(--red)" },
              { label: "Security", value: counts("Security"), color: "var(--purple)" },
            ]}
          />
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-ink-2">
            {[
              ["Complete", "var(--green)"],
              ["Pending", "var(--orange)"],
              ["Terminates", "var(--red)"],
              ["Security", "var(--purple)"],
            ].map(([k, c]) => (
              <span key={k} className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ background: c }} />
                {k} <b className="text-ink tabular">{counts(k)}</b>
              </span>
            ))}
          </div>
        </Card>
      )}

      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(l) => l.id}
        loading={q.loading}
        onRowClick={setOpen}
        pageSize={12}
        empty={<EmptyState title="No sessions found" message="Adjust filters, or wait for new traffic." />}
        toolbar={
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <SearchInput value={search} onChange={setSearch} placeholder="UID, transaction ID, study, IP" className="sm:w-72" />
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <Select value={status} onChange={(e) => setStatus(e.target.value)} className="!h-10 !text-[14px] sm:w-44" aria-label="Status">
                <option value="all">All outcomes</option>
                {statuses.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
              {!isVendor && (
                <Select value={vendor} onChange={(e) => setVendor(e.target.value)} className="!h-10 !text-[14px] sm:w-44" aria-label="Vendor">
                  <option value="all">All vendors</option>
                  {vendors.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </Select>
              )}
            </div>
            <p className="text-[13px] text-ink-3 sm:ml-auto">{rows.length} sessions</p>
          </div>
        }
      />

      <Modal open={!!open} onClose={() => setOpen(null)} drawer title="Session details" subtitle={open?.uid}>
        {open && (
          <div className="space-y-5">
            <StatusBadge status={open.status} />
            <dl className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
              {[
                ["Study", `${open.project_name}`],
                ["Study ID", open.project_id],
                ...(open.transaction_id ? [["Transaction ID", open.transaction_id]] : []),
                ...(open.receipt_cpi != null ? [["Vendor CPI", "$" + Number(open.receipt_cpi).toFixed(2)]] : []),
                ...(!isVendor ? [["Vendor", `${open.vendor_name || ""} (${open.vendor_code})`]] : []),
                ["Country", open.country],
                ["IP address", open.ip_address],
                ["Reason", open.reason],
                ["Logged", formatDate(open.created_at)],
              ].map(([k, v]) => (
                <div key={k} className="flex items-start justify-between gap-4 px-4 py-3">
                  <dt className="shrink-0 text-[14px] text-ink-3">{k}</dt>
                  <dd className="break-all text-right text-[14px] font-medium">{v || "—"}</dd>
                </div>
              ))}
            </dl>
            <CopyButton text={open.ip_address || ""} label="Copy IP" size="md" />
          </div>
        )}
      </Modal>
    </div>
  );
}
