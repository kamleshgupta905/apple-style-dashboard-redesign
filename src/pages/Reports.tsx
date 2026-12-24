import { settlement } from "../lib/settlement";
import { useMemo, useState } from "react";
import { ChevronRight, Download, Eye, Globe, Laptop, Layers, Users } from "lucide-react";
import {
  api,
  isVendorAccount,
  isCompleteSt,
  isOverquotaSt,
  isSecuritySt,
  isTerminateSt,
  type Lead,
} from "../lib/api";
import { useQuery } from "../lib/useQuery";
import { useRealtime } from "../lib/useRealtime";
import { usePermissions } from "../lib/permissions";
import { exportCSV, formatDate, money, num } from "../lib/utils";
import {
  Badge,
  Button,
  Card,
  CountUp,
  DataTable,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Segmented,
  StatusBadge,
  type Column,
} from "../components/ui";
import { BarList } from "../components/charts";
import { cn } from "../utils/cn";

type Tab = "projects" | "clients" | "vendors";
type DrillMetric = "clicks" | "completes" | "terminates" | "overquota" | "security";

interface DrillState {
  title: string;
  subtitle: string;
  metric: DrillMetric;
  reportedCount: number;
  rows: Lead[];
}

const METRIC_LABELS: Record<DrillMetric, string> = {
  clicks: "Clicks",
  completes: "Completes",
  terminates: "Terminates",
  overquota: "Overquota",
  security: "Security Terminates",
};

const normKey = (v?: string | number | null) => String(v ?? "").toLowerCase().trim();

