// All billing starts with individual outcomes. Stored quota counters and
// smr_leads.cpi (which may contain a database default) are not invoices.
type Row = Record<string, any>;
const key = (value: unknown) => String(value ?? "").trim().toLowerCase();
// Round each new assignment once, to cents. Existing assignments keep their agreed CPI.
export function assignmentCpi(clientCpi: number, sharePct: number, fixedCpi?: number) {
  const cents = fixedCpi == null ? clientCpi * sharePct : fixedCpi * 100;
  return Math.round(cents + 1e-8) / 100;
}

export const isCompleteSt = (status?: string) => ["complete", "completed", "10"].includes(key(status));
export const isTestUid = (uid: string) => /^(test|verify|sandbox|(?:demo|qa|simulate|preview)(?:$|[\W_\d]))|[\W_](test|verify|sandbox)(?:$|[\W_\d])/i.test(uid.trim());
export const invalidUid = (uid: string) => !uid.trim() || /^(?:\[.*\]|\{.*\}|%5b.*%5d|%+[^%]+%+|unknown|null|undefined|resp-online)$/i.test(uid.trim());
export const isTestLead = (r: Row) => isTestUid(String(r.uid || "")) ||
  [r.test, r.is_test, r.simulate, r.isTest].some(v => /^(1|true|yes)$/i.test(String(v))) ||
  /^(test|sandbox|simulation|preview)(?:\b|_)/i.test(String(r.reason ?? "").trim());

export function classifyOutcomes(rows: Row[]) {
  // Decide the winner before date filtering so replays cannot earn in another period.
  const seen = new Set<string>();
  return [...rows].sort((a,b) => (Date.parse(a.created_at) || Infinity) - (Date.parse(b.created_at) || Infinity)
    || Number(a.id) - Number(b.id)).map(r => {
    if (r.rejected) return { ...r, status: "Rejected", reason: "Client rejected this completion" };
    if (!isCompleteSt(r.status)) return r;
    const uid = String(r.uid ?? "").trim();
    const study = key(r.vmh_id || r.project_id);
    const id = JSON.stringify([key(r.vendor_code), study, uid]);
    const excluded = isTestLead(r) ? "Test" : invalidUid(uid) || !study || study === "vmh" ? "Unverified"
      : seen.has(id) ? "Duplicate" : "";
    if (excluded) return { ...r, status: excluded, excluded };
    seen.add(id);
    return r;
  }).reverse();
}

export function assignedOutcome(a: Row, r: Row) {
  if (!a.vendor_id || key(a.vendor_id) !== key(r.vendor_code)) return false;
  const same = a.vmh_id && r.vmh_id ? key(a.vmh_id) === key(r.vmh_id)
    : a.project_id && key(a.project_id) === key(r.project_id);
  return !!same && (!a.created_at || Date.parse(r.created_at) >= Date.parse(a.created_at));
}

const units = (v: unknown) => Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v) * 10000) : 0;
const usd = (n: number) => Math.round(n / 100) / 100;

export function settlement(rows: Row[], assignments: Row[], clientRate: (r: Row) => unknown = () => 0) {
  let sales = 0, payout = 0, pairedSales = 0, pairedCost = 0;
  let missingClient = 0, missingVendor = 0, paired = 0, completes = 0;
  for (const r of rows) {
    if (!isCompleteSt(r.status)) continue;
    completes++;
    const client = units(r.client_cpi) || units(r.study_cpi) || units(clientRate(r));
    const matches = assignments.filter(a => assignedOutcome(a, r));
    const vendor = r.receipt_cpi != null ? units(r.receipt_cpi)
      : matches.length === 1 ? units(matches[0].vendor_cpi) : 0;
    sales += client;
    payout += vendor;
    if (!client) missingClient++;
    if (!vendor) missingVendor++;
    if (client && vendor) {
      paired++;
      pairedSales += client;
      pairedCost += vendor;
    }
  }
  return {
    total_completes: completes, total_revenue: usd(sales), total_payout: usd(payout),
    unpriced_completes: missingClient, missing_vendor_rate: missingVendor,
    matched_completes: paired, matched_revenue: usd(pairedSales),
    matched_margin: Number((usd(pairedSales) - usd(pairedCost)).toFixed(2)), review_count: completes - paired,
  };
}

export function voucherOwner(p: Row, vendors: Row[]) {
  const code = key(p.vendor_code || p.vendor_id);
  const name = key(p.vendor_name);
  const matches = vendors.filter(v => code ? key(v.vendor_code || v.vendor_id) === code :
    name && name === key(v.vendor_name || v.name));
  return matches.length === 1 ? key(matches[0].vendor_code || matches[0].vendor_id) : "";
}

export const canSettle = (p: Row) => key(p.status) === "pending" && Number(p.amount ?? p.payout_amount) > 0 &&
  Number.isFinite(Number(p.amount ?? p.payout_amount)) && p.payment_source === "supabase";

export function sessionVendor(user: Row | null, directory: Row[]) {
  const id = key(user?.vendor_code || user?.vendor_id || user?.supplier_id);
  const names = [key(user?.username), key(user?.name)].filter(Boolean);
  const matches = directory.filter(v => id
    ? key(v.vendor_code || v.vendor_id) === id || key(v.id) === id
    : names.includes(key(v.vendor_code || v.vendor_id)) || names.includes(key(v.vendor_name || v.name)) ||
      (key(user?.email) && key(user?.email) === key(v.email)));
  return matches.length === 1 ? matches[0] : null;
}
