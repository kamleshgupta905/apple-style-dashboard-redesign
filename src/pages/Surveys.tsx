import { publicStudyId, studyTitle } from "../lib/study";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, ChevronDown, Copy, Download, ExternalLink, Link2, Pencil, Plus, RefreshCw, Share2, Trash2, Users } from "lucide-react";
import { api, setStudyStatus, deliveredCount, isCompleteSt, isVendorAccount, auth, type Lead, type Client, type Project } from "../lib/api";
import { useQuery } from "../lib/useQuery";
import { entryLink, getPublicOrigin, normalizeSurvey, type NSurvey } from "../lib/data";
import { exportCSV, formatDate, money, num } from "../lib/utils";
import { cn } from "../utils/cn";
import { useRealtime } from "../lib/useRealtime";
import {
  Badge,
  Button,
  CopyButton,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Segmented,
  Select,
  Skeleton,
  StatusBadge,
  type Column,
} from "../components/ui";
import { useFeedback } from "../components/feedback";
import { AssignModal } from "../components/AssignModal";
import { EditAllotmentModal } from "../components/EditAllotmentModal";
import { PERMS, usePermissions } from "../lib/permissions";

/* ───────────── Vendor Assigned Surveys (Only Provided Studies) ───────────── */
function VendorAssignedSurveys() {
  const { user } = usePermissions();
  const { toast } = useFeedback();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");

  const vendorsQuery = useQuery(async () => (await api.get<{ data: any[] }>("/vendors")).data || [], []);
  const allotmentsQuery = useQuery(async () => (await api.get<{ data: any[] }>("/vendor/allotments")).data || [], [], { retryMs: 10000 });
  const outcomes = useQuery(async () => (await api.get<{ data: Lead[] }>("/leads", { history: true })).data || [], [], { retryMs: 10000 });
  // Live Supabase Realtime for Vendor allotments, projects & leads
  useRealtime(["smr_projects", "smr_vendor_allotments", "smr_leads"], () => {
    allotmentsQuery.reload();
    outcomes.reload();
  });

  const uName = (user?.username || "").toLowerCase().trim();
  const rName = (user?.name || "").toLowerCase().trim();
  const email = (user?.email || "").toLowerCase().trim();
  const uVendorCode = String(user?.vendor_code || user?.vendor_id || user?.supplier_id || "").toLowerCase().trim();

  // Matched vendor entity from vendors directory
  const matchedVendor = useMemo(() => {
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
        (ve && email && ve === email)
      );
    });
  }, [vendorsQuery.data, uVendorCode, uName, rName, email]);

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

  // Filter allotments specifically provided to this vendor
  const myAllotments = useMemo(() => {
    return (allotmentsQuery.data || []).filter((a: any) => {
      const vid = String(a.vendor_id || "").toLowerCase().trim();
      const vname = (a.vendor_name || "").toLowerCase().trim();
      return vendorIdentifiers.has(vid) || vendorIdentifiers.has(vname);
    });
  }, [allotmentsQuery.data, vendorIdentifiers]);

  // Combine allotment info with project / marketplace metadata (strictly vendor-scoped, VMH GROUP branded)
  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();

    return myAllotments
      .map((allot: any) => {
        const pId = String(allot.project_id);
        const name = studyTitle;
        const st = allotmentsQuery.error ? "Unavailable" : allot.status;
        const cpi = num(allot.vendor_cpi);
        const target = num(allot.quota_limit);
        const completes = deliveredCount(allot, outcomes.data || []);
        const loi = num(allot.loi, 15);
        const ir = num(allot.ir, 75);
        const link = st === "Live" ? allot.entry_link : undefined;

        return {
          id: pId,
          name,
          cpi,
          target,
          completes,
          loi,
          ir,
          status: st,
          entryLink: link,
        };
      })
      .filter((s) => {
        if (status !== "all" && s.status !== status) return false;
        if (t && !s.id.toLowerCase().includes(t) && !s.name.toLowerCase().includes(t)) return false;
        return true;
      });
  }, [myAllotments, search, status, allotmentsQuery.error, outcomes.data]);

  if (allotmentsQuery.error && !allotmentsQuery.data) {
    return <ErrorState message={allotmentsQuery.error} onRetry={allotmentsQuery.reset} />;
  }

  const cols: Column<any>[] = [
    {
      key: "id",
      header: "Survey",
      primary: true,
      render: (s) => (
        <div className="min-w-0">
          <p className="font-mono text-[13px] font-semibold text-ink">#{s.id}</p>
          <p className="max-w-[240px] truncate text-[12px] text-ink-3">{s.name}</p>
        </div>
      ),
    },
    {
      key: "client",
      header: "Brand",
      render: () => <span className="font-semibold text-accent">VMH GROUP</span>,
    },
    {
      key: "cpi",
      header: "Payout",
      align: "right",
      sortValue: (s) => s.cpi,
      render: (s) => <span className="font-semibold text-green tabular">{money(s.cpi)}</span>,
    },
    {
      key: "loi",
      header: "LOI",
      align: "right",
      sortValue: (s) => s.loi,
      render: (s) => `${s.loi} min`,
    },
    {
      key: "ir",
      header: "IR",
      align: "right",
      sortValue: (s) => s.ir,
      render: (s) => <Badge tone={s.ir >= 60 ? "green" : s.ir >= 30 ? "orange" : "red"}>{s.ir}%</Badge>,
    },
    {
      key: "quota",
      header: "Quota / Comp",
      align: "right",
      sortValue: (s) => s.completes,
      render: (s) => (
        <div className="text-right tabular">
          <span className="font-semibold text-ink">{s.completes}</span>
          <span className="text-ink-3 text-[12px]"> / {s.target}</span>
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (s) => <StatusBadge status={s.status} />,
    },
    {
      key: "action",
      header: "Tracking Link",
      align: "right",
      render: (s) => !s.entryLink ? <span className="text-ink-3">Unavailable</span> : (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            icon={<Copy size={12} />}
            onClick={() => {
              navigator.clipboard?.writeText?.(s.entryLink);
              toast("Tracking link copied to clipboard!", "success");
            }}
            title="Copy your live tracking link"
          >
            Copy Link
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<ExternalLink size={12} />}
            onClick={() => {
              const origin = typeof window !== "undefined" ? window.location.origin : "https://api.vmhgroupsmr.com";
              window.open(
                `${origin}/#/prescreener?pid=${encodeURIComponent(s.id)}&vid=${encodeURIComponent(activeVendorCode)}&uid=TEST_${Date.now()}`,
                "_blank",
              );
            }}
            title="Test link in new tab"
          >
            Test
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Assigned Surveys"
        subtitle="You can copy or test a tracking link when the study is live."
        actions={
          <Button
            variant="secondary"
            icon={<Link2 size={15} />}
            onClick={() => {
              const origin = getPublicOrigin();
              const routerUrl = `${origin}/#/router?vid=${encodeURIComponent(activeVendorCode)}&uid=[YOUR_UID]`;
              navigator.clipboard?.writeText?.(routerUrl);
              toast("Universal Router Link copied to clipboard!", "success");
            }}
          >
            Copy Router Link
          </Button>
        }
      />

      {(allotmentsQuery.error || outcomes.error) && <p role="status" className="mb-3 text-sm text-orange">
        {allotmentsQuery.error || outcomes.error} Retrying automatically.
      </p>}
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(s) => s.id}
        loading={allotmentsQuery.loading}
        pageSize={100}
        toolbar={
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Search your assigned studies..."
              className="sm:w-72"
            />
            <Select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="!h-10 !text-[14px] sm:w-36"
            >
              <option value="all">Any status</option>
              <option value="Live">Live</option>
              <option value="Paused">Paused</option>
              <option value="Closed">Closed</option>
            </Select>
          </div>
        }
        empty={
          <EmptyState
            title="No surveys assigned yet"
            message="You currently have no active survey allotments. When the VMH team provides studies to your account, they will appear here with your tracking links."
          />
        }
      />
    </div>
  );
}

