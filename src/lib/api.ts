import { assignedRef, publicStudyId, studyLink, studyLabels, vendorRows } from "./study";
/**
 * Unified API & SQL Database layer for the VMH SMR Platform.
 * Powered by Supabase PostgreSQL (kamleshgupta905's Project in ap-south-1).
 */
import { supabase } from "./supabase";
import { emitRealtimeEvent } from "./useRealtime";
import { DEFAULT_COUNTRIES } from "./data";

const BASE: string = (import.meta.env.VITE_API_URL as string | undefined) || "https://api.vmhgroupsmr.com/api";

import { assignedOutcome, classifyOutcomes, isCompleteSt, isTestLead, settlement, voucherOwner, canSettle, sessionVendor } from "./settlement";
export { isCompleteSt };
export const isTerminateSt = (s?: string) => ["terminate", "terminates", "terminated", "20"].includes(String(s || "").toLowerCase().trim());
export const isOverquotaSt = (s?: string) => ["overquota", "quota full", "quotafull", "quota_full", "30"].includes(String(s || "").toLowerCase().trim());
export const isSecuritySt = (s?: string) => ["security", "security terminate", "quality_terminate", "40", "blocked"].includes(String(s || "").toLowerCase().trim());
export const isPendingSt = (s?: string) => ["pending", "started", ""].includes(String(s || "").toLowerCase().trim());

const BIDS_LOCAL_KEY = "smr_bids_store";
function readLocalBids(): any[] {
  try {
    const raw = localStorage.getItem(BIDS_LOCAL_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}
function writeLocalBids(rows: any[]) {
  try {
    localStorage.setItem(BIDS_LOCAL_KEY, JSON.stringify(rows));
  } catch {}
}
function summarizeBids(rows: any[]) {
  const totalBids = rows.length;
  const wonBids = rows.filter((b) => String(b.status).toLowerCase() === "won").length;
  const pendingBids = rows.filter((b) => !["won", "lost"].includes(String(b.status || "").toLowerCase())).length;
  const pipelineValue = rows
    .filter((b) => String(b.status || "").toLowerCase() !== "lost")
    .reduce((acc, b) => acc + (Number(b.cpi) || 0) * (Number(b.sample_size) || 0), 0);
  return { totalBids, wonBids, pendingBids, pipelineValue };
}

const TOKEN_KEY = "smr_auth_token";
const USER_KEY = "smr_auth_user";

export interface AuthUser {
  gatewayId?: number;
  id: number;
  name: string;
  username: string;
  email?: string | null;
  role_name?: string;
  role_id?: number;
  vendor_id?: string | null;
  vendor_code?: string | null;
  supplier_id?: string | null;
  permissions?: number[];
  menu_permissions?: number[];
  granular_permissions?: Record<string, any>;
}

export const auth = {
  token: () => localStorage.getItem(TOKEN_KEY) || "",
  user: (): AuthUser | null => {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY) || "null");
    } catch {
      return null;
    }
  },
  save: (token: string, user: AuthUser) => {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  },
  clear: (endSession = true) => {
    const current = auth.user();
    const token = auth.token();
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    if (endSession && current) {
      const gateway = window.location.hostname === "api.vmhgroupsmr.com" ? "/api" : "/gw-api";
      return fetch(gateway + "/index.php?route=compliance&logout=1", {
        method: "POST", keepalive: true, signal: AbortSignal.timeout(10000),
        headers: { "X-SMR-Auth": token, "X-SMR-User": String(current.gatewayId ?? current.id) },
      });
    }
  },
};

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

type Params = Record<string, string | number | boolean | undefined | null>;

async function request<T = any>(method: string, path: string, opts: { params?: Params; body?: unknown; token?: string } = {}): Promise<T> {
  const isSameHost = typeof window !== "undefined" && window.location.hostname === "api.vmhgroupsmr.com";
  const hasOrigin = typeof window !== "undefined" && /^https?:/.test(window.location.origin);
  const baseCandidates = isSameHost
    ? [`${window.location.origin}/api`]
    : hasOrigin
    ? [`${window.location.origin}/gw-api`, BASE]
    : [BASE];

  const token = opts.token ?? auth.token();
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (token) {
    headers["X-SMR-Auth"] = token;
    headers["Authorization"] = `Bearer ${token}`;
  }

  let lastError: Error | null = null;

  for (const baseUrl of baseCandidates) {
    const url = new URL(baseUrl + path);
    if (opts.params) {
      Object.entries(opts.params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
      });
    }

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        method,
        cache: "no-store",
        credentials: "same-origin",
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch {
      lastError = new ApiError("Network error — gateway unreachable. Check your connection and retry.");
      continue;
    }

    const text = await res.text();
    if (!text || text.trim().startsWith("<")) {
      lastError = new ApiError(`Unexpected HTML response from gateway (HTTP ${res.status}).`, res.status);
      continue;
    }

    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      lastError = new ApiError(`Unexpected response from gateway (HTTP ${res.status}).`, res.status);
      continue;
    }

    if (!res.ok || json?.success === false) {
      if (path === "/auth/session") throw new ApiError("Could not verify your staff session.", res.status);
      if (res.status === 409 && path === "/vendor/allot") throw new ApiError("Already Assigned", 409);
      lastError = new ApiError(json?.message || json?.error || `Request failed (HTTP ${res.status})`, res.status);
      continue;
    }
    if (path === "/zamplia" && json?.supplier_view && auth.user() && !vendorSession()) {
      window.dispatchEvent(new Event("smr:check-session"));
      throw new ApiError("Private survey data is temporarily unavailable. Retrying…", 503);
    }
    return json as T;
  }

  throw lastError || new ApiError("Gateway unreachable.");
}

// Only the gateway can confirm the HttpOnly cookie. A cached profile is not proof of access.
export async function staffSession(user: AuthUser, token = auth.token()) {
  try {
    const result = await request<{ userId: number; username?: string; expiresIn: number; checkAfter?: number }>("GET", "/auth/session", { token });
    if (!result.userId || !Number.isFinite(result.expiresIn)) throw new ApiError("Invalid session response.", 503);
    if (Number(result.userId) !== Number(user.gatewayId ?? user.id) ||
        (result.username && result.username.toLowerCase() !== user.username.toLowerCase())) return 0;
    // Schedule the next check, not the long cookie lifetime (which can overflow setTimeout).
    const interval = result.checkAfter ?? 900;
    if (!Number.isFinite(interval) || interval < 1) throw new ApiError("Invalid session interval.", 503);
    return Math.max(0, Math.min(result.expiresIn, interval, 900));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return 0;
    throw error;
  }
}

export async function login(username: string, password: string) {
  let response: { token?: string; user?: AuthUser } | undefined;
  let unavailable = false;
  try {
    response = await request("POST", "/auth/login", { body: { username: username.trim(), password } });
  } catch (error) {
    unavailable = !(error instanceof ApiError && [200, 400, 401, 403].includes(error.status));
  }
  if (response?.token && response.user) {
    const user = response.user;
    user.gatewayId = user.id;
    if (!isVendorAccount(user)) {
      const nextCheck = await staffSession(user, response.token);
      if (!nextCheck) throw new ApiError("Could not start a staff session. Allow cookies for this site and try again.", 503);
    }
    auth.save(response.token, user);
    return user;
  }

  // Secondary staff accounts are verified by the gateway. Only vendor accounts use this fallback.
  try {
    const { data: user, error } = await supabase
      .from("smr_users")
      .select("*")
      .ilike("username", username.trim())
      .or("role_id.in.(3,8),role_name.ilike.vendor,role_name.ilike.supplier")
      .eq("password", password)
      .maybeSingle();

    if (user && !error && isVendorAccount(user)) {
      const authUser: AuthUser = {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        vendor_id: user.vendor_id || user.vendor_code || user.supplier_id || null,
        vendor_code: user.vendor_code || user.vendor_id || user.supplier_id || null,
        supplier_id: user.supplier_id || user.vendor_code || user.vendor_id || null,
        role_name: isVendorAccount(user) ? "Vendor" : (user.role_name || (user.role_id === 1 ? "Admin" : user.role_id === 2 ? "Manager" : "Member")),
        role_id: user.role_id || 3,
        permissions: Array.isArray(user.menu_permissions) ? user.menu_permissions : [],
        menu_permissions: Array.isArray(user.menu_permissions) ? user.menu_permissions : [],
        granular_permissions: user.granular_permissions || {},
      };
      const token = "authenticated_vmhgroup";
      auth.save(token, authUser);
      return authUser;
    }
  } catch (err) {
    console.warn("Supabase auth check fallback", err);
  }

  if (unavailable) throw new ApiError("The sign-in service is temporarily unavailable. Please retry.", 503);
  throw new ApiError("Invalid username or password. Please verify your credentials.", 401);
}

export async function refreshCurrentUser(): Promise<AuthUser | null> {
  const cur = auth.user();
  if (!cur) return null;
  try {
    let query = supabase.from("smr_users").select("id, name, username, email, vendor_id, vendor_code, supplier_id, role_name, role_id, menu_permissions, granular_permissions");
    if (cur.username) {
      query = query.ilike("username", cur.username.trim());
    } else if (cur.id) {
      query = query.eq("id", cur.id);
    }
    const { data: user } = await query.maybeSingle();

    if (user && auth.user()?.username === cur.username && auth.token() && isVendorAccount(cur) === isVendorAccount(user)) {
      const perms = Array.isArray(user.menu_permissions) ? user.menu_permissions : [];
      const updated: AuthUser = {
        ...cur,
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        vendor_id: user.vendor_id || user.vendor_code || user.supplier_id || cur.vendor_id || null,
        vendor_code: user.vendor_code || user.vendor_id || user.supplier_id || cur.vendor_code || null,
        supplier_id: user.supplier_id || user.vendor_code || user.vendor_id || cur.supplier_id || null,
        role_name: user.role_name,
        role_id: user.role_id,
        permissions: perms,
        menu_permissions: perms,
        granular_permissions: user.granular_permissions || {},
      };
      auth.save(auth.token(), updated);
      return updated;
    }
  } catch (e) {
    console.warn("refreshCurrentUser error:", e);
  }
  return cur;
}

/**
 * High-performance SQL API router backed by Supabase PostgreSQL.
 * Routes core dashboard data directly to PostgreSQL tables.
 */
async function fetchMergedProjects(params?: Params): Promise<{ rows: any[]; supaOk: boolean }> {
  const [supaRes, gwRes] = await Promise.all([
    ledgerRows("smr_projects"),
    request<{ data?: any[] }>("GET", "/manage/projects", { params }).catch(() => null),
  ]);
  const supaRows = !supaRes.error && Array.isArray(supaRes.data) ? supaRes.data : [];
  const gwRows = Array.isArray(gwRes?.data) ? gwRes!.data : [];

  const mergedMap = new Map<string, any>();
  gwRows.forEach((p: any) => {
    const key = String(p.project_id || p.id || "").trim();
    if (key) mergedMap.set(key.toLowerCase(), p);
  });
  supaRows.forEach((p: any) => {
    const key = String(p.project_id || p.id || "").trim();
    if (key) mergedMap.set(key.toLowerCase(), p);
  });

  return { rows: Array.from(mergedMap.values()), supaOk: !supaRes.error && Array.isArray(gwRes?.data) };
}

