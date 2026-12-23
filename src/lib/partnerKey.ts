import { assignedRef, studyLabels, studyTitle } from "./study.ts";
import { supabase } from "./supabase.ts";

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function isAccessKey32(val?: string | null): boolean {
  return /^[a-f0-9]{32}$/i.test(String(val || "").trim());
}

/** Compute lowercase hex HMAC-SHA256 digest (compatible with browser & Node Web Crypto). */
export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(message));
  return toHex(sig);
}

// Legacy invitations are exchanged for the public panel code. Browser pages
// never download the vendor credential map or derive credentials from a code.
export async function resolveVendorByAccessKey(input: string, opts: { strictKeyOnly?: boolean } = {}) {
  const value = String(input || "").trim();
  if (isAccessKey32(value)) {
    const response = await fetch("/api/supply/identify", {
      headers: { "access-key": value }, cache: "no-store", redirect: "error",
    });
    if (!response.ok) return null;
    return (await response.json()).vendor as { vendor_code: string; vendor_name: string };
  }
  if (!value || opts.strictKeyOnly) return null;
  const { data } = await supabase.from("smr_vendors").select("vendor_code,vendor_name,status");
  return data?.find(v => [v.vendor_code, v.vendor_name].some(x => String(x || "").trim().toLowerCase() === value.toLowerCase())) || null;
}

export interface SanitizedSupplyStudy {
  survey_id: string;
  survey_name: string;
  brand: "VMH GROUP";
  cpi: number;
  currency: "USD";
  loi: number;
  ir: number;
  quota_limit: number;
  completes: number;
  remaining_quota: number;
  country: string;
  status: "Live";
  entry_link: string;
}

/** Strict allowlist projection stripping all client names, client CPIs, margins, and upstream URLs. */
export async function buildSanitizedSupplyStudies(args: {
  vendorCode: string;
  accessKey: string;
  allots: any[];
  projects: any[];
  market?: any[];
  origin: string;
}): Promise<SanitizedSupplyStudy[]> {
  const { vendorCode, accessKey, allots, projects, market = [], origin } = args;
  const vLower = vendorCode.toLowerCase().trim();

  const projMap = new Map<string, any>();
  for (const p of projects) {
    const pid = String(p.project_id || "").trim();
    if (pid) projMap.set(pid.toLowerCase(), p);
  }

  const mktMap = new Map<string, any>();
  for (const m of market) {
    const pid = String(m.survey_id ?? m.SurveyId ?? m.project_id ?? m.id ?? "").trim();
    if (pid) mktMap.set(pid.toLowerCase(), m);
  }

  const out: SanitizedSupplyStudy[] = [];
  const seenRefs = new Set<string>();
  const labels = await studyLabels(allots.map(a => String(a.project_id || "")), typeof window === "undefined" ? "https://api.vmhgroupsmr.com" : "");

  for (const a of allots) {
    const avid = String(a.vendor_id || "").toLowerCase().trim();
    const avname = String(a.vendor_name || "").toLowerCase().trim();
    if (avid !== vLower && avname !== vLower) continue;

    const allotActive = !a.status || ["active", "live"].includes(String(a.status).toLowerCase().trim());
    if (!allotActive) continue;

    const pid = String(a.project_id || "").trim();
    if (!pid) continue;

    const p = projMap.get(pid.toLowerCase());
    if (p && p.status && !["live", "active"].includes(String(p.status).toLowerCase().trim())) {
      continue;
    }

    const m = mktMap.get(pid.toLowerCase()) || mktMap.get((labels.get(pid) || "").toLowerCase());
    const quotaLimit = Number(a.quota_limit) > 0 ? Number(a.quota_limit) : 100;
    const completes = Math.max(0, Number(a.complete_count) || 0);
    const remaining = Math.max(0, quotaLimit - completes);
    const vendorCpi = Number((Number(a.vendor_cpi) || 0).toFixed(2));
    const loi = Number(p?.loi ?? m?.loi ?? m?.LOI) || 10;
    const ir = Number(p?.ir ?? m?.ir ?? m?.IR) || 70;

    const ref = assignedRef(a) || labels.get(pid);
    if (!ref || seenRefs.has(ref)) continue;
    seenRefs.add(ref);
    out.push({
      survey_id: ref,
      survey_name: studyTitle,
      brand: "VMH GROUP",
      cpi: vendorCpi,
      currency: "USD",
      loi,
      ir,
      quota_limit: quotaLimit,
      completes,
      remaining_quota: remaining,
      country: String(p?.country || m?.country || "US"),
      status: "Live",
      entry_link: `${origin}/#/prescreener?pid=${encodeURIComponent(ref)}&vid=${encodeURIComponent(vendorCode)}&uid=[RESPONDENT_ID]`,
    });
  }

  return out;
}
