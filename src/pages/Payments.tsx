import { canSettle, voucherOwner, sessionVendor } from "../lib/settlement";
import { useEffect, useMemo, useState } from "react";
import { Check, Download, Plus, Receipt, Trash2, X } from "lucide-react";
import { api, isVendorAccount, type Payment, type Project, type Vendor } from "../lib/api";
import { useQuery } from "../lib/useQuery";
import { useRealtime } from "../lib/useRealtime";
import { fetchVendorOptions } from "../lib/data";
import { exportCSV, formatDate, money, num } from "../lib/utils";
import {
  Badge,
  Button,
  Card,
  CountUp,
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
  StatusBadge,
  Textarea,
  type Column,
} from "../components/ui";
import { useFeedback } from "../components/feedback";
import { PERMS, usePermissions } from "../lib/permissions";
import { Donut, Legend } from "../components/charts";

interface PaymentsRes {
  data: Payment[];
  summary?: {
    total_payout: string;
    total_paid: string;
    total_pending: string;
    total_rejected: string;
    count_paid: number;
    count_pending: number;
    count_rejected: number;
  };
}

interface AccruedVendorBalance {
  vendorCode: string;
  vendorName: string;
  completes: number;
  earned: number;
  vouchered: number;
  unbilled: number;
}

const normKey = (v?: string | number | null) => String(v ?? "").toLowerCase().trim();

