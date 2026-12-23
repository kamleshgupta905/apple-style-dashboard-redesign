import { useEffect, useState } from "react";
import { ChevronDown, Download, ShieldCheck } from "lucide-react";
import { auth } from "../lib/api";
import { PERMS, usePermissions } from "../lib/permissions";
import { Button, Card, Input, Select } from "./ui";
import { useFeedback } from "./feedback";

export const items = {
  esomar: "ESOMAR membership", iso27001: "ISO 27001", gdpr: "GDPR compliance",
  soc2: "SOC 2 report", mrs: "MRS membership", insights: "Insights Association membership",
  hipaa: "HIPAA compliance", ccpa: "CCPA / CPRA compliance", dpdp: "DPDP compliance (India)",
};
const statuses = {
  verified: "Verified", pending: "Pending verification", expired: "Expired",
  unavailable: "Not available", na: "Not applicable",
};
type Scope = "company" | "vendor" | "client";
type Entry = {
  status?: string; item?: string; verified?: string; expiry?: string; review?: string;
  mime?: string; required?: boolean; revision?: number; file?: File; owner_id?: number;
};
type Records = Record<string, Entry>;

function isoDay(offset = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function expired(row: Entry) {
  return row.status === "expired" || (row.status === "verified" && !!row.expiry && row.expiry < isoDay());
}

function reminder(row: Entry) {
  if (expired(row)) return "Expired";
  if (row.status === "na" || row.status === "unavailable") return "";
  if (row.review && row.review <= isoDay()) return "Review due";
  if (row.expiry && row.expiry <= isoDay(30)) return "Expires " + row.expiry;
  if (row.review && row.review <= isoDay(30)) return "Review by " + row.review;
  return "";
}

function useRecordAccess(scope: Scope) {
  const { user, can } = usePermissions();
  if (!user) return false;
  if (user.username?.toLowerCase() === "vmhgroup") return true;
  if (user.role_name?.toLowerCase().includes("vendor") || Number(user.role_id) === 8) return false;
  if (scope === "company") return Number(user.role_id) === 1;
  return can(scope === "vendor" ? PERMS.VENDORS_COMPLIANCE : PERMS.CLIENTS_EDIT);
}

function records(scope: Scope, id: number, extra: `&file=${string}`): Promise<Blob>;
function records(scope: Scope, id: number, extra: "" | "&summary=1" | "&access=1", body?: FormData): Promise<Entry[]>;
async function records(scope: Scope, id: number, extra = "", body?: FormData) {
  const response = await fetch("/api/index.php?route=compliance&scope=" + scope + "&id=" + id + extra, {
    method: body ? "POST" : "GET", body, cache: "no-store",
    headers: { "X-SMR-Auth": auth.token(), "X-SMR-User": String(auth.user()?.gatewayId ?? auth.user()?.id) },
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message || "Couldn’t open the records. Try again.");
  }
  if (extra.startsWith("&file=")) return response.blob();
  const data = await response.json();
  if (!Array.isArray(data) || data.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new Error("Couldn’t read the records. Try again.");
  }
  return data;
}

export function useRecords(scope: Scope, profile: unknown, id?: number | string) {
  const allowed = useRecordAccess(scope);
  const [rows, setRows] = useState<Records>({});
  const [changes, setChanges] = useState<Records>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [savedId, setSavedId] = useState<number>();
  const owner = savedId || Number(id);
  const visible = !!profile && allowed;
  const dirty = Object.keys(changes).length > 0;
  function load(data: Entry[]) {
    setRows(Object.fromEntries(data.map(row => [row.item!, row])));
    setChanges({});
  }

  useEffect(() => {
    let active = true;
    setRows({});
    setChanges({});
    setSavedId(undefined);
    setError("");
    setLoading(false);
    if (!visible) return;
    if (id && !Number(id)) {
      setError("Save this profile before adding documents.");
    } else {
      setLoading(true);
      records(scope, Number(id) || 1, id ? "" : "&access=1")
        .then(data => { if (active && id) load(data); })
        .catch(e => { if (active) setError(e.message); })
        .finally(() => { if (active) setLoading(false); });
    }
    return () => { active = false; };
  }, [profile, scope, id, visible]);

  function change(item: string, patch: Entry) {
    setChanges(prev => ({ ...prev, [item]: { ...(prev[item] || rows[item]), ...patch } }));
  }

  function prepare() {
    if (!visible || !dirty) return;
    const body = new FormData();
    let size = 0;
    for (const [item, row] of Object.entries(changes)) {
      const label = items[item as keyof typeof items];
      if (row.status === "verified" && !row.verified) throw new Error("Enter the verification date for " + label + ".");
      if (row.verified && (row.verified > isoDay() || (row.expiry && row.expiry < row.verified) || (row.review && row.review < row.verified)))
        throw new Error("Check the dates for " + label + ".");
      if (row.file) {
        if (row.file.size > 2097152) throw new Error("Choose a file under 2 MB for " + label + ".");
        size += row.file.size;
        body.append(item, row.file);
      }
    }
    if (size > 7 * 1048576) throw new Error("Save up to 7 MB at a time.");
    body.append("changes", JSON.stringify(changes, (key, value) => key === "file" ? undefined : value));
    return body;
  }

  async function save(body?: FormData, newId?: number) {
    if (!body) return;
    const target = owner || Number(newId);
    if (!target) throw new Error("Profile saved. Reopen it to add documents.");
    try {
      load(await records(scope, target, "", body));
      setSavedId(undefined);
    } catch (e: any) {
      if (scope === "company") throw e;
      setSavedId(target);
      throw new Error("Profile saved. Records still pending. " + e.message);
    }
  }
  return { scope, visible, owner, savedId, rows: { ...rows, ...changes }, error, loading, change, dirty, prepare, save };
}

export function RecordFields({ form }: { form: ReturnType<typeof useRecords> }) {
  const { toast } = useFeedback();
  const { scope, visible, owner, rows, loading, error, change } = form;
  const [open, setOpen] = useState("");
  useEffect(() => setOpen(""), [visible, owner]);
  if (!visible) return null;
  const due = Object.values(rows).filter(reminder).length;
  const verified = Object.values(rows).filter(r => r.status === "verified" && !expired(r)).length;
  async function download(item: string) {
    try {
      const file: Blob = await records(scope, owner, `&file=${item}`);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(file);
      link.download = item + "." + file.type.split("/")[1];
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    } catch (e: any) { toast(e.message, "error"); }
  }
  return (
    <details className="group rounded-2xl border border-line bg-surface" open={scope === "company" || !!due || form.dirty}>
      <summary className="grid cursor-pointer list-none grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 p-4 text-sm font-semibold sm:flex">
        <ShieldCheck size={17} className="text-accent" /> Certifications &amp; Security
        <span className="col-start-2 row-start-2 text-xs font-medium text-ink-3 sm:ml-auto">{!loading && !error && (verified + " of 9 verified")}</span>
        {due > 0 && <span className="col-start-3 row-start-2 text-xs text-orange">{due} due</span>}
        <ChevronDown size={15} className="col-start-3 row-start-1 justify-self-end group-open:rotate-180" />
      </summary>
      {loading || error ? <p role="status" className="px-4 pb-4 text-sm text-ink-2">{error || "Loading records…"}</p> :
        <div className="divide-y divide-line border-t border-line">
          {Object.entries(items).map(([key, label]) => {
            const row = rows[key] || {};
            const note = reminder(row);
            const expanded = open === key;
            return <div key={key} className="px-4 py-3">
              <div className="grid items-center gap-2 sm:grid-cols-[1fr_12rem]">
                <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? "" : key)}
                  className="flex min-h-8 cursor-pointer items-center gap-2 text-left text-[13px] font-medium">
                  <ChevronDown size={14} className={expanded ? "shrink-0 rotate-180" : "shrink-0"} />
                  <span>{label}{!!Number(row.required) && <small className="ml-2 text-ink-3">Required</small>}
                    {note && <span className="block text-xs text-orange">{note}</span>}</span>
                </button>
                <Select aria-label={label + " status"} className="!h-9 !text-[13px]" value={expired(row) ? "expired" : row.status || ""}
                  onChange={e => {
                    const status = e.target.value;
                    change(key, { status, verified: status === "verified" ? row.verified || isoDay() : row.verified });
                    setOpen(key);
                  }}>
                  <option value="">Select status</option>
                  {Object.entries(statuses).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </div>
              {expanded && <div className="mt-3 space-y-3 rounded-xl bg-fill/60 p-3 text-xs text-ink-2">
                {scope === "client" && <label className="flex items-center gap-2">
                  <input type="checkbox" checked={!!Number(row.required)} onChange={e => change(key, { required: e.target.checked })} />
                  Required by this client
                </label>}
                <div className="grid gap-3 sm:grid-cols-3">
                  {(["verified", "expiry", "review"] as const).map(field => <label key={field} className="min-w-0">
                    {{ verified: "Verified on", expiry: "Expires on", review: "Next review" }[field]}
                    <Input type="date" className="mt-1 !h-9 min-w-0 !px-2 !text-xs" max={field === "verified" ? isoDay() : undefined}
                      value={row[field] || ""} onChange={e => change(key, { [field]: e.target.value })} />
                  </label>)}
                </div>
                {row.mime && <Button type="button" variant="secondary" size="sm" icon={<Download size={14} />} onClick={() => download(key)}>Download document</Button>}
                <label className="block">{row.mime ? "Replace document" : "Add document"} · PDF, JPG or PNG up to 2 MB
                  <input key={row.file?.name || "empty"} type="file" accept="application/pdf,image/jpeg,image/png" className="mt-2 block w-full min-w-0 text-xs text-transparent file:text-ink file:mr-2 file:cursor-pointer file:rounded-lg file:bg-surface file:px-3 file:py-2"
                    onChange={e => change(key, { file: e.target.files?.[0], status: row.status || "pending" })} />
                </label>
                {row.file && <button type="button" className="cursor-pointer break-all text-accent" onClick={() => change(key, { file: undefined })}>Remove {row.file.name}</button>}
              </div>}
            </div>;
          })}
        </div>}
    </details>
  );
}