export function Reports() {
  const { user } = usePermissions();
  const isVendor = isVendorAccount(user);

  const [tab, setTab] = useState<Tab>(isVendor ? "vendors" : "projects");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [drill, setDrill] = useState<DrillState | null>(null);
  const [drillSearch, setDrillSearch] = useState("");
  const [detailClient, setDetailClient] = useState<any | null>(null);
  const [clientTab, setClientTab] = useState<"studies" | "usage" | "sessions">("studies");
  const [clientDetailSearch, setClientDetailSearch] = useState("");
  const [detailStudy, setDetailStudy] = useState<any | null>(null);

  const q = useQuery(
    async () =>
      (
        await api.get<{
          data: { clients: any[]; vendors: any[]; projects: any[]; leads?: Lead[] };
        }>("/reports/unified", { fromDate: from, toDate: to })
      ).data,
    [from, to],
    { retryMs: 10000 },
  );

  useRealtime(["smr_leads", "smr_projects", "smr_vendors", "smr_vendor_allotments"], () => {
    q.reload();
    allotsQuery.reload();
  });

  const d = q.data;

  // Build vendor identifiers if logged in as a vendor
  const vendorIdentifiers = useMemo(() => {
    const set = new Set<string>();
    if (!isVendor || !user) return set;
    [user.vendor_code, user.vendor_id, user.supplier_id, user.username, user.name]
      .map(normKey)
      .filter(Boolean)
      .forEach((k) => set.add(k));
    (d?.vendors || []).forEach((v) => {
      const vc = normKey(v.vendor_code || v.vendor_id);
      const vn = normKey(v.vendor_name || v.name);
      const ve = normKey(v.email);
      const vid = normKey(v.id);
      const uEmail = normKey(user.email);
      if (
        (vc && set.has(vc)) ||
        (vn && set.has(vn)) ||
        (vid && set.has(vid)) ||
        (ve && uEmail && ve === uEmail)
      ) {
        [vc, vn, vid].filter(Boolean).forEach((k) => set.add(k));
      }
    });
    return set;
  }, [isVendor, user, d?.vendors]);

  const scopedLeads = useMemo(() => {
    const all = d?.leads || [];
    if (!isVendor) return all;
    return all.filter((l) => {
      const lvc = normKey(l.vendor_code);
      const lvn = normKey(l.vendor_name);
      return (lvc && vendorIdentifiers.has(lvc)) || (lvn && vendorIdentifiers.has(lvn));
    });
  }, [d?.leads, isVendor, vendorIdentifiers]);

  const matchingVendors = useMemo(() => {
    const all = d?.vendors || [];
    if (!isVendor) return all;
    return all.filter((v) => {
      const vc = normKey(v.vendor_code || v.vendor_id);
      const vn = normKey(v.vendor_name || v.name);
      const vid = normKey(v.id);
      return (vc && vendorIdentifiers.has(vc)) || (vn && vendorIdentifiers.has(vn)) || (vid && vendorIdentifiers.has(vid));
    });
  }, [d?.vendors, isVendor, vendorIdentifiers]);

  const allotsQuery = useQuery(
    async () => (isVendor ? (await api.get<{ data: any[] }>("/vendor/allotments")).data || [] : []),
    [isVendor],
    { retryMs: 10000 },
  );

  const scopedProjects = useMemo(() => {
    const all = d?.projects || [];
    if (!isVendor) return all;
    const myAllots = (allotsQuery.data || []).filter((a: any) => {
      const vid = normKey(a.vendor_id);
      const vname = normKey(a.vendor_name);
      return (vid && vendorIdentifiers.has(vid)) || (vname && vendorIdentifiers.has(vname));
    });
    const allotMap = new Map<string, any>();
    myAllots.forEach((a: any) => allotMap.set(String(a.project_id), a));

    const myPids = new Set([...scopedLeads.map((l) => String(l.project_id)), ...myAllots.map((a: any) => String(a.project_id))]);
    const matchedFromProjects = all
      .filter((p) => myPids.has(String(p.project_id)))
      .map((p) => {
        const pLeads = scopedLeads.filter((l) => String(l.project_id) === String(p.project_id));
        const allot = allotMap.get(String(p.project_id));
        const completes = pLeads.filter((l) => isCompleteSt(l.status)).length;
        const clicks = Math.max(pLeads.length, completes);
        const terminates = pLeads.filter((l) => isTerminateSt(l.status)).length;
        const overquota = pLeads.filter((l) => isOverquotaSt(l.status)).length;
        const conv = clicks > 0 ? Number(((completes / clicks) * 100).toFixed(1)) : 0;
        const vendorCpi = num(allot?.vendor_cpi);
        const vendorPayout = settlement(pLeads, allot ? [allot] : []).total_payout;
        return {
          ...p,
          client_name: "VMH GROUP",
          cpi: vendorCpi,
          total_clicks: clicks,
          total_completes: completes,
          total_terminates: terminates,
          total_overquota: overquota,
          conversion_rate: conv,
          total_revenue: vendorPayout,
          status: allot?.status || p.status,
        };
      });

    const existingPids = new Set(matchedFromProjects.map((p) => String(p.project_id)));
    const extraFromAllots = myAllots
      .filter((a: any) => !existingPids.has(String(a.project_id)))
      .map((a: any) => {
        const pid = String(a.project_id);
        const pLeads = scopedLeads.filter((l) => String(l.project_id) === pid);
        const completes = pLeads.filter((l) => isCompleteSt(l.status)).length;
        const clicks = Math.max(pLeads.length, completes);
        const terminates = pLeads.filter((l) => isTerminateSt(l.status)).length;
        const overquota = pLeads.filter((l) => isOverquotaSt(l.status)).length;
        const conv = clicks > 0 ? Number(((completes / clicks) * 100).toFixed(1)) : 0;
        const vendorCpi = num(a.vendor_cpi);
        const vendorPayout = settlement(pLeads, [a]).total_payout;
        return {
          project_id: pid,
          project_name: `Study #${pid}`,
          client_name: "VMH GROUP",
          cpi: vendorCpi,
          total_clicks: clicks,
          total_completes: completes,
          total_terminates: terminates,
          total_overquota: overquota,
          conversion_rate: conv,
          total_revenue: vendorPayout,
          status: a.status || "Live",
        };
      });

    return [...matchedFromProjects, ...extraFromAllots];
  }, [d?.projects, isVendor, allotsQuery.data, vendorIdentifiers, scopedLeads, from, to]);

  const scopedVendors = useMemo(() => {
    if (!isVendor) return matchingVendors;
    return matchingVendors.map(v => {
      const vendor = normKey(v.vendor_code || v.vendor_id);
      const leads = scopedLeads.filter(l => normKey(l.vendor_code) === vendor || normKey(l.vendor_name) === normKey(v.vendor_name));
      const assignments = (allotsQuery.data || []).filter(a => normKey(a.vendor_id) === vendor);
      const completes = num(v.total_completes);
      const payout = num(v.total_payout);
      const clicks = Math.max(leads.length, completes);
      return { ...v, vendor_id: v.vendor_code, assigned_projects: assignments.length,
        total_clicks: clicks, total_completes: completes, total_payout: payout,
        total_terminates: leads.filter(l => isTerminateSt(l.status)).length,
        security_terminates: leads.filter(l => isSecuritySt(l.status)).length,
        conversion_rate: clicks ? 100 * completes / clicks : 0 };
    });
  }, [matchingVendors, scopedLeads, allotsQuery.data, isVendor, from, to]);

  const scopedClients = useMemo(() => (isVendor ? [] : d?.clients || []), [d?.clients, isVendor]);

  const totals = useMemo(() => {
    if (!d) return null;
    const sum = (field: string) => scopedProjects.reduce((s, p) => s + num(p[field]), 0);
    const paired = sum("matched_completes");
    const base = sum("matched_revenue");
    const margin = sum("matched_margin");
    const revenue = scopedProjects.reduce((s, p) => s + num(p.total_revenue), 0);
    const payout = scopedVendors.reduce((s, v) => s + num(v.total_payout), 0);
    return {
      revenue,
      payout,
      margin: paired ? margin : null,
      marginPct: base ? 100 * margin / base : null,
      review: sum("review_count"), paired,
      unpriced: scopedProjects.reduce((s, p) => s + num(p.unpriced_completes), 0),
      completes: scopedProjects.reduce((s, p) => s + num(p.total_completes), 0),
    };
  }, [d, scopedProjects, scopedVendors]);

  const t = search.toLowerCase();
  const projects = scopedProjects.filter((p) => !t || JSON.stringify([p.project_name, p.project_id, p.client_name]).toLowerCase().includes(t));
  const clients = scopedClients.filter((c) => !t || JSON.stringify([c.client_name, c.client_code]).toLowerCase().includes(t));
  const vendors = scopedVendors.filter((v) => !t || JSON.stringify([v.vendor_name, v.vendor_id]).toLowerCase().includes(t));

  const drillRows = useMemo(() => {
    if (!drill) return [];
    const qStr = drillSearch.toLowerCase().trim();
    if (!qStr) return drill.rows;
    return drill.rows.filter((l) =>
      JSON.stringify([l.uid, l.project_id, l.project_name, l.vendor_code, l.vendor_name, l.ip_address, l.country, l.status, l.reason])
        .toLowerCase()
        .includes(qStr),
    );
  }, [drill, drillSearch]);


  const matchMetric = (status: string | undefined, metric: DrillMetric) => {
    if (metric === "clicks") return true;
    if (metric === "completes") return isCompleteSt(status);
    if (metric === "terminates") return isTerminateSt(status);
    if (metric === "overquota") return isOverquotaSt(status);
    return isSecuritySt(status);
  };

  const openDrill = (scope: "project" | "client" | "vendor", item: any, metric: DrillMetric, reportedCount: number) => {
    let entityLeads: Lead[] = [];
    let entityTitle = "";

    if (scope === "project") {
      entityTitle = item.project_name || item.project_id;
      entityLeads = scopedLeads.filter((l) => String(l.project_id) === String(item.project_id));
    } else if (scope === "client") {
      entityTitle = item.client_name || item.client_code;
      const cProjects =
        Array.isArray(item.studies) && item.studies.length > 0
          ? item.studies
          : scopedProjects.filter(
              (p) =>
                (p.client_id != null && Number(p.client_id) === Number(item.id)) ||
                (p.client_name && item.client_name && p.client_name.toLowerCase().trim() === item.client_name.toLowerCase().trim()) ||
                (p.client_name && item.client_code && p.client_name.toLowerCase().trim() === item.client_code.toLowerCase().trim()),
            );
      const pidSet = new Set(cProjects.map((p: any) => String(p.project_id).toLowerCase()));
      entityLeads = scopedLeads.filter((l) => pidSet.has(String(l.project_id).toLowerCase()));
    } else {
      entityTitle = item.vendor_name || item.vendor_id;
      const vCodeLower = normKey(item.vendor_id || item.vendor_code || item.id);
      entityLeads = scopedLeads.filter(l => normKey(l.vendor_code) === vCodeLower);
    }

    const filtered = entityLeads.filter((l) => matchMetric(l.status, metric));
    const rangeLabel = from || to ? `${from || "Start"} to ${to || "Today"}` : "All dates";

    setDrillSearch("");
    setDrill({
      title: `${entityTitle} — ${METRIC_LABELS[metric]}`,
      subtitle: `${filtered.length} session${filtered.length === 1 ? "" : "s"} · ${rangeLabel}`,
      metric,
      reportedCount,
      rows: filtered,
    });
  };

  const MetricBtn = ({
    value,
    bold,
    tone,
    onClick,
  }: {
    value: number;
    bold?: boolean;
    tone?: string;
    onClick: () => void;
  }) => (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title="Click to view underlying respondent data"
      className={cn(
        "inline-flex cursor-pointer items-center justify-end rounded-md px-1.5 py-0.5 tabular-nums transition-colors hover:bg-fill-2 hover:text-accent hover:underline",
        bold ? "font-semibold" : "font-normal",
        tone || "text-ink",
      )}
    >
      {value}
    </button>
  );

  const pCols: Column<any>[] = [
    {
      key: "project_name",
      header: "Study",
      primary: true,
      render: (p) => (
        <div>
          <p className="max-w-[240px] truncate font-semibold">{p.project_name}</p>
          <p className="font-mono text-[12px] text-ink-3">
            {p.project_id} · {p.client_name}
          </p>
        </div>
      ),
    },
    { key: "cpi", header: isVendor ? "Your CPI" : "CPI", align: "right", render: (p) => num(p.cpi) > 0 ? money(p.cpi) : "—" },
    {
      key: "clicks",
      header: "Clicks",
      align: "right",
      sortValue: (p) => num(p.total_clicks),
      render: (p) => <MetricBtn value={num(p.total_clicks)} onClick={() => openDrill("project", p, "clicks", num(p.total_clicks))} />,
    },
    {
      key: "completes",
      header: "Completes",
      align: "right",
      sortValue: (p) => num(p.total_completes),
      render: (p) => <MetricBtn value={num(p.total_completes)} bold tone="text-green" onClick={() => openDrill("project", p, "completes", num(p.total_completes))} />,
    },
    {
      key: "t",
      header: "Term.",
      align: "right",
      sortValue: (p) => num(p.total_terminates),
      render: (p) => <MetricBtn value={num(p.total_terminates)} tone="text-red" onClick={() => openDrill("project", p, "terminates", num(p.total_terminates))} />,
    },
    {
      key: "oq",
      header: "Overquota",
      align: "right",
      sortValue: (p) => num(p.total_overquota),
      render: (p) => <MetricBtn value={num(p.total_overquota)} tone="text-purple" onClick={() => openDrill("project", p, "overquota", num(p.total_overquota))} />,
    },
    {
      key: "conv",
      header: "Conv.",
      align: "right",
      sortValue: (p) => num(p.conversion_rate),
      render: (p) => <Badge tone={num(p.conversion_rate) >= 30 ? "green" : "orange"}>{num(p.conversion_rate)}%</Badge>,
    },
    {
      key: "rev",
      header: isVendor ? "Payout" : "Revenue",
      align: "right",
      sortValue: (p) => num(p.total_revenue),
      render: (p) => <span className="font-semibold tabular-nums">{reportedRevenue(p)}</span>,
    },
    { key: "status", header: "Status", render: (p) => <StatusBadge status={p.status} /> },
    {
      key: "detail",
      header: "",
      align: "right",
      render: (p) => (
        <Button
          size="sm"
          variant="ghost"
          icon={<Eye size={13} />}
          onClick={(e) => {
            e.stopPropagation();
            setDetailStudy(p);
          }}
        >
          Details
        </Button>
      ),
    },
  ];

  const cCols: Column<any>[] = [
    {
      key: "client_name",
      header: "Client",
      primary: true,
      render: (c) => (
        <div>
          <p className="font-semibold text-ink">{c.client_name}</p>
          <p className="font-mono text-[12px] text-ink-3">
            {c.client_code}
            {num(c.marketplace_studies) > 0 ? ` · ${num(c.marketplace_studies)} live in Marketplace` : ""}
          </p>
        </div>
      ),
    },
    {
      key: "p",
      header: "Studies",
      align: "right",
      sortValue: (c) => num(c.total_projects),
      render: (c) => (
        <span className="font-medium tabular-nums">
          {num(c.total_projects)}
        </span>
      ),
    },
    {
      key: "clicks",
      header: "Clicks",
      align: "right",
      sortValue: (c) => num(c.total_clicks),
      render: (c) => <MetricBtn value={num(c.total_clicks)} onClick={() => openDrill("client", c, "clicks", num(c.total_clicks))} />,
    },
    {
      key: "comp",
      header: "Completes",
      align: "right",
      sortValue: (c) => num(c.total_completes),
      render: (c) => <MetricBtn value={num(c.total_completes)} bold tone="text-green" onClick={() => openDrill("client", c, "completes", num(c.total_completes))} />,
    },
    {
      key: "term",
      header: "Term.",
      align: "right",
      sortValue: (c) => num(c.total_terminates),
      render: (c) => <MetricBtn value={num(c.total_terminates)} tone="text-red" onClick={() => openDrill("client", c, "terminates", num(c.total_terminates))} />,
    },
    {
      key: "oq",
      header: "Overquota",
      align: "right",
      sortValue: (c) => num(c.total_overquota),
      render: (c) => <MetricBtn value={num(c.total_overquota)} tone="text-purple" onClick={() => openDrill("client", c, "overquota", num(c.total_overquota))} />,
    },
    {
      key: "rev",
      header: "Revenue",
      align: "right",
      sortValue: (c) => num(c.total_revenue),
      render: (c) => <span className="font-semibold tabular-nums">{reportedRevenue(c)}</span>,
    },
    {
      key: "upd",
      header: "Last Update",
      hideMobile: true,
      render: (c) => (
        <span className="text-[12px] text-ink-3 tabular-nums">
          {c.last_activity ? formatDate(c.last_activity) : "—"}
        </span>
      ),
    },
    {
      key: "act",
      header: "Breakdown",
      align: "right",
      render: (c) => (
        <Button
          size="sm"
          variant="secondary"
          icon={<ChevronRight size={13} />}
          onClick={(e) => {
            e.stopPropagation();
            setClientTab("studies");
            setClientDetailSearch("");
            setDetailClient(c);
          }}
        >
          Details
        </Button>
      ),
    },
  ];

  const vCols: Column<any>[] = [
    {
      key: "vendor_name",
      header: "Vendor",
      primary: true,
      render: (v) => (
        <div>
          <p className="font-semibold">{v.vendor_name}</p>
          <p className="font-mono text-[12px] text-ink-3">{v.vendor_id}</p>
        </div>
      ),
    },
    { key: "p", header: "Studies", align: "right", render: (v) => num(v.assigned_projects) },
    {
      key: "clicks",
      header: "Clicks",
      align: "right",
      sortValue: (v) => num(v.total_clicks),
      render: (v) => <MetricBtn value={num(v.total_clicks)} onClick={() => openDrill("vendor", v, "clicks", num(v.total_clicks))} />,
    },
    {
      key: "comp",
      header: "Completes",
      align: "right",
      sortValue: (v) => num(v.total_completes),
      render: (v) => <MetricBtn value={num(v.total_completes)} bold tone="text-green" onClick={() => openDrill("vendor", v, "completes", num(v.total_completes))} />,
    },
    {
      key: "term",
      header: "Term.",
      align: "right",
      sortValue: (v) => num(v.total_terminates),
      render: (v) => <MetricBtn value={num(v.total_terminates)} tone="text-red" onClick={() => openDrill("vendor", v, "terminates", num(v.total_terminates))} />,
    },
    {
      key: "sec",
      header: "Security",
      align: "right",
      sortValue: (v) => num(v.security_terminates),
      render: (v) => <MetricBtn value={num(v.security_terminates)} tone="text-orange" onClick={() => openDrill("vendor", v, "security", num(v.security_terminates))} />,
    },
    { key: "conv", header: "Conv.", align: "right", render: (v) => `${num(v.conversion_rate)}%` },
    {
      key: "pay",
      header: "Payout",
      align: "right",
      sortValue: (v) => num(v.total_payout),
      render: (v) => <span className="font-semibold tabular-nums">{money(v.total_payout)}</span>,
    },
  ];

  const drillCols: Column<Lead>[] = [
    { key: "t", header: "Time", render: (l) => <span className="text-[12px] text-ink-3 tabular-nums">{formatDate(l.created_at)}</span> },
    { key: "uid", header: "UID", primary: true, render: (l) => <span className="font-mono text-[12px] font-medium">{l.uid}</span> },
    {
      key: "proj",
      header: "Study",
      render: (l) => (
        <div className="max-w-[190px]">
          <p className="truncate font-medium">{l.project_name || l.project_id}</p>
          <p className="font-mono text-[11px] text-ink-3">{l.project_id}</p>
        </div>
      ),
    },
    { key: "v", header: "Vendor", render: (l) => <span className="font-mono text-[12px]">{l.vendor_name || l.vendor_code || "—"}</span> },
    { key: "dev", header: "Device", hideMobile: true, render: (l: any) => <span className="text-[12px] text-ink-2">{l.device || "Desktop"}</span> },
    { key: "c", header: "Country", hideMobile: true, render: (l) => l.country || "—" },
    { key: "ip", header: "IP", hideMobile: true, render: (l) => <span className="font-mono text-[12px] text-ink-3">{l.ip_address || "—"}</span> },
    { key: "s", header: "Status", render: (l) => <StatusBadge status={l.status} /> },
    { key: "r", header: "Reason", hideMobile: true, render: (l) => <span className="block max-w-[160px] truncate text-[12px] text-ink-3">{l.reason || "—"}</span> },
  ];

  // Computed inside-detail data for selected Client modal
  const clientInside = useMemo(() => {
    if (!detailClient) return null;
    const cStudies: any[] =
      Array.isArray(detailClient.studies) && detailClient.studies.length > 0
        ? detailClient.studies
        : scopedProjects.filter(
            (p) =>
              (p.client_id != null && Number(p.client_id) === Number(detailClient.id)) ||
              (p.client_name &&
                detailClient.client_name &&
                p.client_name.toLowerCase().trim() === detailClient.client_name.toLowerCase().trim()) ||
              (p.client_name &&
                detailClient.client_code &&
                p.client_name.toLowerCase().trim() === detailClient.client_code.toLowerCase().trim()),
          );
    const pidSet = new Set(cStudies.map((s) => String(s.project_id).toLowerCase()));
    const cLeads = scopedLeads.filter((l) => pidSet.has(String(l.project_id).toLowerCase()));

    // Aggregate vendors, devices, countries used across this client
    const vendorMap = new Map<string, any>();
    const deviceMap = new Map<string, number>();
    const countryMap = new Map<string, number>();

    cStudies.forEach((s) => {
      (s.vendors_used || []).forEach((v: any) => {
        const k = String(v.vendor_code || v.vendor_name || "Direct").toLowerCase();
        const cur = vendorMap.get(k) || {
          vendor_code: v.vendor_code,
          vendor_name: v.vendor_name || v.vendor_code,
          studies: 0,
          clicks: 0,
          completes: 0,
          terminates: 0,
          security: 0,
          allotted: false,
          last_activity: null as string | null,
        };
        cur.studies += 1;
        cur.clicks += num(v.clicks);
        cur.completes += num(v.completes);
        cur.terminates += num(v.terminates);
        cur.security += num(v.security);
        if (v.allotted) cur.allotted = true;
        if (v.last_activity && (!cur.last_activity || Date.parse(v.last_activity) > Date.parse(cur.last_activity))) {
          cur.last_activity = v.last_activity;
        }
        vendorMap.set(k, cur);
      });
    });

    cLeads.forEach((l: any) => {
      const dev = String(l.device || "Desktop").trim() || "Desktop";
      deviceMap.set(dev, (deviceMap.get(dev) || 0) + 1);
      const cnt = String(l.country || "—").trim() || "—";
      countryMap.set(cnt, (countryMap.get(cnt) || 0) + 1);
    });

    const term = clientDetailSearch.toLowerCase().trim();
    const filteredStudies = term
      ? cStudies.filter((s) =>
          JSON.stringify([s.project_id, s.project_name, s.vendors_used]).toLowerCase().includes(term),
        )
      : cStudies;
    const filteredLeads = term
      ? cLeads.filter((l) =>
          JSON.stringify([l.uid, l.project_id, l.project_name, l.vendor_code, l.vendor_name, l.ip_address, l.country, l.status, l.reason])
            .toLowerCase()
            .includes(term),
        )
      : cLeads;

    return {
      studies: filteredStudies,
      allStudiesCount: cStudies.length,
      leads: filteredLeads,
      allLeadsCount: cLeads.length,
      vendors: Array.from(vendorMap.values()).sort((a, b) => b.clicks - a.clicks),
      devices: Array.from(deviceMap.entries()).sort((a, b) => b[1] - a[1]),
      countries: Array.from(countryMap.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [detailClient, scopedProjects, scopedLeads, clientDetailSearch]);

  const studyDetailLeads = useMemo(() => {
    if (!detailStudy) return [];
    const pidLow = String(detailStudy.project_id || "").toLowerCase();
    return scopedLeads.filter((l) => String(l.project_id || "").toLowerCase() === pidLow);
  }, [detailStudy, scopedLeads]);

  function reportedRevenue(row: any) { return row.unpriced_completes && !num(row.total_revenue) ? "—" : money(row.total_revenue); }
  const exportCurrent = () => {
    if (tab === "projects")
      exportCSV(
        "report-projects",
        ["Study ID", "Study", ...(isVendor ? [] : ["Client"]), isVendor ? "Your CPI" : "CPI", "Clicks", "Completes", "Terminates", "Overquota", "Conv %", isVendor ? "Payout" : "Revenue", "Status"],
        projects.map((p) => [p.project_id, p.project_name, ...(isVendor ? [] : [p.client_name]), num(p.cpi) || "", p.total_clicks, p.total_completes, p.total_terminates, p.total_overquota, p.conversion_rate, p.unpriced_completes && !p.total_revenue ? "" : p.total_revenue, p.status]),
      );
    else if (tab === "clients")
      exportCSV(
        "report-clients",
        ["Client", "Code", "Studies", "Clicks", "Completes", "Terminates", "Overquota", "Revenue"],
        clients.map((c) => [c.client_name, c.client_code, c.total_projects, c.total_clicks, c.total_completes, c.total_terminates, c.total_overquota, c.unpriced_completes && !c.total_revenue ? "" : c.total_revenue]),
      );
    else
      exportCSV(
        "report-vendors",
        ["Vendor", "Code", "Studies", "Clicks", "Completes", "Terminates", "Security", "Conv %", "Payout"],
        vendors.map((v) => [v.vendor_name, v.vendor_id, v.assigned_projects, v.total_clicks, v.total_completes, v.total_terminates, v.security_terminates, v.conversion_rate, v.total_payout]),
      );
  };

  if (q.error && !d) return <ErrorState message={q.error} onRetry={q.reset} />;
  if (isVendor && allotsQuery.error && !allotsQuery.data) {
    return <ErrorState message={allotsQuery.error} onRetry={allotsQuery.reset} />;
  }

  const tiles =
    totals &&
    (isVendor
      ? [
          { l: "Your payout", v: totals.payout, p: "$", d: 2, tone: "text-green" },
          { l: "Total clicks", v: scopedVendors.reduce((s, v) => s + num(v.total_clicks), 0), d: 0 },
          { l: "Total completes", v: scopedVendors.reduce((s, v) => s + num(v.total_completes), 0), d: 0, tone: "text-ink" },
          { l: "Security blocks", v: scopedVendors.reduce((s, v) => s + num(v.security_terminates), 0), d: 0, tone: "text-orange" },
        ]
      : [
          { l: "Gross revenue", v: totals.unpriced && !totals.revenue ? null : totals.revenue, p: "$", d: 2 },
          { l: "Vendor payable", v: totals.payout, p: "$", d: 2 },
          { l: "Net margin", v: totals.margin, p: "$", d: 2, tone: (totals.margin ?? 0) < 0 ? "text-red" : "text-green" },
          { l: "Margin rate", v: totals.marginPct, s: "%", d: 1 },
        ]);

  const topClients = [...scopedClients]
    .sort((a, b) => num(b.total_clicks) - num(a.total_clicks))
    .slice(0, 5);
  const topProjects = [...scopedProjects].sort((a, b) => num(b.total_clicks) - num(a.total_clicks)).slice(0, 6);

  const tabOptions: { value: Tab; label: string; count?: number }[] = isVendor
    ? [
        { value: "vendors", label: "Vendor Summary", count: scopedVendors.length },
        { value: "projects", label: "Studies", count: scopedProjects.length },
      ]
    : [
        { value: "projects", label: "Studies", count: scopedProjects.length },
        { value: "clients", label: "Clients", count: scopedClients.length },
        { value: "vendors", label: "Vendors", count: scopedVendors.length },
      ];

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle={
          isVendor
            ? "Your traffic performance and conversion breakdown. Click any metric count to inspect sessions."
            : "Consolidated performance across clients, vendors and studies. Click any count to inspect session details."
        }
        actions={
          <Button variant="secondary" icon={<Download size={15} />} onClick={exportCurrent}>
            Export CSV
          </Button>
        }
      />

      {!isVendor && totals && (
        <details className="mb-4 rounded-xl border border-line bg-surface p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            {totals.paired} priced · {totals.review} for review · {scopedLeads.filter(l => l.excluded).length} excluded
          </summary>
          <p className="mt-2 text-ink-3">Margin uses client CPI minus the assigned vendor CPI on each matched complete. Revenue and payout include known rates only.</p>
          <p className="mt-1">Excluded from totals · {["Test", "Duplicate", "Unverified"].map(reason =>
            reason + " " + scopedLeads.filter(l => l.excluded === reason).length).join(" · ")}</p>
          <div className="mt-2 max-h-48 overflow-auto">
            {scopedProjects.filter(p => p.total_completes).map(p => (
              <p key={p.project_id} className="py-1 tabular-nums">
                #{p.project_id} · {p.total_completes} complete{p.total_completes === 1 ? "" : "s"} · {p.unpriced_completes} missing client CPI · {p.missing_vendor_rate} missing vendor or rate
                {p.matched_completes > 0 && " · Revenue " + money(p.matched_revenue) + " − payout " + money(p.matched_revenue - p.matched_margin) + " = margin " + money(p.matched_margin)}
              </p>
            ))}
          </div>
        </details>
      )}
      {(q.error || allotsQuery.error) && <p role="status" className="mb-3 text-sm text-orange">Showing the last successful report. {q.error || allotsQuery.error}</p>}
      <div className="stagger mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {(tiles || Array.from({ length: 4 }).map(() => null)).map((k, i) => (
          <Card key={i} hover className="p-4 sm:p-5">
            {k ? (
              <>
                <p className="text-[13px] font-medium text-ink-3">{k.l}</p>
                <p className={`mt-0.5 text-[24px] font-bold tracking-tight tabular-nums sm:text-[28px] ${(k as any).tone || ""}`}>
                  {k.v == null ? "—" : <CountUp value={k.v} prefix={(k as any).p} suffix={(k as any).s} decimals={k.d} />}
                </p>
              </>
            ) : (
              <div className="h-[56px]" />
            )}
          </Card>
        ))}
      </div>

      {d && (
        <div className={cn("mb-5 grid gap-4", !isVendor && "lg:grid-cols-2")}>
          <Card className="anim-fade-up p-5 sm:p-6">
            <p className="mb-4 text-[15px] font-semibold">Clicks by study</p>
            {topProjects.length ? (
              <BarList items={topProjects.map(p => ({ label: String(p.project_id), value: num(p.total_clicks) }))} />
            ) : (
              <p className="py-8 text-center text-[14px] text-ink-3">No data</p>
            )}
          </Card>
          {!isVendor && (
            <Card className="anim-fade-up p-5 sm:p-6" style={{ animationDelay: "80ms" }}>
              <p className="mb-4 text-[15px] font-semibold">Top clients by traffic</p>
              {topClients.length ? (
                <BarList
                  color="var(--purple)"
                  items={topClients.map((c) => ({
                    label: c.client_name,
                    value: num(c.total_clicks),
                    sub: `${num(c.total_completes)} completes · ${reportedRevenue(c)}`,
                  }))}
                />
              ) : (
                <p className="py-8 text-center text-[14px] text-ink-3">No traffic in this range</p>
              )}
            </Card>
          )}
        </div>
      )}

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Segmented value={tab} onChange={setTab} options={tabOptions} />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="!h-10 !text-[14px]" aria-label="From date" />
            <span className="text-ink-3">–</span>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="!h-10 !text-[14px]" aria-label="To date" />
          </div>
          <SearchInput value={search} onChange={setSearch} placeholder="Filter" className="sm:w-48" />
        </div>
      </div>

      {tab === "projects" && (
        <DataTable
          columns={pCols}
          rows={projects}
          rowKey={(p) => p.project_id}
          loading={q.loading}
          onRowClick={(p) => setDetailStudy(p)}
          empty={<EmptyState title="No studies" />}
        />
      )}
      {tab === "clients" && !isVendor && (
        <DataTable
          columns={cCols}
          rows={clients}
          rowKey={(c) => c.client_code || c.id}
          loading={q.loading}
          onRowClick={(c) => {
            setClientTab("studies");
            setClientDetailSearch("");
            setDetailClient(c);
          }}
          empty={<EmptyState title="No clients" />}
        />
      )}
      {tab === "vendors" && <DataTable columns={vCols} rows={vendors} rowKey={(v) => v.vendor_id} loading={q.loading} empty={<EmptyState title="No vendor activity" />} />}

      {/* Client Inside Detail Modal (Studies, Vendors/Devices Used, Live Sessions) */}
      <Modal
        open={!!detailClient}
        onClose={() => setDetailClient(null)}
        size="xl"
        title={detailClient ? `${detailClient.client_name} (${detailClient.client_code})` : ""}
        subtitle={
          detailClient
            ? `${num(detailClient.total_projects)} tracked studies · ${num(detailClient.marketplace_studies)} live in Marketplace · Last update: ${detailClient.last_activity ? formatDate(detailClient.last_activity) : "—"}`
            : ""
        }
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <span className="text-[12px] text-ink-3">
              Click any metric count or study to inspect respondent sessions
            </span>
            <div className="flex items-center gap-2">
              {clientInside && clientInside.leads.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Download size={14} />}
                  onClick={() =>
                    exportCSV(
                      `client-${detailClient?.client_code || "detail"}-sessions`,
                      ["Time", "UID", "Study ID", "Study Name", "Vendor", "Device", "Country", "IP", "Status", "Reason"],
                      clientInside.leads.map((l: any) => [
                        l.created_at,
                        l.uid,
                        l.project_id,
                        l.project_name,
                        l.vendor_name || l.vendor_code,
                        l.device || "Desktop",
                        l.country,
                        l.ip_address,
                        l.status,
                        l.reason,
                      ]),
                    )
                  }
                >
                  Export Sessions
                </Button>
              )}
              <Button size="sm" onClick={() => setDetailClient(null)}>
                Close
              </Button>
            </div>
          </div>
        }
      >
        {detailClient && clientInside && (
          <div className="space-y-4">
            {/* Client Summary Strip */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-6">
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Studies</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-ink">{num(detailClient.total_projects)}</p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Clicks</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-ink">{num(detailClient.total_clicks)}</p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Completes</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-green">{num(detailClient.total_completes)}</p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Term. / OQ</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-red">
                  {num(detailClient.total_terminates)} / {num(detailClient.total_overquota)}
                </p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Security</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-orange">{num(detailClient.total_security)}</p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Revenue</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-ink">{reportedRevenue(detailClient)}</p>
              </div>
            </div>

            {/* Inner Tabs & Search */}
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <Segmented
                value={clientTab}
                onChange={setClientTab}
                options={[
                  { value: "studies", label: "Studies Breakdown", count: clientInside.allStudiesCount },
                  { value: "usage", label: "Vendors & Devices Used", count: clientInside.vendors.length },
                  { value: "sessions", label: "Session Logs", count: clientInside.allLeadsCount },
                ]}
              />
              {clientTab !== "usage" && (
                <SearchInput
                  value={clientDetailSearch}
                  onChange={setClientDetailSearch}
                  placeholder={clientTab === "studies" ? "Search study or vendor..." : "Search UID, vendor, IP..."}
                  className="sm:w-60"
                />
              )}
            </div>

            {/* Tab 1: Studies Breakdown */}
            {clientTab === "studies" && (
              <DataTable
                columns={[
                  {
                    key: "study",
                    header: "Study",
                    primary: true,
                    render: (s: any) => (
                      <div className="min-w-0">
                        <p className="max-w-[220px] truncate font-semibold text-ink">{s.project_name}</p>
                        <p className="font-mono text-[11px] text-ink-3">
                          #{s.project_id} · CPI {num(s.cpi) > 0 ? money(s.cpi) : "—"}
                        </p>
                      </div>
                    ),
                  },
                  {
                    key: "clicks",
                    header: "Clicks",
                    align: "right",
                    sortValue: (s: any) => num(s.total_clicks),
                    render: (s: any) => (
                      <MetricBtn value={num(s.total_clicks)} onClick={() => openDrill("project", s, "clicks", num(s.total_clicks))} />
                    ),
                  },
                  {
                    key: "comp",
                    header: "Comp.",
                    align: "right",
                    sortValue: (s: any) => num(s.total_completes),
                    render: (s: any) => (
                      <MetricBtn value={num(s.total_completes)} bold tone="text-green" onClick={() => openDrill("project", s, "completes", num(s.total_completes))} />
                    ),
                  },
                  {
                    key: "term",
                    header: "Term.",
                    align: "right",
                    sortValue: (s: any) => num(s.total_terminates),
                    render: (s: any) => (
                      <MetricBtn value={num(s.total_terminates)} tone="text-red" onClick={() => openDrill("project", s, "terminates", num(s.total_terminates))} />
                    ),
                  },
                  {
                    key: "vendors",
                    header: "Vendors Used",
                    render: (s: any) =>
                      (s.vendors_used || []).length > 0 ? (
                        <div className="flex flex-wrap gap-1 max-w-[220px]">
                          {(s.vendors_used || []).slice(0, 3).map((v: any) => (
                            <Badge key={v.vendor_code} tone={v.clicks > 0 ? "blue" : "gray"}>
                              {v.vendor_name} ({v.clicks})
                            </Badge>
                          ))}
                          {(s.vendors_used || []).length > 3 && (
                            <Badge tone="gray">+{(s.vendors_used || []).length - 3}</Badge>
                          )}
                        </div>
                      ) : (
                        <span className="text-[12px] text-ink-3">—</span>
                      ),
                  },
                  {
                    key: "upd",
                    header: "Last Update",
                    hideMobile: true,
                    render: (s: any) => (
                      <span className="text-[12px] text-ink-3 tabular-nums">
                        {s.last_activity ? formatDate(s.last_activity) : "—"}
                      </span>
                    ),
                  },
                  { key: "status", header: "Status", render: (s: any) => <StatusBadge status={s.status} /> },
                ]}
                rows={clientInside.studies}
                rowKey={(s: any) => s.project_id}
                pageSize={10}
                onRowClick={(s: any) => setDetailStudy(s)}
                empty={
                  <EmptyState
                    title="No study traffic or allotments yet"
                    message={
                      num(detailClient.marketplace_studies) > 0
                        ? `${detailClient.client_name} has ${num(detailClient.marketplace_studies)} live studies in Surveys Marketplace, with 0 clicks/allotments recorded yet.`
                        : "No studies or respondent clicks have been routed for this client yet."
                    }
                  />
                }
              />
            )}

            {/* Tab 2: Vendors, Devices & Countries Used */}
            {clientTab === "usage" && (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-2xl border border-line bg-fill/30 p-4">
                    <div className="mb-2.5 flex items-center gap-2 text-[13px] font-semibold text-ink">
                      <Laptop size={15} className="text-accent" />
                      <span>Devices Used</span>
                    </div>
                    {clientInside.devices.length === 0 ? (
                      <p className="text-[12.5px] text-ink-3">No device traffic recorded yet.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {clientInside.devices.map(([dev, cnt]) => (
                          <div key={dev} className="flex items-center justify-between text-[13px]">
                            <span className="text-ink-2">{dev}</span>
                            <Badge tone="gray">{cnt} sessions</Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="rounded-2xl border border-line bg-fill/30 p-4">
                    <div className="mb-2.5 flex items-center gap-2 text-[13px] font-semibold text-ink">
                      <Globe size={15} className="text-accent" />
                      <span>Countries Used</span>
                    </div>
                    {clientInside.countries.length === 0 ? (
                      <p className="text-[12.5px] text-ink-3">No country traffic recorded yet.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {clientInside.countries.slice(0, 6).map(([cntry, cnt]) => (
                          <div key={cntry} className="flex items-center justify-between text-[13px]">
                            <span className="text-ink-2">{cntry}</span>
                            <Badge tone="gray">{cnt} sessions</Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-ink">
                    <Users size={15} className="text-accent" />
                    <span>Supply Partners / Vendors Used</span>
                  </div>
                  <DataTable
                    columns={[
                      {
                        key: "v",
                        header: "Vendor",
                        primary: true,
                        render: (v: any) => (
                          <div>
                            <p className="font-semibold text-ink">{v.vendor_name}</p>
                            <p className="font-mono text-[11px] text-ink-3">{v.vendor_code}</p>
                          </div>
                        ),
                      },
                      { key: "st", header: "Studies", align: "right", render: (v: any) => v.studies },
                      { key: "cl", header: "Clicks", align: "right", render: (v: any) => v.clicks },
                      { key: "cp", header: "Completes", align: "right", render: (v: any) => <span className="font-semibold text-green">{v.completes}</span> },
                      { key: "tm", header: "Term.", align: "right", render: (v: any) => <span className="text-red">{v.terminates}</span> },
                      { key: "sc", header: "Security", align: "right", render: (v: any) => <span className="text-orange">{v.security}</span> },
                      {
                        key: "upd",
                        header: "Last Update",
                        hideMobile: true,
                        render: (v: any) => (
                          <span className="text-[12px] text-ink-3 tabular-nums">
                            {v.last_activity ? formatDate(v.last_activity) : "—"}
                          </span>
                        ),
                      },
                    ]}
                    rows={clientInside.vendors}
                    rowKey={(v: any) => v.vendor_code}
                    pageSize={10}
                    empty={<EmptyState title="No vendors used yet" message="Assign a Marketplace or My Studies campaign to a vendor to track vendor usage here." />}
                  />
                </div>
              </div>
            )}

            {/* Tab 3: Session Logs */}
            {clientTab === "sessions" && (
              <DataTable
                columns={drillCols}
                rows={clientInside.leads}
                rowKey={(l: any) => `${l.id}-${l.project_id}-${l.created_at}`}
                pageSize={10}
                empty={<EmptyState title="No respondent sessions" message="No clicks or redirects have been logged for this client in the selected date range." />}
              />
            )}
          </div>
        )}
      </Modal>

      {/* Study Inside Detail Modal (Vendors & Sessions Used on a Study) */}
      <Modal
        open={!!detailStudy}
        onClose={() => setDetailStudy(null)}
        size="xl"
        title={detailStudy ? `${detailStudy.project_name} (#${detailStudy.project_id})` : ""}
        subtitle={
          detailStudy
            ? `Client: ${detailStudy.client_name || "Direct"} · CPI ${num(detailStudy.cpi) > 0 ? money(detailStudy.cpi) : "—"} · Last Update: ${detailStudy.last_activity ? formatDate(detailStudy.last_activity) : "—"}`
            : ""
        }
        footer={
          <Button size="sm" onClick={() => setDetailStudy(null)}>
            Close
          </Button>
        }
      >
        {detailStudy && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Clicks</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums">{num(detailStudy.total_clicks)}</p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Completes</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-green">{num(detailStudy.total_completes)}</p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Terminates</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-red">{num(detailStudy.total_terminates)}</p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Security</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums text-orange">{num(detailStudy.total_security)}</p>
              </div>
              <div className="rounded-xl border border-line bg-fill/40 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-3">Revenue</p>
                <p className="mt-0.5 text-[18px] font-bold tabular-nums">{reportedRevenue(detailStudy)}</p>
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-ink">
                <Layers size={15} className="text-accent" />
                <span>Vendors & Allotments Used ({(detailStudy.vendors_used || []).length})</span>
              </div>
              <DataTable
                columns={[
                  {
                    key: "v",
                    header: "Vendor",
                    primary: true,
                    render: (v: any) => (
                      <div>
                        <p className="font-semibold text-ink">{v.vendor_name}</p>
                        <p className="font-mono text-[11px] text-ink-3">{v.vendor_code}</p>
                      </div>
                    ),
                  },
                  { key: "al", header: "Allotted", render: (v: any) => <Badge tone={v.allotted ? "green" : "gray"}>{v.allotted ? `Yes (Quota ${v.quota_limit})` : "Direct Traffic"}</Badge> },
                  { key: "cl", header: "Clicks", align: "right", render: (v: any) => v.clicks },
                  { key: "cp", header: "Completes", align: "right", render: (v: any) => <span className="font-semibold text-green">{v.completes}</span> },
                  { key: "tm", header: "Term.", align: "right", render: (v: any) => <span className="text-red">{v.terminates}</span> },
                  { key: "upd", header: "Last Update", hideMobile: true, render: (v: any) => <span className="text-[12px] text-ink-3 tabular-nums">{v.last_activity ? formatDate(v.last_activity) : "—"}</span> },
                ]}
                rows={detailStudy.vendors_used || []}
                rowKey={(v: any) => v.vendor_code}
                pageSize={5}
                empty={<EmptyState title="No vendor breakdown yet" />}
              />
            </div>

            <div>
              <p className="mb-2 text-[13px] font-semibold text-ink">Respondent Click Logs ({studyDetailLeads.length})</p>
              <DataTable
                columns={drillCols}
                rows={studyDetailLeads}
                rowKey={(l: any) => `${l.id}-${l.created_at}`}
                pageSize={8}
                empty={<EmptyState title="No click logs for this study" />}
              />
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!drill}
        onClose={() => setDrill(null)}
        size="xl"
        title={drill?.title}
        subtitle={drill?.subtitle}
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <span className="text-[12px] text-ink-3">
              Showing {drillRows.length} of {drill?.rows.length || 0} matching respondent records
            </span>
            <div className="flex items-center gap-2">
              {drill && drillRows.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Download size={14} />}
                  onClick={() =>
                    exportCSV(
                      `report-drilldown-${drill.metric}`,
                      ["Time", "UID", "Study ID", "Study Name", "Vendor", "Country", "IP", "Status", "Reason"],
                      drillRows.map((l) => [l.created_at, l.uid, l.project_id, l.project_name, l.vendor_name || l.vendor_code, l.country, l.ip_address, l.status, l.reason]),
                    )
                  }
                >
                  Export CSV
                </Button>
              )}
              <Button size="sm" onClick={() => setDrill(null)}>
                Close
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Badge tone="blue">{drill ? METRIC_LABELS[drill.metric] : ""}</Badge>
              <span className="text-[13px] text-ink-3 tabular-nums">
                {drill?.rows.length ?? 0} logged session{(drill?.rows.length ?? 0) === 1 ? "" : "s"}
              </span>
            </div>
            <SearchInput value={drillSearch} onChange={setDrillSearch} placeholder="Search UID, study, vendor, IP..." className="sm:w-64" />
          </div>

          <DataTable
            columns={drillCols}
            rows={drillRows}
            rowKey={(l) => l.id}
            pageSize={10}
            empty={
              <EmptyState
                title="No respondent sessions found"
                message={
                  drill && drill.reportedCount > 0 && drill.rows.length === 0
                    ? `This summary count (${drill.reportedCount}) came from a legacy counter without individual respondent click logs in the leads stream.`
                    : "No respondent click logs match this metric and date range."
                }
              />
            }
          />
        </div>
      </Modal>
    </div>
  );
}