export function isVendorAccount(user: AuthUser | null | undefined) {
  return [3, 8].includes(Number(user?.role_id)) || /^(vendor|supplier)$/i.test(user?.role_name?.trim() || "");
}

function vendorSession() {
  return isVendorAccount(auth.user());
}

export async function studyHolds(items: { ref: string; vendor?: string }[]) {
  const holds: (string | null)[] = [];
  for (let index = 0; index < items.length; index += 500) {
    const batch = items.slice(index, index + 500);
    const result = await request<{data: (string | null)[]}>("POST", "/survey/availability", { body: { items: batch } });
    if (!Array.isArray(result.data) || result.data.length !== batch.length) throw new Error("Study availability could not be checked.");
    holds.push(...result.data);
  }
  return holds;
}

export async function setStudyStatus(ref: string, value: string, vendor = "") {
  const status = /^(pause|paused)$/i.test(value) ? "Paused" : /^(active|live)$/i.test(value) ? "Live" : "Closed";
  await request("POST", "/survey/set-status", { body: { ref, vendor, status } });
  emitRealtimeEvent("smr_vendor_allotments", { eventType: "UPDATE" });
}

async function fetchMergedAllotments(): Promise<{ rows: any[]; supaOk: boolean }> {
  const [supaRes, vndRes, gwRes] = await Promise.all([
    ledgerRows("smr_vendor_allotments"),
    ledgerRows("smr_vendors", "vendor_code, vendor_name"),
    request<{ data?: any[] }>("GET", "/vendor/allotments").catch(() => null),
  ]);
  const supaRows = !supaRes.error && Array.isArray(supaRes.data) ? supaRes.data : [];
  const gwRows = Array.isArray(gwRes?.data) ? gwRes!.data : [];

  // Build set of active/registered vendor codes & names so deleted vendors' old gateway allotments don't resurrect them
  const activeVendorCodes = new Set<string>();
  const hasVendorTable = !vndRes.error && Array.isArray(vndRes.data);
  if (hasVendorTable) {
    for (const v of vndRes.data!) {
      if (v.vendor_code) activeVendorCodes.add(String(v.vendor_code).toLowerCase().trim());
      if (v.vendor_name) activeVendorCodes.add(String(v.vendor_name).toLowerCase().trim());
    }
  }

  const mergedMap = new Map<string, any>();
  gwRows.forEach((a: any, idx: number) => {
    const vid = String(a.vendor_id || "").toLowerCase().trim();
    const vname = String(a.vendor_name || "").toLowerCase().trim();
    if (hasVendorTable && !activeVendorCodes.has(vid) && (!vname || !activeVendorCodes.has(vname))) {
      return;
    }
    const pid = String(a.project_id || "").toLowerCase().trim();
    const key = vid && pid ? `${vid}::${pid}` : `gw-${a.id ?? idx}`;
    mergedMap.set(key, a);
  });
  supaRows.forEach((a: any, idx: number) => {
    const vid = String(a.vendor_id || "").toLowerCase().trim();
    const vname = String(a.vendor_name || "").toLowerCase().trim();
    if (hasVendorTable && !activeVendorCodes.has(vid) && (!vname || !activeVendorCodes.has(vname))) {
      return;
    }
    const pid = String(a.project_id || "").toLowerCase().trim();
    const key = vid && pid ? `${vid}::${pid}` : `supa-${a.id ?? idx}`;
    mergedMap.set(key, a);
  });

  const rows = Array.from(mergedMap.values());
  if (!gwRes || !Array.isArray(gwRes.data) || supaRes.error || vndRes.error) throw new Error("Assignments could not be refreshed.");
  const refs = await studyLabels(rows.filter(a => !assignedRef(a)).map(a => String(a.project_id)));
  const items = rows.map(a => ({ ref: assignedRef(a) || refs.get(String(a.project_id)) || "", vendor: a.vendor_id }));
  const holds = await studyHolds(items);
  rows.forEach((a, i) => {
    a.vmh_id = items[i].ref;
    if (holds[i]) {
      a.assignment_status = a.status;
      a.status = holds[i];
    }
  });
  if (vendorSession()) {
    const safe = await vendorRows(rows);
    // Only confirmed live assignments get a tracking link. Keep paused rows visible.
    for (const row of safe) {
      const value = String(row.status || "").trim();
      row.status = /^(active|live)$/i.test(value) ? "Live" : /^closed$/i.test(value) ? "Closed"
        : /^unavailable$/i.test(value) || !value ? "Unavailable" : "Paused";
      if (row.status !== "Live") row.entry_link = undefined;
    }
    const unique = new Map(safe.map(r => [JSON.stringify([r.vendor_id, r.project_id]), r]));
    return { rows: [...unique.values()], supaOk: !supaRes.error };
  }
  return { rows, supaOk: !supaRes.error };
}

export function deliveredCount(allot: Allotment, leads: Lead[]) {
  return leads.filter(l => isCompleteSt(l.status) && assignedOutcome(allot, l)).length;
}

// Read a consistent, ordered history instead of treating a capped first page as the ledger.
async function ledgerRows(table: string, columns = "*") {
  const data: any[] = [];
  for (;;) {
    const page = await supabase.from(table).select(columns, { count: "exact" })
      .order("id", { ascending: true }).range(data.length, data.length + 999);
    if (page.error || !page.data || (!page.data.length && data.length < (page.count ?? 0))) {
      throw new Error("Incomplete payment or traffic history. Please retry.");
    }
    data.push(...page.data);
    if (page.count == null ? page.data.length < 1000 : data.length >= page.count) break;
  }
  return { data, error: null };
}

function normalizeLeadRow(l: any) {
  return {
    ...l,
    vendor_code: String(l.vendor_code || l.vendor || l.vendor_id || "Direct"),
    vendor_name: String(l.vendor_name || l.vendor_code || l.vendor || "Direct"),
    ip_address: l.ip_address || l.ip || "—",
    country: l.country || "—",
    device: String(l.device || "Desktop"),
    browser: l.browser || "—",
    os: l.os || "—",
    reason: l.reason || "",
  };
}

async function fetchMergedLeads(limit = Infinity): Promise<{ rows: any[]; supaOk: boolean }> {
  const vendor = vendorSession();
  const [supaRes, gwRes] = await Promise.all([
    ledgerRows("smr_leads"),
    request<{ data: any[]; total?: number }>("GET", "/leads", { params: { limit: 500 } }),
  ]);
  if (supaRes.error || !Array.isArray(supaRes.data)) throw new Error("Traffic data could not be refreshed.");
  const supaRows = supaRes.data.map(normalizeLeadRow);
  if (!Array.isArray(gwRes.data)) throw new Error("Gateway traffic unavailable.");
  const gwRows = gwRes.data.map(normalizeLeadRow);
  while (gwRows.length < (gwRes.total ?? 0)) {
    const next = await request<{data: any[]}>("GET", "/leads", { params: { limit: 500, offset: gwRows.length } });
    if (!next.data?.length) throw new Error("Incomplete traffic history.");
    gwRows.push(...next.data.map(normalizeLeadRow));
  }

  // Resolve public references before grouping traffic, including analytics and reports.
  const combined = [...gwRows, ...supaRows];
  const visible = vendor ? await vendorRows(combined) : combined;
  if (!vendor) {
    const ids = [...new Set<string>(visible.map(l => String(l.project_id || "")).filter(Boolean))];
    const studies = new Map<string, Partial<Lead>>();
    for (let i = 0; i < ids.length; i += 500) {
      const result = await request<{ data: Record<string, Partial<Lead>> }>("POST", "/survey/staff-studies", {
        body: { ids: ids.slice(i, i + 500) },
      });
      for (const [id, study] of Object.entries(result?.data || {})) studies.set(id, study);
    }
    for (const lead of visible) {
      const study = studies.get(String(lead.project_id));
      if (study?.project_id) Object.assign(lead, study);
    }
  }

  // Pair mirrored records one-to-one across stores. Keep separate attempts in
  // either store, and never pair generic UIDs or traffic from different panels.
  const rows = visible.slice(0, gwRows.length);
  const mirrors = new Map<string, number[]>();
  const identity = (l: any) => {
    const uid = String(l.uid || "").trim();
    if (!uid || /^\[.*\]$|^resp_/i.test(uid) || !l.project_id || !l.vendor_code) return "";
    return JSON.stringify([uid, l.vmh_id || String(l.project_id), String(l.vendor_code).trim().toLowerCase()]);
  };
  rows.forEach((l, i) => {
    const key = identity(l);
    if (!key) return;
    if (!mirrors.has(key)) mirrors.set(key, []);
    mirrors.get(key)!.push(i);
  });
  for (const lead of visible.slice(gwRows.length)) {
    // A later pending retry must not consume the mirror of a completed attempt.
    const candidates = mirrors.get(identity(lead));
    const same = candidates?.findIndex(index => isCompleteSt(lead.status)
      ? isCompleteSt(rows[index].status) : rows[index].status === lead.status) ?? -1;
    const i = candidates?.splice(Math.max(0, same), 1)[0];
    if (i == null) rows.push(lead);
    else if (isPendingSt(rows[i].status) || isCompleteSt(lead.status)) {
      const original = rows[i];
      rows[i] = { ...original, ...lead, is_test: isTestLead(original) || isTestLead(lead),
        created_at: Date.parse(original.created_at) < Date.parse(lead.created_at) ? original.created_at : lead.created_at,
        study_cpi: Number(lead.study_cpi) || original.study_cpi };
    } else if (isTestLead(lead)) rows[i].is_test = true;
  }
  // Apply confirmed client reversals after matching both copies of each lead.
  const finalRows = rows.filter(r => !isPendingSt(r.status) && r.uid && r.vendor_code && r.project_id);
  for (let n = 0; n < finalRows.length; n += 500) {
    const batch = finalRows.slice(n, n+500);
    const items = batch.map(r => ({ vendor: r.vendor_code, ref: r.vmh_id || r.project_id, uid: r.uid }));
    const { data } = await request<{data: (Partial<Lead> | null)[]}>("POST", "/partner/receipts", {body: {items}});
    if (!Array.isArray(data) || data.length !== batch.length) throw new Error("Could not confirm survey payments.");
    data.forEach((receipt, i) => {
      if (receipt) Object.assign(batch[i], receipt);
    });
  }
  const safeRows = vendor ? rows.map(r => ({ ...r, cpi: undefined, client_cpi: undefined, study_cpi: undefined })) : rows;
  return { rows: classifyOutcomes(safeRows).slice(0, limit), supaOk: true };
}