export function CompanyProfile() {
  const form = useRecords("company", true, 1);
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  if (!form.visible) return null;
  async function save() {
    setBusy(true);
    try { await form.save(form.prepare()); toast("Company records saved"); }
    catch (e: any) { toast(e.message, "error"); }
    finally { setBusy(false); }
  }
  return <Card className="space-y-4 p-5 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold">Company Profile</h2>
      <Button size="sm" disabled={!form.dirty} loading={busy} onClick={save}>Save changes</Button>
    </div>
    <RecordFields form={form} />
  </Card>;
}

export function useVendorFilter(refresh: unknown) {
  const allowed = useRecordAccess("vendor");
  const [list, setList] = useState<Entry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState("");
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    records("vendor", 1, "&summary=1").then(data => { if (active) { setList(data); setLoaded(true); } }).catch(() => { if (active) { setList([]); setLoaded(false); setFilter(""); } });
    return () => { active = false; };
  }, [refresh, allowed]);
  const ids = new Set(list.filter(row => filter === "due" ? reminder(row) :
    row.item === filter && row.status === "verified" && !expired(row)).map(row => Number(row.owner_id)));
  const count = new Set(list.filter(reminder).map(row => row.owner_id)).size;
  return {
    matches: (id?: number | string) => !allowed || !filter || ids.has(Number(id)),
    control: allowed && loaded ? <Select aria-label="Vendor certifications" value={filter} onChange={e => setFilter(e.target.value)} className="!text-[13px]">
      <option value="">All certifications</option>
      <option value="due">Due within 30 days or overdue ({count})</option>
      {Object.entries(items).map(([k, name]) => <option key={k} value={k}>Verified · {name}</option>)}
    </Select> : null,
  };
}
