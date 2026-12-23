import { TnbInventory } from "../components/TnbInventory";
import { useMemo } from "react";
import { ArrowUpRight, CircleDollarSign, Copy, ExternalLink, MousePointerClick, Radio, RefreshCw, Target, TrendingUp } from "lucide-react";
import { api, deliveredCount, isVendorAccount, type Lead } from "../lib/api";
import { useQuery } from "../lib/useQuery";
import { useRealtime } from "../lib/useRealtime";
import { compact, money, num, timeAgo } from "../lib/utils";
import { BarList, Donut, Legend } from "../components/charts";
import { Button, Card, CountUp, ErrorState, PageHeader, SectionTitle, Skeleton, StatusBadge, Badge } from "../components/ui";
import { PERMS, usePermissions } from "../lib/permissions";
import { useFeedback } from "../components/feedback";
import { cn } from "../utils/cn";

interface Analytics {
  pendingLeads: number;
  totalClick: number;
  completeLeads: number;
  activeProjects: number;
  chartData: Record<string, number>;
  deviceStats: Record<string, number>;
}
interface Unified {
  leads?: Lead[];
  clients: any[];
  vendors: any[];
  projects: any[];
}

export function Dashboard({ userName }: { userName: string }) {
  const { can, user } = usePermissions();
  const { toast } = useFeedback();
  const isVendor = isVendorAccount(user);

  const vendorsQuery = useQuery(async () => (await api.get<{ data: any[] }>("/vendors")).data || [], []);
  const allotmentsQuery = useQuery(async () => (await api.get<{ data: any[] }>("/vendor/allotments")).data || [], [], { retryMs: 10000 });

  // Real-time synchronization when allotments, studies, leads, or vendors update
  useRealtime(["smr_vendor_allotments", "smr_projects", "smr_leads", "smr_vendors"], () => {
    allotmentsQuery.reload();
    vendorsQuery.reload();
    q.reload();
  });

  const uName = (user?.username || "").toLowerCase().trim();
  const rName = (user?.name || "").toLowerCase().trim();
  const uEmail = (user?.email || "").toLowerCase().trim();
  const uVendorCode = String(user?.vendor_code || user?.vendor_id || user?.supplier_id || "").toLowerCase().trim();

  // Matched vendor entity from vendors directory
  const matchedVendor = useMemo(() => {
    if (!isVendor) return null;
    const list = vendorsQuery.data || [];
    return list.find((v: any) => {
      const vc = String(v.vendor_code || "").toLowerCase().trim();
      const vn = (v.vendor_name || "").toLowerCase().trim();
      const ve = (v.email || "").toLowerCase().trim();
      const vid = String(v.id || "").toLowerCase().trim();
      return (
        (uVendorCode && (vc === uVendorCode || vid === uVendorCode || vn === uVendorCode)) ||
        (vc && (vc === uName || vc === rName)) ||
        (vn && (vn === uName || vn === rName)) ||
        (ve && uEmail && ve === uEmail)
      );
    });
  }, [isVendor, vendorsQuery.data, uVendorCode, uName, rName, uEmail]);

  // Comprehensive set of all valid identifiers for this vendor
  const vendorIdentifiers = useMemo(() => {
    const set = new Set<string>();
    if (uVendorCode) set.add(uVendorCode);
    if (user?.vendor_code) set.add(String(user.vendor_code).toLowerCase().trim());
    if (user?.vendor_id) set.add(String(user.vendor_id).toLowerCase().trim());
    if (user?.supplier_id) set.add(String(user.supplier_id).toLowerCase().trim());
    if (matchedVendor) {
      if (matchedVendor.vendor_code) set.add(String(matchedVendor.vendor_code).toLowerCase().trim());
      if (matchedVendor.vendor_name) set.add(matchedVendor.vendor_name.toLowerCase().trim());
      if (matchedVendor.id) set.add(String(matchedVendor.id).toLowerCase().trim());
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
      const [a, u] = await Promise.all([
        isVendor ? null : api.get<Analytics>("/dashboard/analytics"),
        api.get<{ data: Unified }>("/reports/unified"),
      ]);
      const leads = u.data?.leads ?? (await api.get<{ data: Lead[] }>("/leads", { limit: 250 })).data;
      return { a, u: u.data, leads: leads || [] };
    },
    [isVendor],
    { retryMs: 10000 },
  );

  const d = q.data;

  // Filter leads for this vendor if role is vendor
  const vendorLeads = useMemo(() => {
    const raw = d?.leads || [];
    if (!isVendor) return raw;
    return raw.filter((l: any) => {
      const lvc = String(l.vendor_code || "").toLowerCase().trim();
      const lvn = (l.vendor_name || "").toLowerCase().trim();
      const lvid = String(l.vendor_id || "").toLowerCase().trim();
      return vendorIdentifiers.has(lvc) || vendorIdentifiers.has(lvn) || vendorIdentifiers.has(lvid);
    });
  }, [d?.leads, isVendor, vendorIdentifiers]);

  // Vendor's assigned allotments
  const myAllots = useMemo(() => {
    if (!isVendor) return [];
    return (allotmentsQuery.data || []).filter((a: any) => {
      const vid = String(a.vendor_id || "").toLowerCase().trim();
      const vname = (a.vendor_name || "").toLowerCase().trim();
      return vendorIdentifiers.has(vid) || vendorIdentifiers.has(vname);
    });
  }, [isVendor, allotmentsQuery.data, vendorIdentifiers]);

  const stats = useMemo(() => {
    if (!d) return null;
    if (isVendor) {
      const leadCompletes = vendorLeads.filter((l) =>
        ["complete", "completed", "10"].includes(String(l.status).toLowerCase()),
      ).length;
      const allotCompletes = myAllots.reduce((acc, a) => acc + deliveredCount(a, vendorLeads), 0);
      const completes = Math.max(leadCompletes, allotCompletes);
      const clicks = Math.max(vendorLeads.length, completes);
      const payout = myAllots.reduce((acc, a) => acc + num(a.complete_count) * num(a.vendor_cpi), 0);
      const rate = clicks > 0 ? Number(((completes / clicks) * 100).toFixed(1)) : 0;

      return {
        revenue: 0,
        payout,
        margin: 0,
        clicks,
        completes,
        rate,
      };
    }

    const projectsList = d.u?.projects || [];
    const vendorsList = d.u?.vendors || [];
    const revenue = projectsList.reduce((s, p) => s + num(p.total_revenue), 0);
    const payout = vendorsList.reduce((s, v) => s + num(v.total_payout), 0);
    const clicks = num(d.a?.totalClick);
    const completes = num(d.a?.completeLeads);
    const margin = revenue - payout;
    return {
      revenue,
      payout,
      margin,
      clicks,
      completes,
      rate: clicks > 0 ? Number(((completes / clicks) * 100).toFixed(1)) : 0,
    };
  }, [d, isVendor, vendorLeads, myAllots]);

  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  const kpis = stats && (isVendor ? [
    { label: "My Inbound Clicks", value: stats.clicks, icon: MousePointerClick, tone: "text-purple bg-purple-soft", sub: "Panel traffic" },
    { label: "Delivered Completes", value: stats.completes, icon: Target, tone: "text-green bg-green-soft", sub: "Qualified completes" },
    { label: "Total Earnings", value: stats.payout, prefix: "$", decimals: 2, icon: CircleDollarSign, tone: "text-accent bg-accent-soft", sub: "Approved payout" },
    { label: "Conversion (IR)", value: stats.rate, suffix: "%", decimals: 1, icon: TrendingUp, tone: "text-orange bg-orange-soft", sub: "Incidence rate" },
  ] : [
    { label: "Gross revenue", value: stats.revenue, prefix: "$", decimals: 2, icon: CircleDollarSign, tone: "text-green bg-green-soft", sub: "From delivered completes" },
    { label: "Net margin", value: stats.margin, prefix: "$", decimals: 2, icon: TrendingUp, tone: "text-accent bg-accent-soft", sub: `Vendor payout ${money(stats.payout)}` },
    { label: "Routed clicks", value: stats.clicks, icon: MousePointerClick, tone: "text-purple bg-purple-soft", sub: `${num(d?.a?.pendingLeads)} pending` },
    { label: "Conversion", value: stats.rate, suffix: "%", decimals: 1, icon: Target, tone: "text-orange bg-orange-soft", sub: `${stats.completes} ${stats.completes === 1 ? "complete" : "completes"}` },
  ]);

  const devices = useMemo(() => {
    if (isVendor) {
      if (vendorLeads.length === 0) {
        return [["Desktops", 0]];
      }
      const devMap: Record<string, number> = {};
      vendorLeads.forEach((l: any) => {
        const rawDev = String(l.device || (String(l.user_agent || "").toLowerCase().includes("mobi") ? "Mobiles" : "Desktops")).toLowerCase();
        const norm = rawDev.includes("mobi") || rawDev.includes("phone")
          ? "Mobiles"
          : (rawDev.includes("tab") ? "Tablets" : "Desktops");
        devMap[norm] = (devMap[norm] || 0) + 1;
      });
      return Object.entries(devMap);
    }
    const raw = d?.a?.deviceStats;
    if (raw && Object.keys(raw).length > 0) {
      const filtered = Object.entries(raw).filter(([, v]) => num(v) > 0);
      if (filtered.length > 0) return filtered;
    }
    return [["Desktops", 0]];
  }, [d, isVendor, vendorLeads]);
  const devColors = ["var(--accent)", "var(--green)", "var(--orange)"];

  const chartItems = useMemo(() => {
    if (isVendor) {
      if (myAllots.length === 0) return [];
      return myAllots.map((a: any) => {
        const label = `#${a.project_id} · VMH Research Study`;
        const studyClicks = vendorLeads.filter(
          (l: any) => String(l.project_id) === String(a.project_id) || String(l.pid) === String(a.project_id)
        ).length;
        const val = studyClicks || num(a.complete_count) || 0;
        return { label, value: val };
      });
    }
    const raw = d?.a?.chartData;
    if (raw && Object.keys(raw).length > 0) {
      return Object.entries(raw)
        .map(([label, value]) => ({ label, value: num(value) }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 6);
    }
    return [];
  }, [d, isVendor, myAllots, vendorLeads]);

  const leadStatus = useMemo(() => {
    const m: Record<string, number> = {};
    const source = isVendor ? vendorLeads : (d?.leads || []);
    source.forEach((l) => (m[l.status] = (m[l.status] || 0) + 1));
    return m;
  }, [d, isVendor, vendorLeads]);

  // Keep every hook above these exits, including on an initial request failure.
  if (q.error && !d) return <ErrorState message={q.error} onRetry={q.reset} />;
  if (isVendor && allotmentsQuery.error && !allotmentsQuery.data) {
    return <ErrorState message={allotmentsQuery.error} onRetry={allotmentsQuery.reset} />;
  }

  return (
    <div>
      <PageHeader
        title={`${greet}, ${(userName || user?.username || "there").split(" ")[0]}`}
        subtitle={isVendor ? "Here's how your panel traffic and assigned studies are performing." : "Here's how your marketplace is performing right now."}
        actions={
          <Button variant="secondary" icon={<RefreshCw size={15} className={q.refreshing ? "anim-spin" : ""} />} onClick={() => { q.reload(); allotmentsQuery.reload(); vendorsQuery.reload(); }}>
            Refresh
          </Button>
        }
      />

      {!isVendor && d?.u?.projects?.some(p => num(p.unpriced_completes) > 0) && (
        <p role="status" className="mb-3 text-sm text-orange">Revenue and margin are partial. Some completes have no client rate. See Reports for details.</p>
      )}
      {(q.error || (isVendor && allotmentsQuery.error)) && <p role="status" className="mb-3 text-sm text-orange">Showing the last successful update. {q.error || allotmentsQuery.error}</p>}
      {/* KPI row */}
      {can(PERMS.OVERVIEW_KPIS) && (
        <div className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          {!kpis
            ? Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[132px] rounded-2xl" />)
            : kpis.map((k) => (
                <Card key={k.label} hover className="p-4 sm:p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <span className={cn("flex h-9 w-9 items-center justify-center rounded-xl", k.tone)}>
                      <k.icon size={18} />
                    </span>
                  </div>
                  <p className="text-[13px] font-medium text-ink-3">{k.label}</p>
                  <p className="mt-0.5 text-[26px] font-bold leading-tight tracking-tight text-ink sm:text-[30px] tabular">
                    <CountUp value={k.value} prefix={k.prefix} suffix={k.suffix} decimals={k.decimals} />
                  </p>
                  <p className="mt-1 truncate text-[12px] text-ink-3">{k.sub}</p>
                </Card>
              ))}
        </div>
      )}

      {!isVendor && can(PERMS.SURVEYS_VIEW) && <TnbInventory />}

      {can(PERMS.OVERVIEW_CHARTS) && (
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3 lg:mt-5">
          {/* Study performance */}
          <Card className="anim-fade-up p-5 sm:p-6 lg:col-span-2" style={{ animationDelay: "120ms" }}>
            <SectionTitle
              title="Traffic by study"
              hint={isVendor ? "Assigned studies & respondent traffic" : "Routed respondents per study"}
              action={
                <Badge tone="blue">
                  {isVendor ? `${myAllots.length} assigned` : `${num(d?.a?.activeProjects)} live`}
                </Badge>
              }
            />
            {!d ? (
              <Skeleton className="h-48" />
            ) : chartItems.length === 0 ? (
              <p className="py-10 text-center text-[14px] text-ink-3">
                {isVendor ? "No assigned studies yet. Contact your VMH account manager." : "No traffic routed yet."}
              </p>
            ) : (
              <BarList items={chartItems} format={(n) => n.toLocaleString()} />
            )}
          </Card>

          {/* Devices */}
          <Card className="anim-fade-up p-5 sm:p-6" style={{ animationDelay: "180ms" }}>
            <SectionTitle title="Devices" hint="Respondent hardware" />
            {!d ? (
              <Skeleton className="h-48" />
            ) : (
              <div className="flex flex-col items-center gap-6">
                <Donut
                  segments={devices.map(([label, value], i) => ({ label: String(label), value: num(value), color: devColors[i % 3] }))}
                  centerValue={compact(devices.reduce((s, [, v]) => s + num(v), 0))}
                  centerLabel="sessions"
                />
                <div className="w-full">
                  <Legend items={devices.map(([label, value], i) => ({ label: String(label), value: num(value), color: devColors[i % 3] }))} />
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {can(PERMS.OVERVIEW_ACTIVITY) && (
        <div className="mt-4 grid gap-4 lg:mt-5 lg:grid-cols-5">
          {/* Live stream */}
          <Card className="anim-fade-up overflow-hidden lg:col-span-3" style={{ animationDelay: "220ms" }}>
            <div className="flex items-center justify-between px-5 pt-5 sm:px-6 sm:pt-6">
              <SectionTitle title="Live traffic" hint="Updates automatically" />
              <a href="#/leads" className="-mt-4 flex items-center gap-1 text-[13px] font-medium text-accent hover:underline">
                View all <ArrowUpRight size={14} />
              </a>
            </div>
            <div className="px-2 pb-3 sm:px-3">
              {!d ? (
                <div className="space-y-3 p-3">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Skeleton key={i} className="h-10" />
                  ))}
                </div>
              ) : (isVendor ? vendorLeads : d.leads).length === 0 ? (
                <p className="py-10 text-center text-[14px] text-ink-3">
                  {isVendor ? "Waiting for your first respondent click…" : "Waiting for the first respondent…"}
                </p>
              ) : (
                <ul>
                  {(isVendor ? vendorLeads : d.leads).slice(0, 7).map((l, i) => (
                    <li
                      key={`${l.id}-${l.project_id}-${i}`}
                      style={{ animationDelay: `${i * 40}ms` }}
                      className="anim-fade-up flex items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors hover:bg-fill/70"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-fill text-ink-2">
                        <Radio size={16} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-medium text-ink"><span className="font-mono">#{l.project_id}</span> · {isVendor ? "VMH Research Study" : l.project_name}</p>
                        <p className="truncate text-[12px] text-ink-3">
                          {isVendor ? `VMH GROUP · ${l.country} · ${timeAgo(l.created_at)}` : `${l.client_name || ""}${l.client_id != null ? " #" + l.client_id : ""}${l.client_name ? " · " : ""}${l.vendor_name || l.vendor_code} · ${l.country} · ${timeAgo(l.created_at)}`}
                        </p>
                      </div>
                      <StatusBadge status={l.status} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          {/* Top vendors or Vendor Assigned Studies + outcomes */}
          <div className="space-y-4 lg:col-span-2 lg:space-y-5">
            {isVendor ? (
              <Card className="anim-fade-up p-5 sm:p-6" style={{ animationDelay: "260ms" }}>
                <SectionTitle
                  title="My assigned studies"
                  hint={`${myAllots.length} study allocation${myAllots.length === 1 ? "" : "s"}`}
                  action={
                    myAllots.length > 0 ? (
                      <a href="#/surveys" className="text-[12px] font-medium text-accent hover:underline flex items-center gap-1">
                        View all <ArrowUpRight size={13} />
                      </a>
                    ) : undefined
                  }
                />
                {myAllots.length === 0 ? (
                  <div className="py-8 text-center">
                    <p className="text-[13px] text-ink-3">
                      No studies assigned yet. Contact your VMH account manager.
                    </p>
                    {activeVendorCode && (
                      <p className="mt-1 text-[11px] font-mono text-ink-3">
                        Vendor Identifier: {activeVendorCode}
                      </p>
                    )}
                  </div>
                ) : (
                  <ul className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
                    {myAllots.map((a: any) => {
                      const studyTitle = "VMH Research Study";
                      const link =
                        a.entry_link ||
                        `https://api.vmhgroupsmr.com/#/prescreener?pid=${encodeURIComponent(a.project_id)}&vid=${encodeURIComponent(activeVendorCode)}&uid=[YOUR_UID]`;
                      return (
                        <li key={a.id || a.project_id} className="rounded-xl border border-line p-3 bg-fill/30 hover:border-accent/30 transition">
                          <div className="flex items-start justify-between mb-1.5 gap-2">
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[13px] font-semibold text-ink leading-tight">{studyTitle}</p>
                              <span className="font-mono text-[11px] text-ink-3">#{a.project_id}</span>
                            </div>
                            <span className="font-semibold text-green text-[13px] tabular shrink-0">{money(a.vendor_cpi)}</span>
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-ink-3 mb-2.5 tabular">
                            <span>Quota: {deliveredCount(a, vendorLeads)}/{a.quota_limit}</span>
                            <StatusBadge status={a.status || "Live"} />
                          </div>
                          <div className="flex gap-1.5">
                            <Button
                              size="sm"
                              disabled={!/^(live|active)$/i.test(a.status || "Active")}
                              variant="secondary"
                              className="!h-7 !text-[11px] flex-1"
                              icon={<Copy size={11} />}
                              onClick={() => {
                                navigator.clipboard?.writeText?.(link);
                                toast("Tracking link copied!", "success");
                              }}
                            >
                              Copy Link
                            </Button>
                            <Button
                              size="sm"
                              disabled={!/^(live|active)$/i.test(a.status || "Active")}
                              variant="ghost"
                              className="!h-7 !text-[11px]"
                              icon={<ExternalLink size={11} />}
                              onClick={() =>
                                window.open(
                                  `${window.location.origin}/#/prescreener?pid=${encodeURIComponent(a.project_id)}&vid=${encodeURIComponent(activeVendorCode)}&uid=TEST_${Date.now()}`,
                                  "_blank"
                                )
                              }
                            >
                              Test
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            ) : (
              <Card className="anim-fade-up p-5 sm:p-6" style={{ animationDelay: "260ms" }}>
                <SectionTitle title="Top vendors" hint="By completes delivered" />
                {!d ? (
                  <Skeleton className="h-28" />
                ) : (d?.u?.vendors || []).length === 0 ? (
                  <p className="py-6 text-center text-[14px] text-ink-3">No vendor activity yet.</p>
                ) : (
                  <ul className="space-y-4">
                    {[...(d?.u?.vendors || [])]
                      .sort((a, b) => num(b.total_completes) - num(a.total_completes))
                      .slice(0, 4)
                      .map((v) => (
                        <li key={v.vendor_id} className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-[14px] font-medium text-ink">{v.vendor_name}</p>
                            <p className="text-[12px] text-ink-3">
                              {num(v.assigned_projects)} studies · {num(v.conversion_rate)}% conv.
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-[15px] font-semibold text-ink tabular">{num(v.total_completes)}</p>
                            <p className="text-[12px] text-ink-3 tabular">{money(v.total_payout)}</p>
                          </div>
                        </li>
                      ))}
                  </ul>
                )}
              </Card>
            )}

            <Card className="anim-fade-up p-5 sm:p-6" style={{ animationDelay: "300ms" }}>
              <SectionTitle title="Recent outcomes" hint="Last 25 sessions" />
              {!d ? (
                <Skeleton className="h-16" />
              ) : Object.keys(leadStatus).length === 0 ? (
                <p className="py-4 text-center text-[13px] text-ink-3">No sessions recorded yet.</p>
              ) : (
                <Legend
                  items={Object.entries(leadStatus).map(([label, value]) => ({
                    label,
                    value,
                    color: label === "Complete" ? "var(--green)" : label === "Pending" ? "var(--orange)" : "var(--red)",
                  }))}
                />
              )}
            </Card>
          </div>
        </div>
      )}

      {!can(PERMS.OVERVIEW_KPIS) && !can(PERMS.OVERVIEW_CHARTS) && !can(PERMS.OVERVIEW_ACTIVITY) && (
        <div className="mt-8 rounded-2xl border border-line bg-surface p-8 text-center shadow-sm">
          <p className="text-[16px] font-medium text-ink">Welcome to VMH GROUP'S API Tool</p>
          <p className="mt-1 text-[13px] text-ink-3">Your account is active. Use the navigation menu on the left to access your authorized modules.</p>
        </div>
      )}
    </div>
  );
}