export const api = {
  get: async <T = any>(path: string, params?: Params): Promise<T> => {
    // 1. Entities stored in Supabase SQL + Live Gateway merge (instant read, complete data)
    if (path === "/clients" || path === "/manage/clients") {
      const { data, error } = await supabase.from("smr_clients").select("*").order("id");
      if (!error && data) return { data } as unknown as T;
      const fallback = await request<{data: any[]}>("GET", path, { params });
      if (!fallback.data?.length) throw new Error("Client directory unavailable. Please retry.");
      return fallback as T;
    }
    if (path === "/manage/projects" || path === "/projects") {
      try {
        const { rows, supaOk } = await fetchMergedProjects(params);
        if (rows.length > 0 || supaOk) {
          return { data: rows } as unknown as T;
        }
      } catch (e) {
        console.warn("Projects read error:", e);
      }
    }
    if (path === "/manage/users") {
      try {
        const { data, error } = await supabase.from("smr_users").select("*").order("id");
        if (!error && data) return { data } as unknown as T;
      } catch (e) {
        console.warn("Supabase users read error:", e);
      }
    }
    if (path === "/manage/vendors" || path === "/vendors") {
      try {
        const { data, error } = await ledgerRows("smr_vendors");
        if (!error && data) return { data } as unknown as T;
      } catch (e) {
        throw new Error("Vendor directory unavailable. Please retry.");
      }
    }
    if (path === "/vendor/allotments") {
      const { rows } = await fetchMergedAllotments();
      return { data: rows } as unknown as T;
    }

    // 2. Try Live Gateway (proxied via /gw-api in dev) for external marketplace feed endpoints
    if (path.startsWith("/zamplia")) {
      if (vendorSession()) return { data: [] } as unknown as T;
      try {
        const live = await request<T>("GET", path, { params });
        const hasArrayData = Array.isArray((live as any)?.data);
        const isDetailOrSync = path !== "/zamplia";
        if (live && (live as any).success !== false && (path === "/zamplia/sync" || hasArrayData || (isDetailOrSync && (live as any).data !== undefined))) {
          return live;
        }
      } catch (error) {
        if (path === "/zamplia" || path === "/zamplia/sync" || path.startsWith("/zamplia/tnb-") || path === "/zamplia/reconciliation-status" || path.includes("/TNB-")) throw error;
        // Gateway fallback to Supabase SQL
      }
    }

    try {
      // 1. Users
      if (path === "/manage/users") {
        const { data, error } = await supabase.from("smr_users").select("*").order("id");
        if (!error && data) return { data } as unknown as T;
      }
      if (path === "/auth/roles") {
        return {
          data: [
            { id: 4, name: "Super Admin" },
            { id: 1, name: "Admin" },
            { id: 2, name: "Manager" },
            { id: 3, name: "Vendor" },
          ],
        } as unknown as T;
      }

      // 2. Projects & Studies (Surveys)
      if (path === "/manage/projects" || path === "/projects") {
        const { data, error } = await supabase.from("smr_projects").select("*").order("id", { ascending: false });
        if (!error && data) return { data } as unknown as T;
      }

      // 3. Clients
      if (path === "/clients" || path === "/manage/clients") {
        const { data, error } = await supabase.from("smr_clients").select("*").order("id");
        if (!error && data) return { data } as unknown as T;
      }

      // 4. Vendors
      if (path === "/manage/vendors" || path === "/vendors") {
        const { data, error } = await supabase.from("smr_vendors").select("*").order("id");
        if (!error && data) return { data } as unknown as T;
      }

      // 6. Traffic Leads (Supabase + Gateway merged)
      if (path === "/leads" || path === "/traffic/leads") {
        const limit = params?.history ? Infinity : Number(params?.limit) || 500;
        const { rows: normalized, supaOk } = await fetchMergedLeads(limit);
        if (normalized.length > 0 || supaOk) {
          const total = normalized.length;
          const complete = normalized.filter((l) => isCompleteSt(l.status)).length;
          const terminate = normalized.filter((l) => isTerminateSt(l.status)).length;
          const overquota = normalized.filter((l) => isOverquotaSt(l.status)).length;
          const security = normalized.filter((l) => isSecuritySt(l.status)).length;
          const convRate = total > 0 ? Number(((complete / total) * 100).toFixed(1)) : 0;
          return {
            data: normalized,
            summary: {
              total_clicks: total,
              total_completes: complete,
              total_terminates: terminate,
              total_overquota: overquota,
              security_blocks: security,
              conversion_rate: convRate,
              totalClicks: total,
              completes: complete,
              terminates: terminate,
              overquotas: overquota,
              securityBlocks: security,
              conversionRate: String(convRate),
            },
          } as unknown as T;
        }
      }

      // 7. Payments (Supabase + Gateway merged)
      if (path === "/payments" || path === "/finance/payments") {
        const [supaRes, gwRes] = await Promise.all([
          ledgerRows("smr_payments"),
          request<{ data: any[]; total?: number }>("GET", "/payments", { params: { limit: 500 } }),
        ]);
        if (!Array.isArray(gwRes?.data)) throw new Error("Payment history unavailable.");
        const gateway = gwRes.data;
        while (gateway.length < (gwRes.total || 0)) {
          const next = await request<{ data: any[] }>("GET", "/payments", { params: { limit: 500, offset: gateway.length } });
          if (!next.data?.length) throw new Error("Incomplete payment history.");
          gateway.push(...next.data);
        }
        const mergedMap = new Map<string, any>();
        for (const [source, rows] of [["gateway", gateway], ["supabase", supaRes.data]] as const) {
          for (const p of rows) {
            const invoice = String(p.invoice_code || p.payment_id || "").toLowerCase().trim();
            const key = invoice ? JSON.stringify([invoice, p.vendor_code || p.vendor_id]) : source + "-" + p.id;
            mergedMap.set(key, { ...p, invoice_code: p.invoice_code || p.payment_id, payment_source: source });
          }
        }
        const data = Array.from(mergedMap.values()).sort(
          (a, b) => Date.parse(b.created_at || "") - Date.parse(a.created_at || ""),
        );

        if (data.length > 0 || !supaRes.error) {
          const amt = (p: any) => Number(p.amount ?? p.payout_amount ?? 0);
          const paidRows = data.filter((p) => String(p.status).toLowerCase() === "paid");
          const pendingRows = data.filter((p) => String(p.status).toLowerCase() === "pending");
          const rejectedRows = data.filter((p) => String(p.status).toLowerCase() === "rejected");
          const totalPaid = paidRows.reduce((s, p) => s + amt(p), 0);
          const totalPending = pendingRows.reduce((s, p) => s + amt(p), 0);
          const totalRejected = rejectedRows.reduce((s, p) => s + amt(p), 0);
          const totalPayout = totalPaid + totalPending;
          return {
            data,
            summary: {
              total_payout: totalPayout.toFixed(2),
              total_paid: totalPaid.toFixed(2),
              total_pending: totalPending.toFixed(2),
              total_rejected: totalRejected.toFixed(2),
              count_paid: paidRows.length,
              count_pending: pendingRows.length,
              count_rejected: rejectedRows.length,
            },
            metrics: {
              totalPaid,
              totalPending,
              invoicesCount: data.length,
            },
          } as unknown as T;
        }
      }

      // 8. Team & Activity
      if (path === "/team") {
        const { data, error } = await supabase.from("smr_team").select("*").order("id");
        if (!error && data) {
          const mapped = data.map((m: any) => ({
            ...m,
            mobile_no: m.mobile_no || m.phone || "",
            username: m.username || (m.email ? m.email.split("@")[0] : m.name?.toLowerCase().replace(/\s+/g, "")),
            role_name: m.role_name || m.role || "Member",
            role_id: m.role_id || (String(m.role || "").toLowerCase().includes("admin") ? 1 : String(m.role || "").toLowerCase().includes("vendor") ? 3 : 2),
          }));
          return { data: mapped } as unknown as T;
        }
      }
      if (path === "/team/activity") {
        const { data: actData, error: actErr } = await supabase
          .from("smr_team_activity")
          .select("*")
          .order("id", { ascending: false })
          .limit(100);
        if (!actErr && actData) {
          return { data: actData } as unknown as T;
        }
        return { data: [] } as unknown as T;
      }

      // 8b. Countries Reference Master
      if (path === "/manage/countries") {
        const { data, error } = await supabase.from("smr_countries").select("*").order("id");
        if (!error && data && data.length > 0) {
          return { data } as unknown as T;
        }
        return { data: DEFAULT_COUNTRIES } as unknown as T;
      }

      // 8c. Bids Pipeline
      if (path === "/bids") {
        const { data, error } = await supabase.from("smr_bids").select("*").order("id", { ascending: false });
        const rows = !error && data ? data : readLocalBids();
        return { data: rows, summary: summarizeBids(rows) } as unknown as T;
      }

      // 8d. Marketplace (Zamplia) Fallback from smr_projects when gateway unreachable
      if (path === "/zamplia") {
        const { data, error } = await supabase.from("smr_projects").select("*").order("id", { ascending: false });
        if (!error && data) {
          const mapped = data.map((p: any) => ({
            survey_id: p.project_id || String(p.id),
            id: p.id,
            survey_name: p.project_name,
            cpi: Number(p.cpi) || 0,
            loi: Number(p.loi) || 10,
            ir: Number(p.ir) || 70,
            totalRequired: Number(p.target_completes) || 0,
            completesNeeded: Math.max(0, (Number(p.target_completes) || 0) - (Number(p.total_completes) || 0)),
            status: p.status || "Live",
            client_name: p.client_name || "Direct",
            client_id: p.client_id,
            country: p.country || "US",
            live_url: p.live_url,
            is_cloned: !!p.is_cloned,
            createdAt: p.created_at,
          }));
          return { data: mapped } as unknown as T;
        }
      }
      if (path === "/zamplia/sync") {
        return { success: true, message: "Studies synchronized with database" } as unknown as T;
      }
      if (path.startsWith("/zamplia/details/")) {
        const sid = decodeURIComponent(path.split("/").pop() || "");
        const { data: proj } = await supabase.from("smr_projects").select("*").eq("project_id", sid).maybeSingle();
        if (proj) {
          return { data: proj } as unknown as T;
        }
        return { data: null } as unknown as T;
      }
      if (path.startsWith("/zamplia/quotas/")) {
        return { data: [] } as unknown as T;
      }

      // 9. Security Policy & Fraud Logs
      if (path === "/security/policy") {
        const DEFAULT_SECURITY_POLICY: Record<string, any> = {
          preScreenEnabled: true,
          excludeDuplicates: true,
          geoLocationValidation: true,
          dynamicThanksUrl: true,
          verifyEmail: true,
          speederCheck: true,
          lhProtection: true,
          fraudCops: true,
          vpnDetection: true,
          botProtection: true,
          browserSecurity: true,
          textAnalyzer: true,
          motionDetection: true,
          rocSecurity: true,
          offLocationHour: false,
          excludeGroup: false,
          allowDesktop: true,
          allowMobile: true,
          allowTablet: true,
          uniqueIpLimit: 1,
          speederThresholdPercent: 0.3,
        };

        const { data, error } = await supabase.from("smr_security_policy").select("*").neq("key", "vendor_api_keys");
        const policyObj: Record<string, any> = { ...DEFAULT_SECURITY_POLICY };
        if (!error && data) {
          data.forEach((row) => {
            if (row.key && row.value !== undefined) {
              policyObj[row.key] = row.value;
            }
          });
        }
        return { data: policyObj } as unknown as T;
      }

      if (path === "/security/fraud-logs") {
        const { data, error } = await supabase
          .from("smr_fraud_logs")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(100);
        if (!error && data) {
          const mapped = data.map((row) => ({
            id: row.id,
            uid: row.uid,
            projectId: row.project_id || "Live Gate",
            vendor: row.vendor || "Direct",
            check: row.check_type || "Security Violation",
            riskScore: row.risk_score || 85,
            ip: row.ip || null,
            device: row.device || "Desktop",
            action: row.action || "BLOCKED",
            timestamp: row.created_at,
          }));
          return { data: mapped } as unknown as T;
        }
        return { data: [] } as unknown as T;
      }

      // 10. Dashboard Analytics & Unified Reports (100% Real Live Data)
      if (path === "/dashboard/analytics") {
        const [leadsRes, prjRes, vndRes] = await Promise.all([
          fetchMergedLeads(),
          fetchMergedProjects(),
          supabase.from("smr_vendors").select("id, status"),
        ]);
        const leads = leadsRes.rows || [];
        const prjs = prjRes.rows || [];
        const vnds = vndRes.data || [];

        const totalClicks = leads.length;
        const completeLeads = leads.filter((l) => isCompleteSt(l.status)).length;
        const pendingLeads = leads.filter((l) => isPendingSt(l.status)).length;
        const activeProjects = prjs.filter((p) => ["live", "active"].includes(String(p.status || "").toLowerCase())).length;
        const totalVendors = vnds.length;

        const chartData: Record<string, number> = {};
        leads.forEach((l) => {
          const pName = l.project_id
            ? `#${l.project_id} · ${l.client_name || l.project_name || "Study"}`
            : l.project_name || "Unassigned Study";
          chartData[pName] = (chartData[pName] || 0) + 1;
        });

        return {
          success: true,
          totalVendors,
          pendingLeads,
          totalClick: totalClicks,
          completeLeads,
          activeProjects,
          chartData,
          deviceStats: {
            Desktops: leads.filter((l) => !l.device || l.device.toLowerCase().includes("desk")).length,
            Mobiles: leads.filter((l) => l.device && l.device.toLowerCase().includes("mob")).length,
            Tablets: leads.filter((l) => l.device && l.device.toLowerCase().includes("tab")).length,
          },
          donutChartData: [
            { category: "Vendors", value: totalVendors },
            { category: "Active Studies", value: activeProjects },
            { category: "Routed Leads", value: totalClicks },
          ],
        } as unknown as T;
      }

      if (path === "/reports/unified") {
        if (vendorSession()) {
          const [history, directory, assignments] = await Promise.all([
            fetchMergedLeads(), ledgerRows("smr_vendors", "id,vendor_code,vendor_name,email"), fetchMergedAllotments(),
          ]);
          const from = params?.fromDate ? Date.parse(params.fromDate + "T00:00:00") : -Infinity;
          const to = params?.toDate ? Date.parse(params.toDate + "T23:59:59.999") : Infinity;
          const me = sessionVendor(auth.user(), directory.data);
          if (!me) throw new Error("Could not match this vendor account. Please contact VMH GROUP.");
          const code = String(me.vendor_code).toLowerCase().trim();
          const leads = history.rows.filter(l => code && String(l.vendor_code).toLowerCase().trim() === code).filter(l => !l.created_at || (Date.parse(l.created_at) >= from && Date.parse(l.created_at) <= to));
          const { total_payout, total_completes, missing_vendor_rate } = settlement(leads, assignments.rows);
          const vendors = [{ id: me.id, vendor_code: me.vendor_code, vendor_name: me.vendor_name, total_payout, total_completes, missing_vendor_rate }];
          return { data: { clients: [], projects: [], vendors, leads } } as unknown as T;
        }
        const [prjRes, vndRes, cliRes, leadsRes, allotRes, mktRes] = await Promise.all([
          fetchMergedProjects(),
          ledgerRows("smr_vendors"),
          supabase.from("smr_clients").select("*").order("id"),
          fetchMergedLeads(),
          fetchMergedAllotments(),
          request<{ data?: any[] }>("GET", "/zamplia").catch(() => null),
        ]);

        if (vndRes.error || cliRes.error || !allotRes.supaOk || !prjRes.supaOk || !mktRes) {
          throw new Error("Some report sources are unavailable. Retrying automatically.");
        }
        const projectsRaw = prjRes.rows || [];
        const vendorsRaw = vndRes.data || [];
        const clientsRaw = cliRes.data || [];
        const registered = new Set(vendorsRaw.map(v => String(v.vendor_code || v.vendor_id || "").trim().toLowerCase()).filter(Boolean));
        const allotsRaw = allotRes.rows.filter(a => registered.has(String(a.vendor_id || "").trim().toLowerCase()));
        const mktRows = Array.isArray(mktRes?.data) ? mktRes!.data : [];

        const reportIds = new Map<string, string>();
        const clientStudies = new Map<string, any>();
        for (const row of mktRows) {
          if (row.vmh_id && row.survey_id) {
            reportIds.set(row.vmh_id, String(row.survey_id));
            clientStudies.set(row.vmh_id, row);
          }
        }
        for (const allot of allotsRaw) {
          const id = assignedRef(allot);
          if (id) reportIds.set(id, String(allot.project_id));
        }
        const fromMs = params?.fromDate ? new Date(`${params.fromDate}T00:00:00`).getTime() : null;
        const toMs = params?.toDate ? new Date(`${params.toDate}T23:59:59.999`).getTime() : null;
        const leads = (leadsRes.rows || [])
          .filter((l: any) => {
            if (!fromMs && !toMs) return true;
            const t = new Date(l.created_at || 0).getTime();
            if (isNaN(t)) return true;
            if (fromMs && t < fromMs) return false;
            if (toMs && t > toMs) return false;
            return true;
          })
          .map((l: any) => ({
            ...l,
            project_id: reportIds.get(l.project_id) || l.project_id,
            project_name: clientStudies.get(l.project_id)?.survey_name || l.project_name,
            client_name: clientStudies.get(l.project_id)?.client_name || l.client_name,
            vendor_code: l.vendor_code || l.vendor || l.vendor_id || "Direct",
            vendor_name: l.vendor_name || l.vendor_code || l.vendor || "Direct",
            ip_address: l.ip_address || l.ip || "—",
            country: l.country || "—",
            device: l.device || "Desktop",
            browser: l.browser || "—",
            os: l.os || "—",
            reason: l.reason || "",
          }));

        // Marketplace lookup & count per client
        const mktMap = new Map<string, any>();
        const mktCountByClient = new Map<string, number>();
        mktRows.forEach((m: any) => {
          const sid = String(m.survey_id ?? m.SurveyId ?? m.surveyId ?? m.project_id ?? m.id ?? "").trim();
          if (sid) {
            const key = sid.toLowerCase();
            mktMap.set(key, mktMap.has(key) ? null : m);
          }
          if (m.vmh_id) mktMap.set(String(m.vmh_id).toLowerCase(), m);
          const mc = String(m.client_name ?? m.client ?? "").toLowerCase().trim();
          if (mc) mktCountByClient.set(mc, (mktCountByClient.get(mc) || 0) + 1);
        });

        const clientById = new Map<number, any>();
        const clientByCode = new Map<string, any>();
        const clientByName = new Map<string, any>();
        clientsRaw.forEach((c: any) => {
          if (c.id != null) clientById.set(Number(c.id), c);
          if (c.client_code) clientByCode.set(String(c.client_code).toLowerCase().trim(), c);
          if (c.client_name) clientByName.set(String(c.client_name).toLowerCase().trim(), c);
        });

        // Build unified study records from DB projects + active allotments + traffic leads
        const studySeedMap = new Map<string, any>();
        projectsRaw.forEach((p: any) => {
          const pid = String(p.project_id || p.id || "").trim();
          if (pid) studySeedMap.set(pid.toLowerCase(), { ...p, project_id: pid });
        });

        const resolveStudyClient = (pid: string, seed?: any, leadSample?: any): { client_id?: number; client_name: string } => {
          const m = mktMap.get(pid.toLowerCase());
          const rawCid = seed?.client_id ?? m?.client_id ?? leadSample?.client_id;
          const rawCname = String(seed?.client_name ?? m?.client_name ?? m?.client ?? leadSample?.client_name ?? "").trim();

          if (rawCname && clientByName.has(rawCname.toLowerCase())) {
            const matched = clientByName.get(rawCname.toLowerCase());
            return { client_id: matched.id, client_name: matched.client_name };
          }
          if (rawCid != null && clientById.has(Number(rawCid))) {
            const matched = clientById.get(Number(rawCid));
            return { client_id: matched.id, client_name: matched.client_name };
          }
          if (rawCname) {
            return { client_id: rawCid != null ? Number(rawCid) : undefined, client_name: rawCname };
          }
          if (/^TNB-/i.test(pid)) {
            const tnb = clientByCode.get("tnb_global");
            return { client_id: tnb?.id, client_name: tnb?.client_name || "TNB Global Connect" };
          }
          return { client_name: "Unmapped traffic" };
        };

        allotsRaw.forEach((a: any) => {
          const pid = String(a.project_id || "").trim();
          if (!pid) return;
          const k = pid.toLowerCase();
          if (!studySeedMap.has(k)) {
            const m = mktMap.get(k);
            studySeedMap.set(k, {
              project_id: pid,
              project_name: m?.survey_name || m?.name || `Study #${pid}`,
              cpi: Number(m?.cpi ?? m?.Cpi ?? m?.CPI ?? 0),
              status: a.status || m?.status || "Live",
              client_id: m?.client_id,
              client_name: m?.client_name || m?.client,
              created_at: a.created_at,
            });
          }
        });

        leads.forEach((l: any) => {
          const pid = String(l.project_id || "").trim();
          if (!pid) return;
          const k = pid.toLowerCase();
          if (!studySeedMap.has(k)) {
            const m = mktMap.get(k);
            studySeedMap.set(k, {
              project_id: pid,
              project_name: m?.survey_name || m?.name || l.project_name || `Study #${pid}`,
              cpi: Number(l.study_cpi || m?.cpi || m?.Cpi || m?.CPI || 0),
              status: m?.status || "Live",
              client_id: m?.client_id ?? l.client_id,
              client_name: m?.client_name ?? m?.client ?? l.client_name,
              created_at: l.created_at,
            });
          }
        });

        const manualRates = new Map(projectsRaw.map(p => [String(p.project_id || p.id).toLowerCase(), p.cost_per_complete ?? p.cpi]));
        const clientRate = (l: any) => {
          const pid = String(l.project_id).toLowerCase();
          const offer = l.vmh_id ? clientStudies.get(l.vmh_id) : mktMap.get(pid);
          if (offer && (!l.client_id || !offer.client_id || String(l.client_id) === String(offer.client_id))) {
            return offer.cpi ?? offer.Cpi ?? offer.CPI;
          }
          return mktMap.has(pid) || /^VMH-S/i.test(l.vmh_id || pid) ? undefined : manualRates.get(pid);
        };

        const projects = Array.from(studySeedMap.values())
          .map((p: any) => {
            const pid = String(p.project_id);
            const pidLow = pid.toLowerCase();
            const pLeads = leads.filter((l: any) => String(l.project_id || "").toLowerCase() === pidLow);
            const pAllots = allotsRaw.filter((a: any) => String(a.project_id || "").toLowerCase() === pidLow);
            const resolvedCli = resolveStudyClient(pid, p, pLeads[0]);
            const m = mktMap.get(pidLow);

            const clicks = pLeads.length || (!fromMs && !toMs ? Number(p.total_clicks) || 0 : 0);
            const amounts = settlement(pLeads, pAllots, clientRate);
            const completes = amounts.total_completes;
            const terminates = pLeads.filter((l: any) => isTerminateSt(l.status)).length;
            const overquota = pLeads.filter((l: any) => isOverquotaSt(l.status)).length;
            const security = pLeads.filter((l: any) => isSecuritySt(l.status)).length;
            const conv = clicks > 0 ? Number(((completes / clicks) * 100).toFixed(1)) : 0;
            const cpiVal = Number(p.cost_per_complete || p.cpi || m?.cpi || m?.Cpi || m?.CPI || 0);

            // Vendors used / allotted on this study
            const vMap = new Map<string, any>();
            pAllots.forEach((a: any) => {
              const vc = String(a.vendor_id || "").trim();
              if (!vc) return;
              vMap.set(vc.toLowerCase(), {
                vendor_code: vc,
                vendor_name: a.vendor_name || vc,
                allotted: true,
                quota_limit: Number(a.quota_limit) || 0,
                vendor_cpi: Number(a.vendor_cpi) || 0,
                clicks: 0,
                completes: 0,
                terminates: 0,
                security: 0,
                last_activity: a.updated_at || a.created_at || null,
              });
            });
            pLeads.forEach((l: any) => {
              const vc = String(l.vendor_code || "Direct").trim();
              const k = vc.toLowerCase();
              const cur = vMap.get(k) || {
                vendor_code: vc,
                vendor_name: l.vendor_name || vc,
                allotted: false,
                quota_limit: 0,
                vendor_cpi: 0,
                clicks: 0,
                completes: 0,
                terminates: 0,
                security: 0,
                last_activity: null,
              };
              cur.clicks += 1;
              if (isCompleteSt(l.status)) cur.completes += 1;
              if (isTerminateSt(l.status)) cur.terminates += 1;
              if (isSecuritySt(l.status)) cur.security += 1;
              if (l.created_at && (!cur.last_activity || Date.parse(l.created_at) > Date.parse(cur.last_activity))) {
                cur.last_activity = l.created_at;
              }
              vMap.set(k, cur);
            });

            const devices_used: Record<string, number> = {};
            let lastActivity = p.updated_at || p.created_at || null;
            pLeads.forEach((l: any) => {
              const dev = String(l.device || "Desktop").trim() || "Desktop";
              devices_used[dev] = (devices_used[dev] || 0) + 1;
              if (l.created_at && (!lastActivity || Date.parse(l.created_at) > Date.parse(lastActivity))) {
                lastActivity = l.created_at;
              }
            });

            return {
              ...p,
              project_id: pid,
              project_name: p.project_name && !p.project_name.startsWith("Study #") ? p.project_name : m?.survey_name || m?.name || p.project_name || `Study #${pid}`,
              client_id: resolvedCli.client_id ?? p.client_id,
              client_name: resolvedCli.client_name,
              cpi: cpiVal,
              total_clicks: clicks,
              ...amounts,
              total_terminates: terminates,
              total_overquota: overquota,
              total_security: security,
              conversion_rate: conv,
              last_activity: lastActivity,
              vendors_used: Array.from(vMap.values()),
              devices_used,
            };
          })
          .sort((a: any, b: any) => (b.total_clicks || 0) - (a.total_clicks || 0) || Date.parse(b.last_activity || "") - Date.parse(a.last_activity || ""));

        // Keep historical traffic in the client rollup after a provider leaves the directory.
        const reportClients = [...clientsRaw];
        for (const p of projects) {
          const label = String(p.client_name || "").trim();
          if (!p.total_clicks || !label || reportClients.some(c =>
            (p.client_id != null && Number(p.client_id) === Number(c.id)) ||
            [c.client_name, c.client_code].some(name => String(name || "").trim().toLowerCase() === label.toLowerCase()))) continue;
          reportClients.push({ id: p.client_id ?? "history-" + label, client_name: label });
        }
        const clients = reportClients.map((c: any) => {
          const cProjects = projects.filter(
            (p: any) =>
              (p.client_id != null && Number(p.client_id) === Number(c.id)) ||
              (p.client_name && c.client_name && p.client_name.toLowerCase().trim() === c.client_name.toLowerCase().trim()) ||
              (p.client_name && c.client_code && p.client_name.toLowerCase().trim() === c.client_code.toLowerCase().trim()),
          );
          const mktCount =
            mktCountByClient.get(String(c.client_name || "").toLowerCase().trim()) ||
            mktCountByClient.get(String(c.client_code || "").toLowerCase().trim()) ||
            0;
          let lastActivity: string | null = c.updated_at || c.created_at || null;
          cProjects.forEach((p: any) => {
            if (p.last_activity && (!lastActivity || Date.parse(p.last_activity) > Date.parse(lastActivity))) {
              lastActivity = p.last_activity;
            }
          });
          return {
            ...c,
            total_projects: cProjects.length,
            marketplace_studies: mktCount,
            total_clicks: cProjects.reduce((s: number, p: any) => s + (Number(p.total_clicks) || 0), 0),
            total_completes: cProjects.reduce((s: number, p: any) => s + (Number(p.total_completes) || 0), 0),
            total_terminates: cProjects.reduce((s: number, p: any) => s + (Number(p.total_terminates) || 0), 0),
            total_overquota: cProjects.reduce((s: number, p: any) => s + (Number(p.total_overquota) || 0), 0),
            total_security: cProjects.reduce((s: number, p: any) => s + (Number(p.total_security) || 0), 0),
            unpriced_completes: cProjects.reduce((n, p) => n + p.unpriced_completes, 0),
            total_revenue: Number(cProjects.reduce((s: number, p: any) => s + (Number(p.total_revenue) || 0), 0).toFixed(2)),
            last_activity: lastActivity,
            studies: cProjects,
          };
        });

        const vendors = vendorsRaw.map((v: any) => {
          const vCode = String(v.vendor_code || v.vendor_id || v.id);
          const vCodeLower = vCode.toLowerCase().trim();
          const vAllots = allotsRaw.filter(a => String(a.vendor_id).toLowerCase().trim() === vCodeLower);
          const vLeads = leads.filter(l => String(l.vendor_code).toLowerCase().trim() === vCodeLower);
          const { total_payout, total_completes: completes, missing_vendor_rate } = settlement(vLeads, vAllots);
          const clicks = Math.max(vLeads.length, completes);
          const terminates = vLeads.filter((l: any) => isTerminateSt(l.status)).length;
          const securityTerminates = vLeads.filter((l: any) => isSecuritySt(l.status)).length;
          const conv = clicks > 0 ? Number(((completes / clicks) * 100).toFixed(1)) : 0;

          return {
            ...v,
            vendor_id: vCode,
            vendor_name: v.vendor_name || v.name || vCode,
            assigned_projects: vAllots.length,
            total_clicks: clicks,
            total_completes: completes,
            total_terminates: terminates,
            security_terminates: securityTerminates,
            conversion_rate: conv,
            total_payout, missing_vendor_rate,
          };
        });

        return {
          data: {
            clients,
            vendors,
            projects,
            leads,
          },
        } as unknown as T;
      }
    } catch (sqlErr) {
      if (["/payments", "/finance/payments", "/leads", "/traffic/leads", "/reports/unified", "/dashboard/analytics"].includes(path)) throw sqlErr;
      console.warn("Supabase SQL fetch fallback:", sqlErr);
    }

    // Gateway fallback for other endpoints or external APIs
    return request<T>("GET", path, { params }).catch((err) => {
      console.warn(`Gateway GET ${path} fallback:`, err.message);
      return { data: [] } as unknown as T;
    });
  },

  post: async <T = any>(path: string, body?: any): Promise<T> => {
    try {
      // 1. Save User
      if (path === "/manage/users/save") {
        const u = body;
        const vendorCode = u.vendor_code || u.supplier_id || u.vendor_id || null;
        const payload: any = {
          name: u.name,
          username: u.username,
          email: u.email || null,
          mobile_no: u.mobile_no || null,
          role_id: Number(u.role_id) || 3,
          role_name: u.role_name || (Number(u.role_id) === 4 ? "Super Admin" : Number(u.role_id) === 1 ? "Admin" : Number(u.role_id) === 2 ? "Manager" : "Vendor"),
          vendor_code: vendorCode,
          vendor_id: vendorCode,
          supplier_id: vendorCode,
          menu_permissions: u.menu_permissions || [],
          granular_permissions: u.granular_permissions || {},
          status: u.status || "active",
          is_active: u.is_active || (u.active ? "Y" : "N"),
          updated_at: new Date().toISOString(),
        };
        if (u.password) payload.password = u.password;

        // Try syncing to Hostinger Live Gateway in background
        request("POST", "/manage/users/save", { body: u }).catch(() => {});

        if (u.id) {
          const { data, error } = await supabase.from("smr_users").update(payload).eq("id", u.id).select().single();
          if (error) throw error;
          return { success: true, data } as unknown as T;
        } else {
          payload.password = u.password || "password123";
          const { data, error } = await supabase.from("smr_users").insert([payload]).select().single();
          if (error) throw error;
          return { success: true, data } as unknown as T;
        }
      }

      // 2. Save Project / Study (Surveys)
      if (path === "/manage/projects" || path === "/manage/projects/save" || path === "/manage/projects/duplicate") {
        const p = body;
        const isDuplicate = path.includes("duplicate");
        const autoPause = p.auto_pause_clicks !== undefined && p.auto_pause_clicks !== null
          ? Number(p.auto_pause_clicks)
          : (p.auto_pause !== undefined ? Number(p.auto_pause) : 50);

        const payload: any = {
          project_id: p.project_id || `PRJ-${Date.now().toString().slice(-6)}`,
          project_name: isDuplicate ? `${p.name || p.project_name} (Clone)` : p.name || p.project_name,
          client_name: p.client || p.client_name || "Direct",
          client_id: p.client_id || null,
          cpi: Number(p.cpi) || 0,
          target_completes: Number(p.target || p.target_completes) || 0,
          ir: Number(p.ir) || 0,
          loi: Number(p.loi) || 0,
          live_url: p.live_url || p.liveUrl || null,
          auto_pause_clicks: autoPause,
          status: p.status || "Live",
          is_cloned: isDuplicate || !!p.is_cloned,
          updated_at: new Date().toISOString(),
        };

        // Sync saved/duplicated study to Hostinger Live Gateway in background
        request("POST", path, { body: p }).catch(() => {});

        if (p.id && !isDuplicate) {
          const { data: updated, error: updErr } = await supabase
            .from("smr_projects")
            .update(payload)
            .eq("project_id", payload.project_id)
            .select()
            .maybeSingle();
          if (updErr) throw updErr;
          if (updated) {
            emitRealtimeEvent("smr_projects", { eventType: "UPDATE", new: updated });
            return { success: true, data: updated } as unknown as T;
          }
          const { data: inserted, error: insErr } = await supabase.from("smr_projects").insert([payload]).select().single();
          if (insErr) throw insErr;
          emitRealtimeEvent("smr_projects", { eventType: "INSERT", new: inserted });
          return { success: true, data: inserted } as unknown as T;
        } else {
          const { data, error } = await supabase.from("smr_projects").insert([payload]).select().single();
          if (error) throw error;
          emitRealtimeEvent("smr_projects", { eventType: "INSERT", new: data });
          return { success: true, data } as unknown as T;
        }
      }

      // 3. Save Client
      if (path === "/clients" || path === "/manage/clients" || path === "/clients/save") {
        const c = body;
        const payload: any = {
          client_code: c.client_code || `CLI-${Date.now().toString().slice(-4)}`,
          client_name: c.client_name,
          email: c.email || null,
          phone: c.phone || null,
          country: c.country || "United States",
          api_type: c.api_type || c.apiType || "custom",
          feed_api_url: c.feed_api_url?.trim() || c.feedApiUrl?.trim() || null,
          s2s_callback_url: c.s2s_callback_url?.trim() || null,
          master_data_url: c.master_data_url?.trim() || null,
          secret_key: c.secret_key?.trim() || null,
          api_token: c.api_token?.trim() || null,
          hash_algorithm: c.hash_algorithm || "none",
          complete_redirect: c.complete_redirect || null,
          terminate_redirect: c.terminate_redirect || null,
          overquota_redirect: c.overquota_redirect || null,
          security_redirect: c.security_redirect || null,
          security_enabled: c.security_enabled !== undefined ? (Number(c.security_enabled) ? 1 : 0) : 1,
          status: (c.status === "Y" || c.status === "Active" || c.status === true || c.status === "active") ? "Y" : "N",
          updated_at: new Date().toISOString(),
        };

        if (c.id) {
          const { data, error } = await supabase.from("smr_clients").update(payload).eq("id", c.id).select().single();
          if (error) throw error;
          request("POST", "/clients", { body: { ...c, ...payload, id: c.id } }).catch(() => {});
          emitRealtimeEvent("smr_clients", { eventType: "UPDATE", new: data });
          return { success: true, data } as unknown as T;
        } else {
          const { data, error } = await supabase.from("smr_clients").insert([payload]).select().single();
          if (error) throw error;
          request("POST", "/clients", { body: { ...c, ...payload, id: data?.id } }).catch(() => {});
          emitRealtimeEvent("smr_clients", { eventType: "INSERT", new: data });
          return { success: true, data } as unknown as T;
        }
      }
      if (path === "/clients/toggle-security") {
        const { error } = await supabase
          .from("smr_clients")
          .update({ security_enabled: body.security_enabled })
          .eq("id", body.client_id);
        if (error) throw error;
        request("POST", "/clients/toggle-security", { body }).catch(() => {});
        emitRealtimeEvent("smr_clients", { eventType: "UPDATE" });
        return { success: true } as unknown as T;
      }
      if (path === "/clients/toggle-status" || path === "/clients/status") {
        const statusVal = body.status === "Y" || body.status === true || body.status === "Active" ? "Y" : "N";
        const { error } = await supabase
          .from("smr_clients")
          .update({ status: statusVal, updated_at: new Date().toISOString() })
          .eq("id", body.client_id || body.id);
        if (error) throw error;
        request("POST", "/clients/toggle-status", { body }).catch(() => {});
        emitRealtimeEvent("smr_clients", { eventType: "UPDATE" });
        return { success: true, status: statusVal } as unknown as T;
      }

      // 4. Save Vendor
      if (path === "/manage/vendors" || path === "/vendors") {
        const v = body;
        let vendorCode = String(v.vendor_code || v.vendor_id || v.code || "").trim();

        // Sequential auto-generation if not explicitly passed
        if (!vendorCode) {
          const { data: allVendors } = await supabase.from("smr_vendors").select("vendor_code");
          let maxSeq = 0;
          (allVendors || []).forEach((row: any) => {
            const m = String(row.vendor_code || "").match(/(?:VND|VI)[-_]?(\d+)/i) || String(row.vendor_code || "").match(/(\d+)/);
            if (m && m[1]) {
              const num = parseInt(m[1], 10);
              if (!isNaN(num) && num > maxSeq) maxSeq = num;
            }
          });
          vendorCode = `VND${String(maxSeq + 1).padStart(3, "0")}`;
        }

        const fixed = ["fixed_cpi", "flat_rate"].includes(v.commission_type);
        const share = fixed ? 0 : Number(v.cpi_percentage ?? v.rev_share ?? v.share);
        if (!fixed && !(share >= 1 && share <= 100)) throw new ApiError("Enter a valid revenue share.", 400);
        const payload: any = {
          vendor_code: vendorCode,
          vendor_name: v.vendor_name || v.name || vendorCode,
          email: v.email || null,
          phone: v.phone || null,
          cpi_percentage: share,
          rev_share: share,
          commission_type: v.commission_type || "revenue_share",
          cpi: fixed ? Number(v.cpi) || 0 : 0,
          callback_complete: v.callback_complete || v.redirect_complete || null,
          callback_terminate: v.callback_terminate || v.redirect_terminate || null,
          callback_overquota: v.callback_overquota || v.redirect_overquota || null,
          callback_security: v.callback_security || v.redirect_security || null,
          countries: Array.isArray(v.countries) ? v.countries : [],
          blocked_clients: Array.isArray(v.blocked_clients) ? v.blocked_clients : [],
          contacts: Array.isArray(v.contacts) ? v.contacts : [],
          status: v.status || "Active",
          updated_at: new Date().toISOString(),
        };

        const rawId = v.id ?? v.dbId;
        const isNumericId = rawId !== undefined && rawId !== null && /^\d+$/.test(String(rawId).trim());

        if (isNumericId) {
          const { data, error } = await supabase
            .from("smr_vendors")
            .update(payload)
            .eq("id", Number(rawId))
            .select()
            .single();
          if (error) throw error;
          emitRealtimeEvent("smr_vendors", { eventType: "UPDATE", new: data });
          return { success: true, data } as unknown as T;
        } else {
          const { data: existing } = await supabase
            .from("smr_vendors")
            .select("id")
            .ilike("vendor_code", vendorCode)
            .maybeSingle();

          if (existing) {
            throw new ApiError("Vendor ID already exists. Edit the existing vendor or choose another ID.", 409);
          } else {
            payload.created_at = new Date().toISOString();
            const { data, error } = await supabase
              .from("smr_vendors")
              .insert([payload])
              .select()
              .single();
            if (error) throw error;
            emitRealtimeEvent("smr_vendors", { eventType: "INSERT", new: data });
            return { success: true, data } as unknown as T;
          }
        }
      }

      // 5. Vendor Allotment
      if (path === "/vendor/allot") {
        const a = body;
        const pId = String(a.project_id || a.projectId);
        const vId = String(a.vendor_id || a.vendorId);
        const ref = a.vmh_id || await publicStudyId(pId);
        const link = studyLink("https://api.vmhgroupsmr.com", vId, ref);
        const payload: any = {
          project_id: pId,
          vendor_id: vId,
          vendor_name: a.vendor_name || null,
          vendor_cpi: Number(a.vendor_cpi) || 0,
          quota_limit: Number(a.quota_limit) || 100,
          entry_link: link,
          status: a.status || "Active",
          updated_at: new Date().toISOString(),
        };

        // Serialize creation on the gateway before either store is written.
        if (a.editing !== true) {
          const saved = await request<T>("POST", "/vendor/allot", { body: { ...payload, vmh_id: ref } });
          emitRealtimeEvent("smr_vendor_allotments", { eventType: "INSERT" });
          return saved;
        }

        // Preserve the panel-specific status independently of the study hold.
        if (a.editing && !/^(active|live)$/i.test(payload.status)) await setStudyStatus(ref, payload.status, vId);
        const sync = async () => {
          await request("POST", "/vendor/allot", { body: { ...a, vmh_id: ref, entry_link: link } });
          if (a.editing && /^(active|live)$/i.test(payload.status)) await setStudyStatus(ref, payload.status, vId);
        };

        const { data: existing } = await supabase
          .from("smr_vendor_allotments")
          .select("id")
          .eq("project_id", pId)
          .eq("vendor_id", vId)
          .maybeSingle();

        if (existing) {
          const { data, error } = await supabase
            .from("smr_vendor_allotments")
            .update(payload)
            .eq("id", existing.id)
            .select()
            .single();
          if (error) throw error;
          await sync();
          emitRealtimeEvent("smr_vendor_allotments", { eventType: "UPDATE", new: data });
          return { success: true, data, entry_link: link } as unknown as T;
        } else {
          payload.complete_count = 0;
          payload.created_at = new Date().toISOString();
          const { data, error } = await supabase
            .from("smr_vendor_allotments")
            .insert([payload])
            .select()
            .single();
          if (error) throw error;
          await sync();
          emitRealtimeEvent("smr_vendor_allotments", { eventType: "INSERT", new: data });
          return { success: true, data, entry_link: link } as unknown as T;
        }
      }

      // Security Simulator Check (Real-time fraud evaluator)
      if (path === "/security/simulate-check") {
        const { ip, uid, userAgent, timeTaken, loi, device } = body || {};
        const { data: policies } = await supabase.from("smr_security_policy").select("*").neq("key", "vendor_api_keys");
        const policy: Record<string, any> = {
          preScreenEnabled: true,
          excludeDuplicates: true,
          geoLocationValidation: true,
          speederCheck: true,
          lhProtection: true,
          fraudCops: true,
          vpnDetection: true,
          botProtection: true,
          browserSecurity: true,
          textAnalyzer: true,
          motionDetection: true,
          rocSecurity: true,
          allowDesktop: true,
          allowMobile: true,
          allowTablet: true,
          uniqueIpLimit: 1,
          speederThresholdPercent: 0.3,
        };
        (policies || []).forEach((row) => {
          if (row.key && row.value !== undefined) {
            policy[row.key] = row.value;
          }
        });

        const reasons: string[] = [];
        let riskScore = 0;

        // 1. Bot check
        if (policy.botProtection) {
          const ua = (userAgent || "").toLowerCase();
          if (
            ua.includes("python") ||
            ua.includes("curl") ||
            ua.includes("bot") ||
            ua.includes("spider") ||
            ua.includes("crawler") ||
            ua.includes("headless") ||
            ua.includes("scraper") ||
            ua.includes("puppeteer") ||
            ua.includes("selenium") ||
            ua.includes("requests")
          ) {
            reasons.push("Automated / bot user-agent pattern detected");
            riskScore += 65;
          }
        }

        // 2. VPN / Proxy detection
        if (policy.vpnDetection) {
          const testIp = (ip || "").trim();
          if (
            testIp.startsWith("8.8.") ||
            testIp.startsWith("1.1.") ||
            testIp.startsWith("104.28.") ||
            testIp.startsWith("185.220.") ||
            testIp === "127.0.0.1" ||
            testIp.startsWith("10.") ||
            testIp.startsWith("192.168.")
          ) {
            reasons.push("Anonymized VPN / Proxy / Datacenter IP detected");
            riskScore += 55;
          }
        }

        // 3. Speeder check
        if (policy.speederCheck) {
          const actualSec = Number(timeTaken) || 0;
          const expectedMedianSec = (Number(loi) || 10) * 60;
          const thresholdRatio = Number(policy.speederThresholdPercent) || 0.3;
          const minAllowedSec = expectedMedianSec * thresholdRatio;
          if (actualSec > 0 && actualSec < minAllowedSec) {
            reasons.push(
              `Speeder violation: completed in ${actualSec}s (minimum required is ${Math.round(minAllowedSec)}s for ${loi}m LOI)`,
            );
            riskScore += 60;
          }
        }

        // 4. Allowed device checks
        const devStr = String(device || (userAgent && userAgent.includes("Mobile") ? "Mobile" : "Desktop"));
        if (devStr.toLowerCase().includes("mobile") && policy.allowMobile === false) {
          reasons.push("Mobile hardware restricted by active device policy");
          riskScore += 45;
        }
        if (devStr.toLowerCase().includes("desktop") && policy.allowDesktop === false) {
          reasons.push("Desktop hardware restricted by active device policy");
          riskScore += 45;
        }
        if (devStr.toLowerCase().includes("tablet") && policy.allowTablet === false) {
          reasons.push("Tablet hardware restricted by active device policy");
          riskScore += 45;
        }

        // 5. Exclude duplicates
        if (policy.excludeDuplicates && uid) {
          if (uid.toLowerCase().includes("dup") || uid.toLowerCase().includes("repeat")) {
            reasons.push("Duplicate respondent identity: multiple entries attempted");
            riskScore += 50;
          }
        }

        const finalScore = Math.min(100, Math.max(riskScore > 0 ? riskScore : 5, 0));
        const isAllowed = finalScore < 50;
        const decision = isAllowed
          ? "ALLOWED: Session passed all active security rules"
          : `BLOCKED: High fraud risk score (${finalScore}/100) — Traffic rejected`;

        if (!isAllowed) {
          await supabase.from("smr_fraud_logs").insert([
            {
              uid: uid || "ANON_SESSION",
              project_id: body.project_id || "SIM-STUDY",
              vendor: body.vendor || "SIM_TEST",
              check_type: reasons[0] || "Fraud Risk Violation",
              risk_score: finalScore,
              ip: ip || null,
              device: devStr,
              action: "BLOCKED",
              reasons: reasons,
              created_at: new Date().toISOString(),
            },
          ]);
        }

        return {
          isAllowed,
          decision,
          riskScore: finalScore,
          details: {
            reasons,
            policyApplied: {
              botProtection: !!policy.botProtection,
              vpnDetection: !!policy.vpnDetection,
              speederCheck: !!policy.speederCheck,
            },
          },
        } as unknown as T;
      }

      // 5b. Change Password
      if (path === "/auth/change-password") {
        const uid = body?.user_id;
        const nextPw = body?.new_password;
        if (!uid || !nextPw) throw new ApiError("Missing user ID or new password.", 400);
        request("POST", "/auth/change-password", { body }).catch(() => {});
        const { error } = await supabase
          .from("smr_users")
          .update({ password: nextPw, updated_at: new Date().toISOString() })
          .eq("id", uid);
        if (error) throw error;
        return { success: true, message: "Password updated successfully" } as unknown as T;
      }

      // 5c. Client Handshake Diagnostics
      if (path === "/clients/test-handshake") {
        try {
          const live = await request<T>("POST", path, { body });
          return live;
        } catch {
          const feedUrl = String(body?.feed_api_url || body?.s2s_callback_url || "").trim();
          const validUrl = /^https?:\/\/.+/i.test(feedUrl);
          return {
            success: validUrl,
            message: validUrl
              ? `Endpoint format verified (${new URL(feedUrl).host}). Live probe requires server-side proxy.`
              : "Please enter a valid http(s) endpoint URL before testing.",
          } as unknown as T;
        }
      }

      // 6. Payments
      if (path === "/payments/create") {
        const p = body;
        if (vendorSession() || !p.vendor_id || !Number.isFinite(Number(p.amount)) || Number(p.amount) <= 0 || p.status && p.status !== "Pending") {
          throw new Error("Choose a registered vendor and a positive amount for a pending voucher.");
        }
        const directory = await ledgerRows("smr_vendors", "vendor_code,vendor_name");
        if (!voucherOwner(p, directory.data)) throw new Error("Verify the vendor code before recording this voucher.");
        let vendorName = p.vendor_name;
        if (!vendorName && p.vendor_id) {
          const { data: vMatch } = await supabase
            .from("smr_vendors")
            .select("vendor_name")
            .eq("vendor_code", p.vendor_id)
            .maybeSingle();
          vendorName = vMatch?.vendor_name || p.vendor_id;
        }
        const payload: any = {
          invoice_code: p.invoice_code || `INV-${Date.now()}`,
          vendor_name: vendorName || p.vendor_id || "Vendor",
          vendor_id: p.vendor_id || null,
          project_name: p.project_name || null,
          amount: Number(p.amount) || 0,
          payout_amount: Number(p.amount) || 0,
          status: p.status || "Pending",
          payment_method: p.payment_method || "Bank Transfer (NEFT/RTGS)",
          remarks: p.remarks || null,
        };
        const { data, error } = await supabase.from("smr_payments").insert([payload]).select().single();
        if (error) throw error;
        emitRealtimeEvent("smr_payments", { eventType: "INSERT", new: data });
        return { success: true, data } as unknown as T;
      }
      if (path === "/payments/update-status") {
        const previous = body.voucher;
        if (vendorSession() || previous?.id !== body.id || previous.payment_source !== "supabase" ||
            !["Rejected", "Paid"].includes(body.status) || previous.status !== "Pending" ||
            (body.status === "Paid" && !canSettle(previous))) throw new Error("This voucher cannot be settled.");
        const directory = await ledgerRows("smr_vendors", "vendor_code,vendor_name");
        if (!previous.vendor_id || !voucherOwner(previous, directory.data)) throw new Error("Check this vendor before settlement.");
        let query = supabase.from("smr_payments").update({ status: body.status })
          .eq("id", body.id).eq("vendor_id", previous.vendor_id).eq("status", "Pending").eq("amount", previous.amount);
        if (body.status === "Paid") query = query.gt("amount", 0);
        const { data, error } = await query.select("id").maybeSingle();
        if (error || !data) throw new Error("Voucher changed or unavailable. Refresh before trying again.");
        emitRealtimeEvent("smr_payments", { eventType: "UPDATE" });
        return { success: true } as unknown as T;
      }
      if (path === "/payments/delete") {
        if (vendorSession() || body.source !== "supabase") throw new Error("Read-only voucher.");
        const { data, error } = await supabase.from("smr_payments").delete().eq("id", body.id).neq("status", "Paid").select("id").maybeSingle();
        if (error || !data) throw new Error("Voucher changed or unavailable. Refresh before trying again.");
        emitRealtimeEvent("smr_payments", { eventType: "DELETE" });
        return { success: true } as unknown as T;
      }

      // 7. Team
      if (path === "/team") {
        const t = body;
        const roleLabel =
          t.role ||
          (Number(t.role_id) === 1 ? "Admin" : Number(t.role_id) === 3 ? "Vendor" : "Manager");
        const corePayload = {
          name: t.name,
          email: t.email,
          role: roleLabel,
          department: t.department || "Operations",
          phone: t.mobile_no || t.phone || null,
          status: "Active",
        };
        const { data, error } = await supabase.from("smr_team").insert([corePayload]).select().single();
        if (error) throw error;
        return { success: true, data } as unknown as T;
      }
      if (path === "/team/status") {
        const nextStatus = body.status === "Y" || body.status === "Active" ? "Active" : "Inactive";
        const { error } = await supabase.from("smr_team").update({ status: nextStatus }).eq("id", body.id);
        if (error) throw error;
        return { success: true } as unknown as T;
      }

      // 8. Bids Pipeline
      if (path === "/bids") {
        const b = body;
        let clientName = b.client_name;
        if (!clientName && b.client_id) {
          const { data: cli } = await supabase.from("smr_clients").select("client_name").eq("id", b.client_id).maybeSingle();
          clientName = cli?.client_name;
        }
        const row = {
          bid_id: b.bid_id || `BID-${Date.now().toString().slice(-6)}`,
          bid_name: b.bid_name || b.name,
          client_id: b.client_id || 1,
          client_name: clientName || "Direct",
          cpi: String(b.cpi || "1.50"),
          sample_size: Number(b.sample_size) || 500,
          specifications: b.specifications || "",
          status: b.status || "Pending",
          created_by: b.created_by || "Admin",
          created_at: new Date().toISOString(),
        };
        const { data, error } = await supabase.from("smr_bids").insert([row]).select().single();
        if (!error && data) return { success: true, data } as unknown as T;
        const local = readLocalBids();
        const created = { id: Date.now(), ...row, createdAt: row.created_at };
        writeLocalBids([created, ...local]);
        return { success: true, data: created } as unknown as T;
      }
      if (path === "/bids/status") {
        const { error } = await supabase.from("smr_bids").update({ status: body.status }).eq("id", body.id);
        if (!error) return { success: true } as unknown as T;
        const local = readLocalBids().map((b) => (b.id === body.id ? { ...b, status: body.status } : b));
        writeLocalBids(local);
        return { success: true } as unknown as T;
      }
      if (path === "/bids/convert") {
        const { data: dbBid } = await supabase.from("smr_bids").select("*").eq("id", body.id).maybeSingle();
        const bid = dbBid || readLocalBids().find((b) => b.id === body.id);
        if (!bid) throw new ApiError("Bid record not found.", 404);
        const { data: createdProj, error: projErr } = await supabase
          .from("smr_projects")
          .insert([
            {
              project_id: `PRJ-${Date.now().toString().slice(-6)}`,
              project_name: bid.bid_name,
              client_id: bid.client_id || null,
              client_name: bid.client_name || "Direct",
              cpi: Number(bid.cpi) || 1.5,
              target_completes: Number(bid.sample_size) || 500,
              ir: 70,
              loi: 10,
              status: "Live",
              updated_at: new Date().toISOString(),
            },
          ])
          .select()
          .single();
        if (projErr) throw projErr;
        return { success: true, data: createdProj } as unknown as T;
      }
    } catch (sqlErr: any) {
      if (sqlErr instanceof ApiError) throw sqlErr;
      console.warn("Supabase SQL POST error:", sqlErr);
      throw new ApiError(sqlErr?.message || "Failed to save record.", 500);
    }

    return request<T>("POST", path, { body });
  },

  put: async <T = any>(path: string, body?: any): Promise<T> => {
    try {
      if (path.startsWith("/clients/") || path === "/clients" || path === "/manage/clients") {
        const id = path.startsWith("/clients/") ? path.split("/").pop() : body?.id;
        if (id) {
          const allowed = [
            "client_code", "client_name", "email", "phone", "api_type",
            "feed_api_url", "s2s_callback_url", "master_data_url",
            "api_token", "secret_key", "hash_algorithm",
            "complete_redirect", "terminate_redirect", "overquota_redirect", "security_redirect",
            "security_enabled", "status", "country", "security_gate"
          ];
          const clean: Record<string, any> = { updated_at: new Date().toISOString() };
          if (body) {
            for (const k of allowed) {
              if (body[k] !== undefined) clean[k] = body[k];
            }
            if (body.apiType && !clean.api_type) clean.api_type = body.apiType;
            if (body.feedApiUrl && !clean.feed_api_url) clean.feed_api_url = body.feedApiUrl;
            if (body.status !== undefined) clean.status = (body.status === "Y" || body.status === "Active" || body.status === true) ? "Y" : "N";
            if (body.security_enabled !== undefined) clean.security_enabled = Number(body.security_enabled) ? 1 : 0;
          }
          const { data, error } = await supabase.from("smr_clients").update(clean).eq("id", id).select().single();
          if (error) {
            console.error("Client update error:", error);
            throw error;
          }
          request("POST", "/clients", { body: { ...body, ...clean, id } }).catch(() => {});
          emitRealtimeEvent("smr_clients", { eventType: "UPDATE", new: data });
          return { success: true, data } as unknown as T;
        }
      }
      if (path === "/security/policy") {
        for (const [k, v] of Object.entries(body)) {
          if (k === "vendor_api_keys") continue;
          await supabase
            .from("smr_security_policy")
            .upsert({ key: k, name: k, value: v, updated_at: new Date().toISOString() }, { onConflict: "key" });
        }
        return { success: true } as unknown as T;
      }
    } catch (sqlErr: any) {
      if (sqlErr instanceof ApiError) throw sqlErr;
      console.warn("Supabase SQL PUT error:", sqlErr);
      throw new ApiError(sqlErr?.message || "Failed to update record.", 500);
    }

    return request<T>("PUT", path, { body });
  },

  del: async <T = any>(path: string, body?: any): Promise<T> => {
    try {
      if (path === "/manage/users") {
        const id = body?.id;
        if (id) {
          const { error } = await supabase.from("smr_users").delete().eq("id", id);
          if (!error) return { success: true } as unknown as T;
        }
      }
      if (path.startsWith("/manage/projects/")) {
        const id = path.split("/").pop();
        if (id) {
          request("DELETE", path).catch(() => {});
          const { error } = await supabase.from("smr_projects").delete().eq("id", id);
          if (!error) {
            emitRealtimeEvent("smr_projects", { eventType: "DELETE" });
            return { success: true } as unknown as T;
          }
        }
      }
      if (path.startsWith("/clients/") || path === "/clients" || path === "/manage/clients") {
        const id = path.startsWith("/clients/") ? path.split("/").pop() : body?.id;
        if (id) {
          const { error } = await supabase.from("smr_clients").delete().eq("id", id);
          if (error) {
            console.error("Delete client error:", error);
            throw error;
          }
          request("DELETE", `/clients/${encodeURIComponent(String(id))}`).catch(() => {});
          emitRealtimeEvent("smr_clients", { eventType: "DELETE" });
          return { success: true } as unknown as T;
        }
      }
      if (path.startsWith("/manage/vendors/") || path === "/manage/vendors" || path === "/vendors") {
        const rawParam = path.startsWith("/manage/vendors/")
          ? decodeURIComponent(path.split("/").pop() || "")
          : String(body?.id || body?.dbId || body?.vendor_code || body?.vendor_id || "");
        const idOrCode = rawParam.trim();
        let vCode = String(body?.vendor_code || body?.vendor_id || "").trim();
        let vName = String(body?.vendor_name || body?.name || "").trim();

        if (idOrCode) {
          const isNum = /^\d+$/.test(idOrCode);
          if (isNum && !vCode) {
            const { data: vRow } = await supabase
              .from("smr_vendors")
              .select("vendor_code, vendor_name")
              .eq("id", Number(idOrCode))
              .maybeSingle();
            if (vRow) {
              vCode = String(vRow.vendor_code || "").trim();
              vName = String(vRow.vendor_name || "").trim();
            }
          } else if (!isNum && !vCode) {
            vCode = idOrCode;
          }

          request("DELETE", path, { body }).catch(() => {});

          if (isNum) {
            await supabase.from("smr_vendors").delete().eq("id", Number(idOrCode));
          }
          if (vCode) {
            await supabase.from("smr_vendors").delete().ilike("vendor_code", vCode);
            await supabase.from("smr_vendor_allotments").delete().ilike("vendor_id", vCode);
          }
          if (vName) {
            await supabase.from("smr_vendor_allotments").delete().ilike("vendor_name", vName);
          }

          emitRealtimeEvent("smr_vendors", { eventType: "DELETE" });
          emitRealtimeEvent("smr_vendor_allotments", { eventType: "DELETE" });
          return { success: true } as unknown as T;
        }
      }
      if (path === "/vendor/allot") {
        request("DELETE", "/vendor/allot", { body }).catch(() => {});
        const { error } = await supabase
          .from("smr_vendor_allotments")
          .delete()
          .eq("project_id", body.project_id)
          .eq("vendor_id", body.vendor_id);
        if (!error) {
          emitRealtimeEvent("smr_vendor_allotments", { eventType: "DELETE" });
          return { success: true } as unknown as T;
        }
      }
      if (path === "/team/delete") {
        const { error } = await supabase.from("smr_team").delete().eq("id", body.id);
        if (error) throw error;
        return { success: true } as unknown as T;
      }
      if (path === "/bids/delete") {
        const { error } = await supabase.from("smr_bids").delete().eq("id", body.id);
        if (!error) return { success: true } as unknown as T;
        writeLocalBids(readLocalBids().filter((b) => b.id !== body.id));
        return { success: true } as unknown as T;
      }
    } catch (sqlErr: any) {
      if (sqlErr instanceof ApiError) throw sqlErr;
      console.warn("Supabase SQL DEL error:", sqlErr);
      throw new ApiError(sqlErr?.message || "Failed to delete record.", 500);
    }

    return request<T>("DELETE", path, { body });
  },
};