export function Payments() {
  const { can, user } = usePermissions();
  const { toast, confirm } = useFeedback();
  const isVendor = isVendorAccount(user) || !!user?.role_name?.toLowerCase().includes("vendor");

  const q = useQuery(() => api.get<PaymentsRes>("/payments"), [], { poll: 30000 });
  const vendorsQuery = useQuery(async () => (await api.get<{ data: Vendor[] }>("/manage/vendors")).data || [], []);
  const unifiedVendorsQuery = useQuery(
    async () => (await api.get<{ data: { vendors: any[] } }>("/reports/unified")).data?.vendors || [],
    [],
    { poll: 30000 },
  );

  useRealtime(["smr_payments", "smr_vendors", "smr_leads", "smr_vendor_allotments"], () => {
    q.reload();
    vendorsQuery.reload();
    unifiedVendorsQuery.reload();
  });

  const [filter, setFilter] = useState("all");
  const [vendorFilter, setVendorFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [reviewSearch, setReviewSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [prefill, setPrefill] = useState<{ vendor: string; amount: string; remarks: string } | null>(null);

  const registeredVendors = vendorsQuery.data || [];

  const matchedVendor = isVendor ? sessionVendor(user, registeredVendors) : null;
  const owner = (p: Payment) => voucherOwner(p, registeredVendors);
  const selectedCode = isVendor ? normKey(matchedVendor?.vendor_code || matchedVendor?.vendor_id)
    : vendorFilter === "all" ? null : normKey(vendorFilter);
  const vendorScopedList = useMemo(() => (q.data?.data || []).filter(p => {
    const code = voucherOwner(p, registeredVendors);
    return !!code && (selectedCode === null || code === selectedCode);
  }), [q.data, registeredVendors, selectedCode]);
  const unmatched = isVendor ? [] : (q.data?.data || []).filter(p => !owner(p))
    .sort((a, b) => num(b.amount) - num(a.amount));
  const reviewTotal = (status: string) => unmatched.filter(p => normKey(p.status) === status)
    .reduce((sum, p) => sum + num(p.amount ?? p.payout_amount), 0);

  // Compute live earned/accrued balances from real-time completed leads & allotments
  const accruedBalances = useMemo<AccruedVendorBalance[]>(() => {
    const uni = unifiedVendorsQuery.data || [];
    if (uni.length === 0) return [];
    const amt = (p: Payment) => num(p.amount ?? p.payout_amount);
    const activeVouchers = vendorScopedList.filter(p => ["paid", "pending"].includes(normKey(p.status)) && amt(p) > 0);

    return uni
      .map((v: any) => {
        const code = String(v.vendor_code || v.vendor_id || v.id || "").trim();
        const name = String(v.vendor_name || v.name || code).trim();
        const earned = Number(num(v.total_payout).toFixed(2));
        const completes = num(v.total_completes) - num(v.missing_vendor_rate);
        if (selectedCode !== null && normKey(code) !== selectedCode) return null;
        const vouchered = activeVouchers
          .filter(p => voucherOwner(p, registeredVendors) === normKey(code))
          .reduce((s, p) => s + amt(p), 0);
        const unbilled = Math.max(0, Number((earned - vouchered).toFixed(2)));
        if (unbilled <= 0) return null;

        return {
          vendorCode: code,
          vendorName: name,
          completes,
          earned,
          vouchered: Number(vouchered.toFixed(2)),
          unbilled,
        };
      })
      .filter((x): x is AccruedVendorBalance => x !== null && x.unbilled > 0);
  }, [unifiedVendorsQuery.data, vendorScopedList, registeredVendors, selectedCode]);

  // Recompute KPI totals and chart counts strictly from scoped vouchers + live accrued completes
  const summary = useMemo(() => {
    const amt = (p: Payment) => num(p.amount ?? p.payout_amount);
    const paidRows = vendorScopedList.filter((p) => normKey(p.status) === "paid");
    const pendingRows = vendorScopedList.filter((p) => normKey(p.status) === "pending" && amt(p) > 0);
    const rejectedRows = vendorScopedList.filter((p) => normKey(p.status) === "rejected");
    const totalPaid = paidRows.reduce((s, p) => s + amt(p), 0);
    const totalPendingVouchers = pendingRows.reduce((s, p) => s + amt(p), 0);
    const totalUnbilled = accruedBalances.reduce((s, b) => s + b.unbilled, 0);
    const totalPending = Number((totalPendingVouchers + totalUnbilled).toFixed(2));
    const totalRejected = rejectedRows.reduce((s, p) => s + amt(p), 0);
    return {
      totalPayout: Number((totalPaid + totalPending).toFixed(2)),
      totalPaid: Number(totalPaid.toFixed(2)),
      totalPending,
      totalPendingVouchers: Number(totalPendingVouchers.toFixed(2)),
      totalUnbilled: Number(totalUnbilled.toFixed(2)),
      totalRejected: Number(totalRejected.toFixed(2)),
      countPaid: paidRows.length,
      countPending: pendingRows.length + accruedBalances.length,
      countRejected: rejectedRows.length,
    };
  }, [vendorScopedList, accruedBalances]);

  const rows = useMemo(() => {
    const t = search.toLowerCase();
    return vendorScopedList.filter(
      (p) =>
        (filter === "all" || normKey(p.status) === normKey(filter)) &&
        (!t || JSON.stringify([p.vendor_name, p.vendor_id, p.vendor_code, p.project_name, p.invoice_code, p.remarks]).toLowerCase().includes(t)),
    );
  }, [vendorScopedList, filter, search]);

  const issue = q.error || vendorsQuery.error || unifiedVendorsQuery.error;
  if (issue) return <ErrorState message={issue} onRetry={() => { q.reset(); vendorsQuery.reset(); unifiedVendorsQuery.reset(); }} />;
  if (!q.data || !vendorsQuery.data || !unifiedVendorsQuery.data) return <p role="status">Checking vouchers and completed studies…</p>;
  if (isVendor && !selectedCode) return <p role="status">We could not match your vendor account. Please contact VMH GROUP.</p>;

  const unsettled = (unifiedVendorsQuery.data || []).filter(v => selectedCode === null || normKey(v.vendor_code) === selectedCode)
    .reduce((n, v) => n + num(v.missing_vendor_rate), 0);
  const setStatus = async (p: Payment, status: string) => {
    try {
      if (isVendor || !owner(p) || (status === "Paid" && !canSettle(p))) return;
      if (!(await confirm({ title: status === "Paid" ? "Mark this voucher paid?" : "Reject this voucher?",
        message: [p.invoice_code, p.vendor_name, money(p.amount), status === "Paid" ? "Confirm that payment has already been sent." : ""].join(" · "),
        confirmLabel: status === "Paid" ? "Mark paid" : "Reject" }))) return;
      await api.post("/payments/update-status", { id: p.id, status, voucher: p });
      toast(`Marked as ${status}`);
      q.reload();
    } catch (e: any) {
      toast(e.message, "error");
    }
  };
  const remove = async (p: Payment) => {
    if (!(await confirm({ title: "Delete this voucher?", message: "The payment record is permanently removed.", confirmLabel: "Delete", danger: true }))) return;
    try {
      await api.post("/payments/delete", { id: p.id, source: p.payment_source });
      toast("Voucher deleted");
      q.reload();
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  const resolveVendorLabel = (p: Payment) => {
    const matched = registeredVendors.find(v => normKey(v.vendor_code || v.vendor_id) === owner(p));
    if (matched) {
      const name = matched.vendor_name || matched.name || "";
      const code = matched.vendor_code || matched.vendor_id || "";
      return name && code && name !== code ? `${name} (${code})` : name || code;
    }
    return [p.vendor_name, p.vendor_code || p.vendor_id].filter(Boolean).join(" · ") || "—";
  };

  const amount = (p: Payment) => num(p.amount ?? p.payout_amount);
  const cols: Column<Payment>[] = [
    { key: "id", header: "Voucher", primary: true, render: (p) => <span className="font-mono text-[13px] font-semibold">{p.invoice_code || `PAY-${String(p.id).padStart(4, "0")}`}</span> },
    { key: "vendor", header: "Vendor", render: (p) => resolveVendorLabel(p) },
    { key: "project", header: "Study", render: (p) => <span className="block max-w-[200px] truncate">{isVendor ? "VMH Research Study" : p.project_name || p.project_id || "—"}</span> },
    { key: "amount", header: "Amount", align: "right", sortValue: amount, render: (p) => <span className="font-semibold tabular-nums">{money(amount(p))}</span> },
    { key: "status", header: "Status", render: (p) => <StatusBadge status={p.status} /> },
    { key: "created_at", header: "Created", hideMobile: true, render: (p) => <span className="text-ink-3">{formatDate(p.created_at, false)}</span> },
    {
      key: "act",
      header: "",
      align: "right",
      render: (p) => (
        <div className="flex justify-end gap-1.5">
          {!isVendor && can(PERMS.PAYMENTS_APPROVE) && p.vendor_id && canSettle(p) && <Button size="sm" variant="tinted" icon={<Check size={14} />} onClick={() => setStatus(p, "Paid")}>Settle</Button>}
          {!isVendor && can(PERMS.PAYMENTS_APPROVE) && p.vendor_id && p.payment_source === "supabase" && p.status === "Pending" && <Button size="sm" variant="secondary" aria-label="Reject" icon={<X size={14} />} onClick={() => setStatus(p, "Rejected")} />}
          {!isVendor && p.payment_source === "supabase" && p.status !== "Paid" && can(PERMS.PAYMENTS_DELETE) && <Button size="sm" variant="dangerSoft" aria-label="Delete" icon={<Trash2 size={14} />} onClick={() => remove(p)} />}
        </div>
      ),
    },
  ];

  const isLoading = q.loading || (vendorsQuery.loading && !vendorsQuery.data);

  return (
    <div>
      <PageHeader
        title="Payments"
        subtitle={isVendor ? "Your payout vouchers and settlement status." : "Vendor payouts, vouchers and settlement status."}
        actions={
          <>
            {can(PERMS.PAYMENTS_EXPORT) && (
              <Button
                variant="secondary"
                icon={<Download size={15} />}
                onClick={() =>
                  exportCSV(
                    "vendor-payments",
                    ["Voucher", "Vendor", "Study", "Amount", "Status", "Method", "Remarks", "Created"],
                    rows.map((p) => [p.invoice_code || `PAY-${p.id}`, resolveVendorLabel(p), isVendor ? "VMH Research Study" : p.project_name || p.project_id, amount(p), p.status, p.payment_method, isVendor ? "" : p.remarks, p.created_at]),
                  )
                }
              >
                Export
              </Button>
            )}
            {!isVendor && can(PERMS.PAYMENTS_RECORD) && (
              <Button
                icon={<Plus size={16} />}
                onClick={() => {
                  setPrefill(null);
                  setCreating(true);
                }}
              >
                New voucher
              </Button>
            )}
          </>
        }
      />

      {unsettled > 0 && <p role="status" className="mb-3 text-sm text-orange">{unsettled} completed responses need an assigned vendor rate before they can be included in earnings.</p>}
      <div className="mb-5 grid gap-4 lg:grid-cols-3">
        <div className="stagger grid grid-cols-2 gap-3 lg:col-span-2 lg:gap-4">
          {[
            ["Total payout", summary.totalPayout, "text-ink", summary.totalUnbilled > 0 ? `Includes ${money(summary.totalUnbilled)} live accrued` : undefined],
            ["Paid", summary.totalPaid, "text-green", undefined],
            ["Pending / Due", summary.totalPending, "text-orange", summary.totalUnbilled > 0 ? `${money(summary.totalUnbilled)} unbilled from completes` : undefined],
            ["Rejected", summary.totalRejected, "text-red", undefined],
          ].map(([l, v, tone, hint]) => (
            <Card key={l as string} hover className="p-4 sm:p-5">
              <p className="text-[13px] font-medium text-ink-3">{l}</p>
              <p className={`mt-0.5 text-[26px] font-bold tracking-tight tabular-nums sm:text-[30px] ${tone}`}>
                <CountUp value={v as number} prefix="$" decimals={2} />
              </p>
              {hint && <p className="mt-1 text-[11.5px] text-ink-3">{hint}</p>}
            </Card>
          ))}
        </div>
        <Card className="anim-fade-up flex items-center justify-center gap-6 p-5" style={{ animationDelay: "150ms" }}>
          <Donut
            size={124}
            thickness={14}
            segments={[
              { label: "Paid", value: summary.totalPaid, color: "var(--green)" },
              { label: "Pending", value: summary.totalPending, color: "var(--orange)" },
              { label: "Rejected", value: summary.totalRejected, color: "var(--red)" },
            ]}
            centerValue={String(summary.countPaid)}
            centerLabel="settled"
          />
          <Legend
            items={[
              { label: "Paid", value: summary.countPaid, color: "var(--green)" },
              { label: "Pending / Due", value: summary.countPending, color: "var(--orange)" },
              { label: "Rejected", value: summary.countRejected, color: "var(--red)" },
            ]}
          />
        </Card>
      </div>

      {/* Live Accrued Payouts computed directly from real-time completes */}
      {accruedBalances.length > 0 && (
        <Card className="mb-5 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
            <div>
              <h3 className="text-[14.5px] font-semibold text-ink">Earnings awaiting a voucher</h3>
              <p className="text-[12px] text-ink-3">Assigned vendor CPI × eligible completes, less paid and pending vouchers.</p>
            </div>
            <Badge tone="orange">{money(summary.totalUnbilled)} due</Badge>
          </div>
          <div className="divide-y divide-line">
            {accruedBalances.map((b) => (
              <div key={b.vendorCode} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-ink">
                    {b.vendorName} <span className="font-mono text-[12px] font-normal text-ink-3">({b.vendorCode})</span>
                  </p>
                  <p className="text-[12px] text-ink-3 tabular">
                    {b.completes} complete{b.completes === 1 ? "" : "s"} · Total earned {money(b.earned)} · Vouchered {money(b.vouchered)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[15px] font-bold text-orange tabular">{money(b.unbilled)}</span>
                  {!isVendor && can(PERMS.PAYMENTS_RECORD) && (
                    <Button
                      size="sm"
                      variant="tinted"
                      icon={<Receipt size={14} />}
                      onClick={() => {
                        setPrefill({
                          vendor: b.vendorCode,
                          amount: b.unbilled.toFixed(2),
                          remarks: `Accrued payout for ${b.completes} live complete(s)`,
                        });
                        setCreating(true);
                      }}
                    >
                      Create voucher
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {unmatched.length > 0 && (
        <details className="mb-5 rounded-xl border border-line bg-surface p-4 text-sm">
          <summary className="cursor-pointer font-medium">Vendor review · {unmatched.length} vouchers · {money(reviewTotal("pending"))} pending · {money(reviewTotal("rejected"))} rejected</summary>
          <p className="my-3 text-ink-3">The saved vendor IDs could not be matched. These vouchers are read-only and excluded from balances.</p>
          <SearchInput value={reviewSearch} onChange={setReviewSearch} placeholder="Search by voucher or vendor ID" className="mb-3 sm:w-80" />
          <DataTable columns={cols.filter(c => c.key !== "act")} rows={unmatched.filter(p =>
            normKey([p.invoice_code, p.vendor_id, p.vendor_name].join(" ")).includes(normKey(reviewSearch)))}
            rowKey={p => p.payment_source + "-" + p.id} />
        </details>
      )}
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(p) => p.payment_source + "-" + p.id}
        loading={isLoading}
        toolbar={
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Segmented
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All" },
                { value: "Pending", label: "Pending" },
                { value: "Paid", label: "Paid" },
                { value: "Rejected", label: "Rejected" },
              ]}
            />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              {!isVendor && registeredVendors.length > 0 && (
                <Select
                  value={vendorFilter}
                  onChange={(e) => setVendorFilter(e.target.value)}
                  className="!h-10 !text-[13px] sm:w-48"
                  aria-label="Filter by vendor"
                >
                  <option value="all">All vendors ({registeredVendors.length})</option>
                  {registeredVendors.map((v) => {
                    const code = v.vendor_code || v.vendor_id || String(v.id);
                    return (
                      <option key={code} value={code}>
                        {v.vendor_name || v.name || code}
                      </option>
                    );
                  })}
                </Select>
              )}
              <SearchInput value={search} onChange={setSearch} placeholder="Search vouchers" className="sm:w-64" />
            </div>
          </div>
        }
        empty={
          <EmptyState
            title="No payment vouchers"
            message={
              isVendor
                ? "No payout vouchers have been recorded for your vendor account yet."
                : accruedBalances.length > 0
                ? "Use \"Create voucher\" above to turn unbilled live earnings into a settleable payout voucher."
                : "Create a voucher to record a payout for one of your registered vendors."
            }
            action={
              !isVendor && can(PERMS.PAYMENTS_RECORD) ? (
                <Button
                  onClick={() => {
                    setPrefill(null);
                    setCreating(true);
                  }}
                >
                  New voucher
                </Button>
              ) : undefined
            }
          />
        }
      />

      <VoucherForm
        open={creating}
        prefill={prefill}
        onClose={() => {
          setCreating(false);
          setPrefill(null);
        }}
        onSaved={() => {
          setCreating(false);
          setPrefill(null);
          q.reload();
        }}
      />
    </div>
  );
}

function VoucherForm({
  open,
  prefill,
  onClose,
  onSaved,
}: {
  open: boolean;
  prefill?: { vendor: string; amount: string; remarks: string } | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useFeedback();
  const opts = useQuery(
    async () => {
      const [v, p] = await Promise.all([fetchVendorOptions(), api.get<{ data: Project[] }>("/manage/projects").then((r) => r.data || []).catch(() => [])]);
      return { v, p };
    },
    [],
  );
  const [f, setF] = useState({ vendor: "", project: "", amount: "", status: "Pending", remarks: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      if (prefill) {
        setF({ vendor: prefill.vendor, project: "", amount: prefill.amount, status: "Pending", remarks: prefill.remarks });
      } else {
        setF({ vendor: "", project: "", amount: "", status: "Pending", remarks: "" });
      }
    }
  }, [open, prefill]);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((p) => ({ ...p, [k]: e.target.value }));

  const save = async () => {
    if (!f.vendor) return toast("Choose a vendor.", "error");
    if (num(f.amount) <= 0) return toast("Enter a valid payout amount.", "error");
    const vend = opts.data?.v.find((v) => v.code === f.vendor);
    const proj = opts.data?.p.find((p) => String(p.id) === f.project);
    setBusy(true);
    try {
      await api.post("/payments/create", {
        project_id: proj?.id ?? (f.project ? Number(f.project) : null),
        project_name: proj?.project_name || null,
        vendor_id: f.vendor,
        vendor_name: vend?.name || f.vendor,
        amount: num(f.amount),
        status: f.status,
        remarks: f.remarks || `Vendor payout${proj ? ` for ${proj.project_name}` : ""}`,
      });
      toast("Voucher recorded");
      setF({ vendor: "", project: "", amount: "", status: "Pending", remarks: "" });
      onSaved();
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
      title="New payment voucher"
      subtitle="Record a payout owed to a supply partner"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={save}>Record voucher</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Vendor">
          <Select value={f.vendor} onChange={set("vendor")}>
            <option value="">Select vendor</option>
            {(opts.data?.v || []).map((v) => (
              <option key={v.code} value={v.code}>{v.name} — {v.code}</option>
            ))}
          </Select>
        </Field>
        <Field label="Study (optional)">
          <Select value={f.project} onChange={set("project")}>
            <option value="">General payout</option>
            {(opts.data?.p || []).map((p) => (
              <option key={p.id} value={p.id}>{p.project_name}</option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount ($)">
            <Input type="number" step="0.01" min="0" value={f.amount} onChange={set("amount")} placeholder="0.00" />
          </Field>
          <Field label="Status">
            <Select value={f.status} disabled>
              <option>Pending</option>
            </Select>
          </Field>
        </div>
        <Field label="Remarks">
          <Textarea value={f.remarks} onChange={set("remarks")} placeholder="Invoice reference, bank batch, notes…" />
        </Field>
      </div>
    </Modal>
  );
}