export function Surveys() {
  const { user } = usePermissions();
  const isVendor = isVendorAccount(user);

  if (isVendor) {
    return <VendorAssignedSurveys />;
  }

  return <AdminSurveys />;
}

type ZampliaStatus = {
  state: "ready" | "unavailable" | "inactive";
  lastSuccess?: number | null;
  lastCount?: number | null;
};

function AdminSurveys() {
  const { can } = usePermissions();
  const [tab, setTab] = useState<"market" | "mine">("market");
  const { toast } = useFeedback();
  const [syncing, setSyncing] = useState(false);

  const [staffLoginRequired, setStaffLoginRequired] = useState(false);
  const [tnbNotice, setTnbNotice] = useState("");
  const [zamplia, setZamplia] = useState<ZampliaStatus | null>(null);
  const nextMarketCheck = useRef(0);
  const seenTnb = useRef<string | null | undefined>(undefined);
  const market = useQuery(async () => {
    const [surveysRes, clientsRes] = await Promise.all([
      api.get<{ data: any[]; supplier_view?: boolean; zamplia?: ZampliaStatus; tnb?: { ok: boolean; http: number; count: number; expired: number; lastEnd?: string; revision?: string } }>("/zamplia"),
      api.get<{ data: Client[] }>("/clients").catch(() => ({ data: [] })),
    ]);
    setStaffLoginRequired(!!surveysRes.supplier_view);
    if (surveysRes.supplier_view) return [];
    setZamplia(surveysRes.zamplia ?? null);
    nextMarketCheck.current = Date.now() + (surveysRes.zamplia?.state === "ready" && surveysRes.zamplia.lastCount ? 55000 : 10000);
    const feed = surveysRes.tnb;
    seenTnb.current = feed?.revision ?? null;
    setTnbNotice(!feed ? "" : feed.ok ? (feed.expired && feed.lastEnd
      ? (feed.expired === 1 ? "TNB sent one survey. It closed on " : feed.expired + " surveys have closed. The last one ended on ")
        + formatDate(feed.lastEnd + "T12:00:00", false) + "."
      : feed.count === 0 ? "TNB is connected. No live surveys are available right now." : "") : [401, 403].includes(feed?.http || 0)
      ? "TNB denied access. Check the supplier key and server permissions."
      : "Couldn’t load the TNB feed. Try syncing again.");
    const rawSurveys = surveysRes.data || [];
    const clientList: Client[] = clientsRes.data || [];

    // Map all inactive client names and codes
    const inactiveClients = new Set(
      clientList
        .filter((c) => !/^(y|active|1|true)$/i.test(String(c.status || "Y").trim()))
        .flatMap((c) => [
          (c.client_name || "").toLowerCase().trim(),
          (c.client_code || "").toLowerCase().trim(),
        ])
        .filter(Boolean),
    );

    const clientIds = new Map(clientList.map(c => [c.client_name?.trim().toLowerCase(), c.id]));
    const normalized = rawSurveys.map(row => {
      const study = normalizeSurvey(row);
      study.clientId ??= clientIds.get(study.client.trim().toLowerCase());
      return study;
    });

    return normalized.filter((s) => {
      const cName = (s.client || "").toLowerCase().trim();
      if (inactiveClients.has(cName)) return false;
      if (
        cName.includes("zamplia") &&
        (inactiveClients.has("zamplia") ||
          inactiveClients.has("zamplia global") ||
          inactiveClients.has("zamp_global"))
      ) {
        return false;
      }
      return true;
    });
  }, []);
  // Recheck independent feeds even when the TNB revision stays unchanged.
  useQuery(async () => {
    if (document.hidden || staffLoginRequired || market.loading || market.refreshing) return null;
    if (market.error || Date.now() >= nextMarketCheck.current) {
      await market.reload();
      return null;
    }
    if (seenTnb.current === undefined) return null;
    const { data } = await api.get<{ data: { revision?: string } | null }>("/zamplia/tnb-status");
    if ((data?.revision ?? null) !== seenTnb.current) await market.reload();
    return null;
  }, [], { poll: 15000 });
  const mine = useQuery<Project[]>(async () => {
    const { data } = await api.get<{ data: Project[] }>("/manage/projects");
    if (!data?.length) return [];
    const { data: leads } = await api.get<{ data: Lead[] }>("/leads", { history: true });
    return data.map(p => ({ ...p, total_completes: leads.filter(l => String(l.project_id) === String(p.project_id) && isCompleteSt(l.status)).length }));
  }, []);
  const clientsDir = useQuery(async () => (await api.get<{ data: Client[] }>("/clients")).data || [], []);

  // Live Supabase Realtime + local mutation sync for Studies, Clients, Allotments & Leads
  useRealtime(["smr_projects", "smr_vendor_allotments", "smr_leads", "smr_clients"], () => {
    mine.reload();
    market.reload();
    clientsDir.reload();
  });

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api.get<{ message: string }>("/zamplia/sync");
      toast(r.message || "Marketplace synced");
      market.reload();
      clientsDir.reload();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setSyncing(false);
    }
  };

  const [creating, setCreating] = useState(false);

  return (
    <div>
      <PageHeader
        title="Surveys"
        subtitle="Live marketplace inventory and the studies you operate."
        actions={
          <>
            <Button variant="secondary" loading={syncing} icon={<RefreshCw size={15} />} onClick={sync}>
              Sync
            </Button>
            {can(PERMS.SURVEYS_CREATE) && (
              <Button icon={<Plus size={16} />} onClick={() => setCreating(true)}>
                New study
              </Button>
            )}
          </>
        }
      />
      <Segmented
        className="mb-5"
        value={tab}
        onChange={setTab}
        options={[
          { value: "market", label: "Marketplace", count: market.data?.length },
          { value: "mine", label: "My studies", count: mine.data?.length },
        ]}
      />
      {tab === "market" && !staffLoginRequired && !market.error && zamplia?.state === "unavailable" && (
        <p role="status" className="mb-3 text-sm text-orange">
          Zamplia didn’t return a valid survey list. Retrying automatically.
          {zamplia.lastSuccess && zamplia.lastCount != null
            ? ` Last verified count was ${zamplia.lastCount} at ${new Date(zamplia.lastSuccess * 1000).toLocaleTimeString()}.` : ""}
        </p>
      )}
      {tab === "market" && !staffLoginRequired && (market.error || tnbNotice) && (
        <p role="status" className="mb-3 text-sm text-ink-2">{market.error ? "Refresh failed. Showing the last available inventory." : tnbNotice}</p>
      )}
      <div key={tab} className="anim-fade-in">
        {tab === "market" && staffLoginRequired ? (
          <div role="status" className="rounded-2xl border border-line bg-surface p-6">
            <h3 className="font-semibold text-ink">Sign in to see client details</h3>
            <p className="my-3 text-sm text-ink-2">Please confirm your staff account to see client names, survey IDs and rates.</p>
            <Button onClick={() => { auth.clear(); window.location.reload(); }}>Sign in again</Button>
          </div>
        ) : tab === "market" ? (
          <Marketplace
            q={market}
            tnbNotice={tnbNotice}
            zamplia={zamplia}
            registeredClients={clientsDir.data || []}
            onCloned={() => {
              mine.reload();
              market.reload();
              setTab("mine");
            }}
          />
        ) : (
          <MyStudies q={mine} onNew={() => setCreating(true)} />
        )}
      </div>
      <StudyForm
        open={creating}
        onClose={() => setCreating(false)}
        onSaved={() => {
          mine.reload();
          market.reload();
          setTab("mine");
        }}
      />
    </div>
  );
}