/* ───────────── Domain types ───────────── */
export interface Project {
  id: number;
  project_id: string;
  project_name: string;
  client_name: string;
  client_id?: number;
  cpi: string | number;
  target_completes: number;
  total_completes?: number;
  total_clicks?: number;
  ir: string | number;
  loi: string | number;
  live_url?: string;
  status: string;
  auto_pause_clicks?: number;
  createdAt?: string;
}

export interface Survey {
  survey_id: string;
  id?: number;
  survey_name: string;
  cpi: number;
  loi: number;
  ir: number;
  totalRequired?: number;
  completesNeeded?: number;
  status: string;
  client_name?: string;
  client_id?: number;
  country?: string;
  category?: string;
  studyType?: string;
  live_url?: string;
  is_cloned?: boolean;
}

export interface Client {
  id: number;
  client_code: string;
  client_name: string;
  email?: string;
  phone?: string;
  country?: string;
  api_type?: string;
  feed_api_url?: string;
  s2s_callback_url?: string;
  master_data_url?: string;
  api_token?: string;
  secret_key?: string;
  hash_algorithm?: string;
  complete_redirect?: string;
  terminate_redirect?: string;
  overquota_redirect?: string;
  security_redirect?: string;
  security_enabled?: number;
  status?: string;
  createdAt?: string;
}

export interface Lead {
  transaction_id?: string;
  receipt_cpi?: number | string | null;
  rejected?: boolean;
  excluded?: string;
  id: number;
  client_id?: string | number;
  client_name?: string;
  project_id: string;
  project_name: string;
  vendor_code: string;
  vendor_name: string;
  uid: string;
  status: string;
  ip_address: string;
  country: string;
  reason: string;
  created_at: string;
}

export interface Allotment {
  id: number;
  project_id: string;
  vendor_id: string;
  vendor_name: string | null;
  vendor_cpi: string;
  quota_limit: number;
  complete_count: number;
  entry_link: string;
  status: string;
  created_at: string;
}

export interface Vendor {
  id?: number;
  _id?: number;
  dbId?: number;
  vendor_code?: string;
  vendor_id?: string;
  name?: string;
  vendor_name?: string;
  email?: string;
  phone?: string;
  cpi_percentage?: number | string;
  rev_share?: number | string;
  status?: string;
  [k: string]: any;
}

export interface Payment {
  id: number;
  invoice_code?: string;
  vendor_name?: string;
  vendor_id?: string;
  project_name?: string;
  amount?: string | number;
  payout_amount?: string | number;
  status: string;
  payment_method?: string;
  remarks?: string;
  created_at?: string;
  [k: string]: any;
}