/* ───────────── Custom Action Dropdown (Theme Safe, No Browser Select Quirks) ───────────── */
function ActionDropdown({
  value,
  onChange,
  actions,
}: {
  value: "assign" | "link" | "clone";
  onChange: (v: "assign" | "link" | "clone") => void;
  actions: { id: "assign" | "link" | "clone"; label: string; icon: React.ReactNode }[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [open]);

  const current = actions.find((a) => a.id === value) || actions[0];

  return (
    <div className="relative inline-block text-left" ref={ref} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-[12px] font-semibold text-ink shadow-sm transition hover:bg-fill hover:border-line-strong focus:outline-none focus:ring-1 focus:ring-accent cursor-pointer"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="flex items-center gap-1.5">
          {current?.icon}
          {current?.label}
        </span>
        <ChevronDown size={13} className={cn("text-ink-3 transition-transform duration-200", open && "rotate-180")} />
      </button>

      {open && (
        <div
          role="listbox"
          className="anim-scale-in absolute right-0 z-50 mt-1 min-w-[130px] overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-[var(--shadow-lg)]"
        >
          {actions.map((act) => {
            const isSelected = act.id === value;
            return (
              <button
                key={act.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(act.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium transition cursor-pointer",
                  isSelected
                    ? "bg-accent text-white font-semibold"
                    : "text-ink hover:bg-fill"
                )}
              >
                <span className={isSelected ? "text-white" : "text-ink-2"}>{act.icon}</span>
                <span>{act.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ───────────── Marketplace ───────────── */
function Marketplace({
  tnbNotice,
  zamplia,
  q,
  registeredClients = [],
  onCloned,
}: {
  q: ReturnType<typeof useQuery<NSurvey[]>>;
  tnbNotice: string;
  zamplia: ZampliaStatus | null;
  registeredClients?: Client[];
  onCloned?: () => void;
}) {
  const { can, user } = usePermissions();
  const isVendor = isVendorAccount(user);
  const { toast } = useFeedback();
  const [search, setSearch] = useState("");
  const [client, setClient] = useState("all");
  const openTnb = useRef(new URLSearchParams(window.location.hash.split("?")[1]).get("client") === "TNB_GLOBAL");
  useEffect(() => {
    if (!openTnb.current) return;
    const name = registeredClients.find(c => c.client_code === "TNB_GLOBAL")?.client_name;
    if (name) {
      openTnb.current = false;
      setClient(name);
    }
  }, [registeredClients]);
  const [status, setStatus] = useState("all");
  const [sortBy, setSortBy] = useState("newest");
  const [selected, setSelected] = useState<Set<string | number>>(new Set());
  const [detail, setDetail] = useState<NSurvey | null>(null);
  const [assign, setAssign] = useState<NSurvey[]>([]);
  const [actionType, setActionType] = useState<"assign" | "link" | "clone">("assign");
  const [activeLink, setActiveLink] = useState<{ id: string; name: string; url: string; client: string; original: string } | null>(null);
  const [cloneStudy, setCloneStudy] = useState<NSurvey | null>(null);

  const [savingStatus, setSavingStatus] = useState("");
  const changeStatus = async (s: NSurvey) => {
    if (!s.publicId || savingStatus) return;
    setSavingStatus(s.publicId);
    try {
      await setStudyStatus(s.publicId, s.held ? "Live" : "Paused");
      toast(s.held ? "Survey resumed" : "Survey paused for all vendors");
      await q.reload();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setSavingStatus("");
    }
  };

  const availableActions = useMemo(() => {
    const acts: { id: "assign" | "link" | "clone"; label: string; icon: React.ReactNode }[] = [];
    if (can(PERMS.SURVEYS_ASSIGN)) acts.push({ id: "assign", label: "Assign", icon: <Share2 size={13} /> });
    acts.push({ id: "link", label: "Link", icon: <Link2 size={13} /> });
    if (can(PERMS.SURVEYS_CLONE)) acts.push({ id: "clone", label: "Clone", icon: <Copy size={13} /> });
    return acts;
  }, [can]);

  useEffect(() => {
    if (availableActions.length > 0 && !availableActions.some((a) => a.id === actionType)) {
      setActionType(availableActions[0].id);
    }
  }, [availableActions, actionType]);

  const list = q.data || [];
  const clientSurveyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    list.forEach((s) => {
      const name = String(s.client || "Direct").trim();
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    });
    return counts;
  }, [list]);

  const clients = useMemo(() => {
    const set = new Set<string>();
    registeredClients.forEach((c) => {
      if (/^(y|active|1|true)$/i.test(String(c.status || "Y").trim())) {
        const n = String(c.client_name || "").trim();
        if (n) set.add(n);
      }
    });
    list.forEach((s) => {
      const n = String(s.client || "").trim();
      if (n) set.add(n);
    });
    return [...set].sort((a, b) => (clientSurveyCounts.get(b) || 0) - (clientSurveyCounts.get(a) || 0) || a.localeCompare(b));
  }, [list, registeredClients, clientSurveyCounts]);

  const selectedClientRecord = useMemo(() => {
    if (client === "all") return null;
    const low = client.toLowerCase().trim();
    return registeredClients.find((c) => (c.client_name || "").toLowerCase().trim() === low) || null;
  }, [client, registeredClients]);

  const isZamplia = (name: string) => name.trim().toLowerCase() === "zamplia global";
  const zampliaRetrying = zamplia?.state === "unavailable";
  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    let r = list.filter(
      (s) =>
        (client === "all" || s.client === client) &&
        (status === "all" || s.status === status || (status === "Pause" && s.status === "Paused")) &&
        (!t || [s.id, s.publicId, s.name, s.client, String(s.clientId ?? "")].some(value => value?.toLowerCase().includes(t))),
    );
    const sorters: Record<string, (a: NSurvey, b: NSurvey) => number> = {
      newest: (a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""),
      cpi: (a, b) => b.cpi - a.cpi,
      ir: (a, b) => b.ir - a.ir,
      loi: (a, b) => a.loi - b.loi,
      target: (a, b) => b.target - a.target,
    };
    r = [...r].sort(sorters[sortBy]);
    return r;
  }, [list, search, client, status, sortBy]);

  if (q.error && !q.data) return <ErrorState message={q.error} onRetry={q.reset} />;

  const cols: Column<NSurvey>[] = [
    {
      key: "id",
      header: "Survey",
      primary: true,
      render: (s) => (
        <div className="min-w-0">
          <p className="font-mono text-[13px] font-semibold text-ink">#{s.id}</p>
          <p className="max-w-[220px] truncate text-[12px] text-ink-3">{s.name}</p>
        </div>
      ),
    },
    {
      key: "client",
      header: "Client",
      render: (s) => (
        <span className={cn("text-ink-2", isVendor && "font-semibold text-accent")}>
          {isVendor ? "VMH GROUP" : s.client}
          {!isVendor && s.clientId != null && <span className="block font-mono text-[12px] text-ink-3">Client ID {s.clientId}</span>}
        </span>
      ),
    },
    {
      key: "cpi",
      header: isVendor ? "Payout" : "CPI",
      align: "right",
      sortValue: (s) => s.cpi,
      render: (s) => <span className="font-semibold">{money(s.cpi)}</span>,
    },
    { key: "loi", header: "LOI", align: "right", sortValue: (s) => s.loi, render: (s) => `${s.loi} min` },
    {
      key: "ir",
      header: "IR",
      align: "right",
      sortValue: (s) => s.ir,
      render: (s) => <Badge tone={s.ir >= 60 ? "green" : s.ir >= 30 ? "orange" : "red"}>{s.ir}%</Badge>,
    },
    { key: "target", header: "Target", align: "right", sortValue: (s) => s.target, render: (s) => num(s.target).toLocaleString() },
    { key: "end", header: "Ends", hideMobile: true, render: (s) => <span className="text-ink-3">{formatDate(s.endDate, false)}</span> },
    { key: "status", header: "Status", render: (s) => (
      <div className="flex items-center gap-2" onClick={e => e.stopPropagation()}>
        <StatusBadge status={s.status} />
        {can(PERMS.SURVEYS_ASSIGN) && s.publicId && (s.held || /^(live|active)$/i.test(s.status)) && (
          <Button size="sm" variant="secondary" disabled={!!savingStatus} onClick={() => changeStatus(s)}>
            {s.held ? "Resume" : "Pause"}
          </Button>
        )}
      </div>
    ) },
    ...(availableActions.length > 0
      ? [
          {
            key: "action",
            header: (
              <div className="flex items-center justify-end">
                <ActionDropdown
                  value={actionType}
                  onChange={setActionType}
                  actions={availableActions}
                />
              </div>
            ),
            align: "right" as const,
            hideMobile: true,
            render: (s: NSurvey) => {
              if ((s.held || s.status === "Unavailable") && actionType !== "clone") return <span className="text-ink-3">{s.status}</span>;
              if (actionType === "assign") {
                return (
                  <Button
                    size="sm"
                    variant="tinted"
                    icon={<Share2 size={14} />}
                    onClick={(e) => {
                      e.stopPropagation();
                      setAssign([s]);
                    }}
                  >
                    Assign
                  </Button>
                );
              }
              if (actionType === "link") {
                return (
                  <Button
                    size="sm"
                    variant="tinted"
                    icon={<Link2 size={14} />}
                    onClick={async (e) => {
                      e.stopPropagation();
                      const ref = s.publicId || await publicStudyId(s.id);
                      const url = entryLink(ref);
                      navigator.clipboard?.writeText?.(url);
                      toast("Survey entry link copied!", "success");
                      setActiveLink({ id: ref, name: s.name, client: s.client, original: s.id, url });
                    }}
                  >
                    Link
                  </Button>
                );
              }
              return (
                <Button
                  size="sm"
                  variant="tinted"
                  icon={<Copy size={14} />}
                  onClick={(e) => {
                    e.stopPropagation();
                    setCloneStudy(s);
                  }}
                >
                  Clone
                </Button>
              );
            },
          },
        ]
      : []),
  ];

  const selectedSurveys = list.filter((s) => !s.held && s.status !== "Unavailable" && selected.has(s.id));

  return (
    <div className={cn(selected.size > 0 && "pb-16")}>
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(s) => s.id}
        loading={q.loading}
        pageSize={100}
        selectable={can(PERMS.SURVEYS_ASSIGN)}
        selected={selected}
        onSelectedChange={setSelected}
        onRowClick={setDetail}
        empty={
          client !== "all" && (clientSurveyCounts.get(client) || 0) === 0 ? (
            <EmptyState
              title={isZamplia(client) && zampliaRetrying ? "Checking Zamplia again" : `No live surveys from ${client}`}
              message={
                isZamplia(client) && zampliaRetrying
                  ? "Surveys will appear here when the feed recovers."
                  : isZamplia(client) && zamplia?.state === "ready"
                  ? "Zamplia returned an empty list. New surveys will appear automatically."
                  : selectedClientRecord?.client_code === "TNB_GLOBAL"
                  ? tnbNotice || "TNB has no surveys available right now."
                  : selectedClientRecord?.feed_api_url?.includes("clientpartner.com")
                  ? "This client currently has a placeholder Feed API URL. Update its real Feed API URL and API key in Clients, or create a study in My studies."
                  : !selectedClientRecord?.feed_api_url
                    ? "No Feed API URL is configured for this client yet. Add its Feed API endpoint and key in Clients, or create a manual study."
                    : !selectedClientRecord?.api_token && selectedClientRecord?.api_type !== "zamplia"
                      ? "API token / access key is missing for this client. Paste the partner key in Clients and click Sync."
                      : "Click Sync to fetch the latest live inventory from this client's Feed API."
              }
            />
          ) : (
            <EmptyState title="No surveys match" message="Try clearing a filter or syncing the marketplace." />
          )
        }
        toolbar={
          <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center">
            <SearchInput value={search} onChange={setSearch} placeholder="Search by ID or name" className="w-full xl:w-64" />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 xl:flex xl:flex-none">
              {!isVendor && (
                <Select value={client} onChange={(e) => setClient(e.target.value)} className="!h-10 !text-[14px] xl:w-52" aria-label="Client">
                  <option value="all">All clients ({clients.length})</option>
                  {clients.map((c) => (
                    <option key={c} value={c}>
                      {c} ({isZamplia(c) && zampliaRetrying ? "Retrying" : clientSurveyCounts.get(c) || 0})
                    </option>
                  ))}
                </Select>
              )}
              <Select value={status} onChange={(e) => setStatus(e.target.value)} className="!h-10 !text-[14px] xl:w-32" aria-label="Status">
                <option value="all">Any status</option>
                <option>Live</option>
                <option>Pause</option>
              </Select>
              <Select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className="!h-10 !text-[14px] xl:w-36" aria-label="Sort">
                <option value="newest">Newest</option>
                <option value="cpi">Highest CPI</option>
                <option value="ir">Highest IR</option>
                <option value="loi">Shortest LOI</option>
                <option value="target">Largest target</option>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-2.5 whitespace-nowrap sm:justify-end xl:ml-auto shrink-0">
              <span className="inline-flex items-center rounded-full bg-fill px-2.5 py-1 text-[12px] font-medium text-ink-3 tabular">
                {rows.length.toLocaleString()} surveys
              </span>
              <Button
                size="sm"
                variant="secondary"
                icon={<Download size={14} />}
                onClick={() =>
                  exportCSV(
                    "marketplace-surveys",
                    ["Survey ID", "Name", "Client", "CPI", "LOI", "IR", "Target", "Status", "Client ID"],
                    rows.map((s) => [s.id, s.name, s.client, s.cpi, s.loi, s.ir, s.target, s.status, s.clientId ?? ""]),
                  )
                }
              >
                Export
              </Button>
            </div>
          </div>
        }
      />

      {/* Responsive Animated Floating Bulk Bar (portaled to body so viewport-fixed) */}
      {can(PERMS.SURVEYS_ASSIGN) &&
        selected.size > 0 &&
        assign.length === 0 &&
        !detail &&
        !cloneStudy &&
        !activeLink &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="anim-float-bar pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center px-3 sm:px-4 lg:bottom-6 lg:pl-[264px]">
            <div className="glass pointer-events-auto flex w-full max-w-md flex-wrap items-center justify-between gap-2 rounded-2xl border border-line/90 px-3.5 py-2.5 shadow-[var(--shadow-lg)] transition-all duration-200 sm:w-auto sm:max-w-none sm:flex-nowrap sm:justify-center sm:gap-2.5 sm:rounded-full sm:py-2 sm:pl-4 sm:pr-2">
              <span className="inline-flex items-center gap-2 text-[13px] sm:text-[14px] font-semibold text-ink tabular">
                <span className="h-2 w-2 rounded-full bg-accent animate-pulse" />
                {selected.size} selected
              </span>
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                {selected.size < rows.length && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="!rounded-full press"
                    onClick={() => setSelected(new Set(rows.map((r) => r.id)))}
                  >
                    Select all {rows.length}
                  </Button>
                )}
                <Button size="sm" variant="ghost" className="!rounded-full press" onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
                <Button
                  size="sm"
                  className="!rounded-full press"
                  icon={<Share2 size={14} />}
                  onClick={() => setAssign(selectedSurveys)}
                >
                  Bulk assign ({selected.size})
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      <SurveyDrawer survey={detail} onClose={() => setDetail(null)} onAssign={(s) => setAssign([s])} />
      <AssignModal
        surveys={assign}
        onClose={() => setAssign([])}
        onDone={() => setSelected(new Set())}
      />
      <StudyForm
        open={!!cloneStudy}
        base={cloneStudy || undefined}
        duplicate
        onClose={() => setCloneStudy(null)}
        onSaved={() => {
          setCloneStudy(null);
          onCloned?.();
        }}
      />
      <Modal
        open={!!activeLink}
        onClose={() => setActiveLink(null)}
        title="Survey Entry Link"
        subtitle={`${activeLink?.client} · Client study #${activeLink?.original}`}
      >
        <div className="space-y-4">
          <div>
            <p className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-ink-3">Study Name</p>
            <p className="text-[14px] font-medium text-ink">{activeLink?.name}</p>
            <p className="mt-2 text-[13px] text-ink-2">Vendor reference · {activeLink?.id}</p>
          </div>
          <div>
            <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-wider text-ink-3">Direct Entry URL</p>
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={activeLink?.url || ""}
                onFocus={(e) => e.target.select()}
                className="flex-1 rounded-xl border border-line bg-fill px-3 py-2 font-mono text-[13px] text-ink outline-none select-all"
              />
              <Button
                variant="primary"
                icon={<Copy size={14} />}
                onClick={() => {
                  if (activeLink?.url) {
                    navigator.clipboard?.writeText?.(activeLink.url);
                    toast("Link copied to clipboard!", "success");
                  }
                }}
              >
                Copy
              </Button>
            </div>
            <p className="mt-2 text-[12px] text-ink-3">
              Append your supply tracking parameters such as{" "}
              <code className="rounded bg-fill px-1 py-0.5 text-accent">&uid=[USER_ID]</code> or{" "}
              <code className="rounded bg-fill px-1 py-0.5 text-accent">&rid=[TRANSACTION_ID]</code>.
            </p>
          </div>
          <div className="flex justify-end pt-2">
            <Button
              variant="secondary"
              icon={<ExternalLink size={14} />}
              onClick={() => {
                if (activeLink?.url) window.open(activeLink.url.replace("[RESPONDENT_ID]", "TEST_" + Date.now()), "_blank", "noopener,noreferrer");
              }}
            >
              Test link in new tab
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function SurveyDrawer({ survey, onClose, onAssign }: { survey: NSurvey | null; onClose: () => void; onAssign: (s: NSurvey) => void }) {
  const { can, user } = usePermissions();
  const isVendor = isVendorAccount(user);
  const id = survey?.id;
  const d = useQuery(
    async () => {
      if (!id) return null;
      const [det, quotas] = await Promise.all([
        api.get<any>(`/zamplia/details/${id}`).catch(() => null),
        id.startsWith("TNB-") ? null : api.get<any>(`/zamplia/quotas/${id}`).catch(() => null),
      ]);
      return { survey: det?.data?.survey, quals: det?.data?.qualifications || [], quotas: quotas?.data || det?.data?.quotas || [] };
    },
    [id],
  );
  const s = survey;
  const rows: [string, string | number][] = s
    ? [
        ["Client", isVendor ? "VMH GROUP" : s.client],
        ...(!isVendor && s.clientId != null ? [["Client ID", s.clientId] as [string, number]] : []),
        ["VMH study ID", s.publicId || s.id],
        [isVendor ? "Payout Rate" : "Client CPI", money(s.cpi)],
        ["Length of interview", `${s.loi} min`],
        ["Incidence rate", `${s.ir}%`],
        ["Completes needed", num(s.target).toLocaleString()],
        ["Language", s.language],
        ["Device", s.device],
        ["Study type", s.type],
        ["Closes", formatDate(s.endDate, false)],
      ]
    : [];
  return (
    <Modal open={!!s} onClose={onClose} drawer title={s ? `Survey #${s.id}` : ""} subtitle={s?.name}
      footer={s && can(PERMS.SURVEYS_ASSIGN) ? <Button icon={<Share2 size={16} />} onClick={() => { onAssign(s); onClose(); }}>Assign to vendor</Button> : undefined}>
      {s && (
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <StatusBadge status={s.status} />
          </div>
          <dl className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {rows.map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-4 px-4 py-3">
                <dt className="text-[14px] text-ink-3">{k}</dt>
                <dd className="text-right text-[14px] font-medium text-ink">{v}</dd>
              </div>
            ))}
          </dl>

          {can(PERMS.SURVEYS_TARGETING) && (
            <section>
              <h3 className="mb-2 text-[15px] font-semibold">Qualifications</h3>
              {d.loading ? (
                <Skeleton className="h-20" />
              ) : (d.data?.quals.length || 0) === 0 ? (
                <p className="rounded-2xl bg-fill px-4 py-3 text-[14px] text-ink-3">No pre-screen qualifications.</p>
              ) : (
                <ul className="space-y-2">
                  {d.data!.quals.map((qq: any, idx: number) => {
                    const ansCount = Array.isArray(qq.options)
                      ? qq.options.length
                      : Array.isArray(qq.AnswerCodes)
                        ? qq.AnswerCodes.length
                        : 0;
                    return (
                      <li key={qq.QuestionID || qq.questionId || idx} className="flex items-center justify-between gap-3 rounded-2xl bg-fill px-4 py-3">
                        <span className="text-[14px] font-medium">
                          {qq.question || `Question ${qq.QuestionID}`}
                        </span>
                        <span className="flex shrink-0 items-center gap-2 text-[12px] text-ink-3">
                          <Badge tone="gray">{qq.category || qq.QuestionType || "Targeting"}</Badge>
                          {ansCount} {ansCount === 1 ? "option" : "options"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {can(PERMS.SURVEYS_QUOTAS) && (
            <section>
              <h3 className="mb-2 text-[15px] font-semibold">Quotas</h3>
              {d.loading ? (
                <Skeleton className="h-12" />
              ) : (d.data?.quotas.length || 0) === 0 ? (
                <p className="rounded-2xl bg-fill px-4 py-3 text-[14px] text-ink-3">Open sample — no quota groups defined.</p>
              ) : (
                <pre className="max-h-48 overflow-auto rounded-2xl bg-fill p-4 text-[12px]">{JSON.stringify(d.data!.quotas, null, 2)}</pre>
              )}
            </section>
          )}

          {!isVendor && s.liveUrl && (
            <section>
              <h3 className="mb-2 text-[15px] font-semibold">Client live URL</h3>
              <p className="mb-2 break-all rounded-xl bg-fill px-3 py-2 font-mono text-[12px] text-ink-2">{s.liveUrl}</p>
              <CopyButton text={s.liveUrl} />
            </section>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ───────────── My studies ───────────── */
function MyStudies({ q, onNew }: { q: ReturnType<typeof useQuery<Project[]>>; onNew: () => void }) {
  const { can, user } = usePermissions();
  const isVendor = isVendorAccount(user);
  const { toast, confirm } = useFeedback();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string | number>>(new Set());
  const [assign, setAssign] = useState<NSurvey[]>([]);
  const [cloneOf, setCloneOf] = useState<Project | null>(null);
  const [editStudy, setEditStudy] = useState<Project | null>(null);
  const [detailStudy, setDetailStudy] = useState<Project | null>(null);

  // Load allotments count for each study and refresh in real time
  const allots = useQuery(async () => (await api.get<{ data: any[] }>("/vendor/allotments")).data || [], []);

  useRealtime(["smr_projects", "smr_vendor_allotments", "smr_leads"], () => {
    allots.reload();
  });

  const rows = useMemo(() => {
    const t = search.toLowerCase();
    return (q.data || []).filter((p) => !t || [p.project_name, p.project_id, p.client_name, p.client_id].some(value => String(value ?? "").toLowerCase().includes(t)));
  }, [q.data, search]);

  if (q.error && !q.data) return <ErrorState message={q.error} onRetry={q.reset} />;

  const asSurvey = (p: Project): NSurvey => ({
    id: p.project_id,
    name: p.project_name,
    client: p.client_name,
    clientId: p.client_id,
    cpi: num(p.cpi),
    loi: num(p.loi),
    ir: num(p.ir),
    target: num(p.target_completes),
    status: p.status,
    country: "—",
    language: "—",
    device: "—",
    type: "—",
    cloned: false,
  });

  const remove = async (p: Project) => {
    if (!(await confirm({ title: `Delete "${p.project_name}"?`, message: "This permanently removes the study and its allotments.", confirmLabel: "Delete", danger: true }))) return;
    try {
      await api.del(`/manage/projects/${p.id}`);
      toast("Study deleted");
      q.reload();
      allots.reload();
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  const cols: Column<Project>[] = [
    {
      key: "project_name",
      header: "Study",
      primary: true,
      render: (p) => (
        <div className="min-w-0">
          <p className="max-w-[260px] truncate font-semibold">{p.project_name}</p>
          <p className="font-mono text-[12px] text-ink-3">{p.project_id}</p>
        </div>
      ),
    },
    {
      key: "client_name",
      header: "Client",
      render: (p) => (
        <span className={cn("text-ink-2", isVendor && "font-semibold text-accent")}>
          {isVendor ? "VMH GROUP" : (p.client_name || "Direct")}
          {!isVendor && p.client_id != null && <span className="block font-mono text-[12px] text-ink-3">Client ID {p.client_id}</span>}
        </span>
      ),
    },
    {
      key: "cpi",
      header: isVendor ? "Payout" : "CPI",
      align: "right",
      sortValue: (p) => num(p.cpi),
      render: (p) => <span className="font-semibold">{money(p.cpi)}</span>,
    },
    { key: "loi", header: "LOI", align: "right", render: (p) => `${p.loi} min` },
    { key: "ir", header: "IR", align: "right", render: (p) => `${p.ir}%` },
    { key: "target_completes", header: "Target", align: "right", render: (p) => num(p.target_completes).toLocaleString() },
    {
      key: "clicks_completes",
      header: "Clicks / Comp",
      align: "right",
      sortValue: (p) => num(p.total_clicks),
      render: (p) => (
        <div className="text-right">
          <span className="tabular font-medium text-[13px] text-ink">{num(p.total_clicks)}</span>
          <span className="text-ink-3 text-[12px]"> / </span>
          <span className={num(p.total_completes) > 0 ? "font-semibold text-green tabular text-[13px]" : "text-ink-3 tabular text-[13px]"}>
            {num(p.total_completes)}
          </span>
        </div>
      ),
    },
    {
      key: "auto_pause_clicks",
      header: "Auto-Pause",
      align: "right",
      render: (p) => {
        const limit = num(p.auto_pause_clicks, 50);
        const clicks = num(p.total_clicks);
        const comp = num(p.total_completes);
        const isPausedByCap = p.status === "Pause" && limit > 0 && clicks >= limit && comp === 0;

        return (
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono ${
              isPausedByCap
                ? "bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold border border-amber-200 dark:border-amber-800/60"
                : "bg-fill text-ink-2"
            }`}
            title={isPausedByCap ? `Auto-paused: reached ${clicks} clicks without a complete (limit: ${limit})` : `Auto-pauses at ${limit} clicks if 0 completes`}
          >
            {isPausedByCap ? "Auto-Paused" : `${limit} clk limit`}
          </span>
        );
      },
    },
    { key: "status", header: "Status", render: (p) => <StatusBadge status={p.status} /> },
    {
      key: "allotments",
      header: "Partners",
      render: (p) => {
        const count = (allots.data || []).filter((a: any) => a.project_id === p.project_id).length;
        return (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setDetailStudy(p);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-fill hover:bg-fill-hover text-ink-2 transition cursor-pointer"
            title="View & manage assigned supply partners"
          >
            <Users size={12} className="text-ink-3" />
            <span>{count > 0 ? `${count} partner${count > 1 ? "s" : ""}` : "Assign"}</span>
          </button>
        );
      },
    },
    {
      key: "act",
      header: "",
      align: "right",
      render: (p) => (
        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          {can(PERMS.SURVEYS_ASSIGN) && (
            <Button
              size="sm"
              variant="tinted"
              icon={<Share2 size={13} />}
              onClick={() => setAssign([asSurvey(p)])}
              title="Assign to supply partners"
            >
              Assign
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={<Pencil size={13} />}
            onClick={() => setEditStudy(p)}
            aria-label="Edit study"
            title="Edit study"
          />
          {can(PERMS.SURVEYS_CLONE) && (
            <Button
              size="sm"
              variant="secondary"
              icon={<Copy size={13} />}
              onClick={() => setCloneOf(p)}
              aria-label="Duplicate"
              title="Duplicate study"
            />
          )}
          {can(PERMS.SURVEYS_CREATE) && (
            <Button
              size="sm"
              variant="dangerSoft"
              icon={<Trash2 size={13} />}
              onClick={() => remove(p)}
              aria-label="Delete"
              title="Delete study"
            />
          )}
        </div>
      ),
    },
  ];

  return (
    <div className={cn(selected.size > 0 && "pb-16")}>
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(p) => p.id}
        loading={q.loading}
        pageSize={100}
        selectable={can(PERMS.SURVEYS_ASSIGN)}
        selected={selected}
        onSelectedChange={setSelected}
        onRowClick={(p) => setDetailStudy(p)}
        toolbar={
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <SearchInput value={search} onChange={setSearch} placeholder="Search your studies" className="w-full sm:max-w-sm" />
            <span className="inline-flex w-fit items-center rounded-full bg-fill px-2.5 py-1 text-[12px] font-medium text-ink-3 tabular">
              {rows.length.toLocaleString()} {rows.length === 1 ? "study" : "studies"}
            </span>
          </div>
        }
        empty={
          <EmptyState
            title="No studies yet"
            message="Create a study or duplicate one from the marketplace."
            action={can(PERMS.SURVEYS_CREATE) ? <Button onClick={onNew}>New study</Button> : undefined}
          />
        }
      />

      {/* Responsive Animated Floating Bulk Assign Bar for My Studies (portaled to body so viewport-fixed) */}
      {can(PERMS.SURVEYS_ASSIGN) &&
        selected.size > 0 &&
        assign.length === 0 &&
        !cloneOf &&
        !editStudy &&
        !detailStudy &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="anim-float-bar pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center px-3 sm:px-4 lg:bottom-6 lg:pl-[264px]">
            <div className="glass pointer-events-auto flex w-full max-w-md flex-wrap items-center justify-between gap-2 rounded-2xl border border-line/90 px-3.5 py-2.5 shadow-[var(--shadow-lg)] transition-all duration-200 sm:w-auto sm:max-w-none sm:flex-nowrap sm:justify-center sm:gap-2.5 sm:rounded-full sm:py-2 sm:pl-4 sm:pr-2">
              <span className="inline-flex items-center gap-2 text-[13px] sm:text-[14px] font-semibold text-ink tabular">
                <span className="h-2 w-2 rounded-full bg-accent animate-pulse" />
                {selected.size} selected
              </span>
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                {selected.size < rows.length && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="!rounded-full press"
                    onClick={() => setSelected(new Set(rows.map((r) => r.id)))}
                  >
                    Select all {rows.length}
                  </Button>
                )}
                <Button size="sm" variant="ghost" className="!rounded-full press" onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
                <Button
                  size="sm"
                  className="!rounded-full press"
                  icon={<Share2 size={14} />}
                  onClick={() => setAssign((q.data || []).filter((p) => selected.has(p.id)).map(asSurvey))}
                >
                  Bulk assign ({selected.size})
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Assign Modal */}
      <AssignModal
        surveys={assign}
        onClose={() => setAssign([])}
        onDone={() => {
          setSelected(new Set());
          allots.reload();
          q.reload();
        }}
      />

      {/* Duplicate Study Modal */}
      <StudyForm
        open={!!cloneOf}
        base={cloneOf || undefined}
        duplicate
        onClose={() => setCloneOf(null)}
        onSaved={() => {
          q.reload();
          allots.reload();
        }}
      />

      {/* Edit Study Modal */}
      <StudyForm
        open={!!editStudy}
        base={editStudy || undefined}
        edit
        onClose={() => setEditStudy(null)}
        onSaved={() => {
          q.reload();
          allots.reload();
        }}
      />

      {/* Study Details & Allotted Supply Partners Drawer */}
      <StudyDetailDrawer
        study={detailStudy}
        onClose={() => setDetailStudy(null)}
        onAssign={(p) => setAssign([asSurvey(p)])}
        onEdit={(p) => setEditStudy(p)}
        onReload={() => {
          q.reload();
          allots.reload();
        }}
      />
    </div>
  );
}

/* ───────────── Study Detail & Allotments Drawer ───────────── */
function StudyDetailDrawer({
  study,
  onClose,
  onAssign,
  onEdit,
  onReload,
}: {
  study: Project | null;
  onClose: () => void;
  onAssign: (p: Project) => void;
  onEdit: (p: Project) => void;
  onReload: () => void;
}) {
  const { can, user } = usePermissions();
  const isVendor = isVendorAccount(user);
  const { toast, confirm } = useFeedback();
  const [editAllot, setEditAllot] = useState<any | null>(null);

  const allotmentsQuery = useQuery(async () => {
    if (!study) return [];
    const res = await api.get<{ data: any[] }>("/vendor/allotments");
    const all = res.data || [];
    const selected = all.filter((a) => a.project_id === study.project_id);
    if (!selected.length) return [];
    const { data: leads } = await api.get<{ data: Lead[] }>("/leads", { history: true });
    return selected.map(a => ({ ...a, complete_count: deliveredCount(a, leads) }));
  }, [study?.project_id]);

  useRealtime(["smr_vendor_allotments", "smr_leads"], () => {
    allotmentsQuery.reload();
  }, !!study);

  if (!study) return null;

  const removeAllot = async (a: any) => {
    if (
      !(await confirm({
        title: "Remove vendor allotment?",
        message: `${a.vendor_id} will lose access to study #${study.project_id}.`,
        confirmLabel: "Remove",
        danger: true,
      }))
    )
      return;
    try {
      await api.del("/vendor/allot", { project_id: study.project_id, vendor_id: a.vendor_id });
      toast("Vendor allotment removed");
      allotmentsQuery.reload();
      onReload();
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  const allotted = allotmentsQuery.data || [];

  return (
    <>
      <Modal
        open={!!study}
        onClose={onClose}
        drawer
        title={study.project_name}
        subtitle={`#${study.project_id} · ${isVendor ? "VMH GROUP" : (study.client_name || "Direct")}`}
        footer={
          !isVendor ? (
            <div className="flex w-full items-center justify-between gap-2">
              <Button
                variant="secondary"
                icon={<Pencil size={15} />}
                onClick={() => {
                  onEdit(study);
                  onClose();
                }}
              >
                Edit study
              </Button>
              {can(PERMS.SURVEYS_ASSIGN) && (
                <Button
                  variant="primary"
                  icon={<Share2 size={15} />}
                  onClick={() => {
                    onAssign(study);
                    onClose();
                  }}
                >
                  Assign to vendor
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        <div className="space-y-6">
          {/* Key study metrics */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-2xl bg-fill p-3.5">
              <p className="text-[11px] font-medium text-ink-3">CPI</p>
              <p className="mt-0.5 text-[18px] font-bold text-accent tabular">{money(study.cpi)}</p>
            </div>
            <div className="rounded-2xl bg-fill p-3.5">
              <p className="text-[11px] font-medium text-ink-3">LOI</p>
              <p className="mt-0.5 text-[18px] font-bold tabular">{study.loi} min</p>
            </div>
            <div className="rounded-2xl bg-fill p-3.5">
              <p className="text-[11px] font-medium text-ink-3">IR</p>
              <p className="mt-0.5 text-[18px] font-bold tabular">{study.ir}%</p>
            </div>
            <div className="rounded-2xl bg-fill p-3.5">
              <p className="text-[11px] font-medium text-ink-3">Target</p>
              <p className="mt-0.5 text-[18px] font-bold tabular">{num(study.target_completes).toLocaleString()}</p>
            </div>
          </div>

          {/* Status and Client info */}
          <div className="rounded-2xl border border-line p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-ink-3">Client</span>
              <span className={cn("font-semibold text-ink", isVendor && "text-accent")}>
                {isVendor ? "VMH GROUP" : (study.client_name || "Direct")}
              </span>
            </div>
            {!isVendor && study.client_id != null && (
              <div className="flex items-center justify-between">
                <span className="text-ink-3">Client ID</span>
                <span className="font-mono">{study.client_id}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-ink-3">Status</span>
              <StatusBadge status={study.status} />
            </div>
            {!isVendor && study.live_url && (
              <div className="pt-2 border-t border-line/60">
                <span className="text-ink-3 block mb-1">Live Survey URL</span>
                <p className="font-mono text-[11px] text-ink-2 break-all bg-fill p-2 rounded-lg">
                  {study.live_url}
                </p>
              </div>
            )}
          </div>

          {/* Assigned Supply Partners / Vendors or Vendor Tracking Link */}
          {isVendor ? (
            <div>
              <h3 className="text-[15px] font-semibold text-ink mb-1">Your Tracking Link</h3>
              <p className="text-[12px] text-ink-3 mb-3">Share this link with your respondents</p>
              <div className="rounded-2xl border border-line bg-surface p-4 space-y-3">
                <p className="font-mono text-[11.5px] text-ink-2 break-all bg-fill p-2.5 rounded-xl select-all">
                  {`${getPublicOrigin()}/#/prescreener?pid=${study.project_id}&vid=${user?.vendor_code || user?.username || "VND"}&uid=[YOUR_UID]`}
                </p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Copy size={13} />}
                    onClick={() => {
                      const origin = getPublicOrigin();
                      navigator.clipboard?.writeText?.(
                        `${origin}/#/prescreener?pid=${study.project_id}&vid=${user?.vendor_code || user?.username || "VND"}&uid=[YOUR_UID]`
                      );
                      toast("Tracking link copied!", "success");
                    }}
                  >
                    Copy Link
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<ExternalLink size={13} />}
                    onClick={() => {
                      const origin = typeof window !== "undefined" ? window.location.origin : "https://api.vmhgroupsmr.com";
                      window.open(
                        `${origin}/#/prescreener?pid=${study.project_id}&vid=${user?.vendor_code || user?.username || "VND"}&uid=TEST_${Date.now()}`,
                        "_blank"
                      );
                    }}
                  >
                    Test Link
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div>
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h3 className="text-[15px] font-semibold text-ink">Assigned Supply Partners</h3>
                  <p className="text-[12px] text-ink-3">Vendors with live tracking access to this study</p>
                </div>
                <Button
                  size="sm"
                  variant="tinted"
                  icon={<Plus size={13} />}
                  onClick={() => {
                    onAssign(study);
                    onClose();
                  }}
                >
                  Assign vendor
                </Button>
              </div>

            {allotmentsQuery.loading ? (
              <div className="space-y-2">
                <Skeleton className="h-16 w-full rounded-2xl" />
                <Skeleton className="h-16 w-full rounded-2xl" />
              </div>
            ) : allotted.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-line p-6 text-center">
                <Users className="mx-auto h-8 w-8 text-ink-4 mb-2" />
                <p className="text-sm font-semibold text-ink">No vendors assigned yet</p>
                <p className="mt-1 text-xs text-ink-3 max-w-xs mx-auto">
                  Assign this study to supply partners to generate unique tracking entry links.
                </p>
                <Button
                  size="sm"
                  className="mt-4"
                  icon={<Share2 size={14} />}
                  onClick={() => {
                    onAssign(study);
                    onClose();
                  }}
                >
                  Assign first vendor
                </Button>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {allotted.map((a: any) => (
                  <li key={a.id || a.vendor_id} className="rounded-2xl border border-line bg-surface p-3.5 shadow-xs">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="min-w-0">
                        <span className="font-mono text-[13px] font-semibold text-ink">{a.vendor_id}</span>
                        {a.vendor_name && a.vendor_name !== a.vendor_id && (
                          <span className="ml-2 text-xs text-ink-3 truncate">({a.vendor_name})</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Badge tone={a.status === "Active" ? "green" : "gray"}>{a.status || "Active"}</Badge>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Pencil size={12} />}
                          onClick={() => setEditAllot(a)}
                          title="Edit vendor CPI / quota"
                        />
                        <Button
                          size="sm"
                          variant="dangerSoft"
                          icon={<Trash2 size={12} />}
                          onClick={() => removeAllot(a)}
                          title="Remove vendor"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs text-ink-3 mb-2 tabular">
                      <span>Vendor CPI: <strong className="text-ink font-semibold">{money(a.vendor_cpi)}</strong></span>
                      <span>Quota: <strong className="text-ink font-semibold">{a.complete_count || 0}/{a.quota_limit}</strong></span>
                    </div>

                    <div className="flex items-center gap-2 pt-2 border-t border-line/60">
                      <p className="flex-1 truncate font-mono text-[11px] text-ink-3 bg-fill px-2 py-1 rounded">
                        {a.entry_link}
                      </p>
                      <CopyButton text={a.entry_link} label="Copy link" />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        </div>
      </Modal>

      <EditAllotmentModal
        allotment={editAllot}
        onClose={() => setEditAllot(null)}
        onSaved={() => {
          allotmentsQuery.reload();
          onReload();
        }}
      />
    </>
  );
}

/* ───────────── Create / duplicate / edit form ───────────── */
function StudyForm({
  open,
  onClose,
  onSaved,
  base,
  duplicate,
  edit,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  base?: Project | NSurvey;
  duplicate?: boolean;
  edit?: boolean;
}) {
  const { toast } = useFeedback();
  const clients = useQuery(async () => (await api.get<{ data: Client[] }>("/clients")).data || [], []);
  const blank = {
    name: "",
    client_id: "",
    cpi: "1.50",
    loi: "10",
    ir: "70",
    target: "500",
    live_url: "",
    auto_pause: "50",
    country: "United States",
    status: "Live",
  };
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);

  // reset whenever the dialog opens
  useEffect(() => {
    if (open) {
      if (base) {
        const isProject = "project_name" in base;
        const name = isProject ? (base as Project).project_name : (base as NSurvey).name;
        const cpi = isProject ? String((base as Project).cpi) : String((base as NSurvey).cpi);
        const loi = isProject ? String((base as Project).loi) : String((base as NSurvey).loi);
        const ir = isProject ? String((base as Project).ir) : String((base as NSurvey).ir);
        const target = isProject
          ? String((base as Project).target_completes)
          : String((base as NSurvey).target || 500);
        const liveUrl = isProject
          ? (base as Project).live_url || ""
          : (base as NSurvey).liveUrl || entryLink((base as NSurvey).id);
        const baseClientName = isProject ? (base as Project).client_name : (base as NSurvey).client;
        const matchedClient =
          (clients.data || []).find(
            (c) =>
              (isProject && (base as Project).client_id && Number(c.id) === Number((base as Project).client_id)) ||
              (baseClientName && c.client_name?.toLowerCase() === baseClientName.toLowerCase()),
          ) || null;
        const clientId = isProject
          ? String((base as Project).client_id || matchedClient?.id || "")
          : String((base as NSurvey).clientId || matchedClient?.id || "");
        const status = isProject ? (base as Project).status || "Live" : (base as NSurvey).status || "Live";

        setF({
          name: edit ? name : duplicate ? `${name} (Clone)` : name,
          client_id: clientId,
          cpi,
          loi,
          ir,
          target,
          live_url: liveUrl,
          auto_pause: isProject ? String((base as Project).auto_pause_clicks || 50) : "50",
          country: "United States",
          status,
        });
      } else {
        setF(blank);
      }
    }
  }, [open, edit, duplicate, base]);

  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value }));

  const save = async () => {
    if (!f.name.trim()) return toast("Give the study a name.", "error");
    if (num(f.cpi) <= 0 || num(f.target) <= 0) return toast("CPI and target must be above zero.", "error");
    const client = (clients.data || []).find((c) => String(c.id) === f.client_id);
    const isProject = base && "project_name" in base;
    const baseId = isProject ? (base as Project).id : undefined;
    const baseProjectId = isProject ? (base as Project).project_id : (base as NSurvey)?.id;
    const fallbackClientName = base
      ? (isProject ? (base as Project).client_name : (base as NSurvey).client)
      : undefined;

    const body: any = {
      project_name: f.name.trim(),
      target_name: f.name.trim(),
      client_id: client?.id ?? (f.client_id ? Number(f.client_id) : undefined),
      client_name: client?.client_name || fallbackClientName,
      cpi: num(f.cpi),
      cost_per_complete: num(f.cpi),
      loi: num(f.loi),
      ir: num(f.ir),
      target_completes: num(f.target),
      max_limit: num(f.target),
      live_url: f.live_url.trim(),
      auto_pause_clicks: num(f.auto_pause),
      country: f.country,
      status: f.status || "Live",
    };

    if (edit && baseId) {
      body.id = baseId;
      body.project_id = baseProjectId;
    } else if (duplicate) {
      body.source_project_id = baseProjectId;
    }

    setBusy(true);
    try {
      const change = edit && baseProjectId && base?.status !== body.status;
      const ref = change ? await publicStudyId(String(baseProjectId)) : "";
      if (ref && body.status !== "Live") await setStudyStatus(ref, body.status);
      await api.post(duplicate ? "/manage/projects/duplicate" : "/manage/projects", body);
      if (ref && body.status === "Live") await setStudyStatus(ref, "Live");
      toast(edit ? "Study updated successfully" : duplicate ? "Study duplicated" : "Study created");
      onSaved();
      onClose();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={edit ? "Edit study" : duplicate ? "Duplicate study" : "New study"}
      subtitle={
        edit
          ? `Update parameters and client live survey URL for #${(base as any)?.project_id || ""}`
          : "Set commercial terms and the client's live survey URL."
      }
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={save}>
            {edit ? "Save changes" : duplicate ? "Duplicate" : "Create study"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Study name" className="sm:col-span-2">
          <Input value={f.name} onChange={set("name")} placeholder="e.g. US Consumers – Beverages" />
        </Field>
        <Field label="Client">
          <Select value={f.client_id} onChange={set("client_id")}>
            <option value="">Select a client</option>
            {(clients.data || []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.client_name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Status">
          <Select value={f.status} onChange={set("status")}>
            <option value="Live">Live</option>
            <option value="Pause">Pause</option>
            <option value="Draft">Draft</option>
            <option value="Closed">Closed</option>
          </Select>
        </Field>
        <Field label="Country">
          <Input value={f.country} onChange={set("country")} />
        </Field>
        <Field label="CPI ($)">
          <Input type="number" step="0.01" min="0" value={f.cpi} onChange={set("cpi")} />
        </Field>
        <Field label="Target completes">
          <Input type="number" min="1" value={f.target} onChange={set("target")} />
        </Field>
        <Field label="LOI (min)">
          <Input type="number" min="1" value={f.loi} onChange={set("loi")} />
        </Field>
        <Field label="IR (%)">
          <Input type="number" min="1" max="100" value={f.ir} onChange={set("ir")} />
        </Field>
        <Field
          label="Auto-pause click threshold"
          hint="Automatically pauses study if this many clicks arrive with 0 completes (e.g. 50, 30, 10). Set 0 to disable."
        >
          <Input type="number" min="0" value={f.auto_pause} onChange={set("auto_pause")} placeholder="50" />
        </Field>
        <Field label="Client live URL" className="sm:col-span-2" hint="Use [RESPONDENT_ID] where the vendor UID should be injected">
          <Input value={f.live_url} onChange={set("live_url")} placeholder="https://client.com/start?uid=[RESPONDENT_ID]" />
        </Field>
      </div>
    </Modal>
  );
}
