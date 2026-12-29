import { classifyOutcomes, invalidUid, isCompleteSt, isTestUid } from "./settlement";
import { marketRef, studyTitle } from "./study";
import { supabase } from "./supabase";
import { api } from "./api";
import { emitRealtimeEvent } from "./useRealtime";
import { num } from "./utils";

export interface SecurityPolicyConfig {
  preScreenEnabled: boolean;
  excludeDuplicates: boolean;
  geoLocationValidation: boolean;
  dynamicThanksUrl: boolean;
  verifyEmail: boolean;
  speederCheck: boolean;
  lhProtection: boolean;
  fraudCops: boolean;
  vpnDetection: boolean;
  botProtection: boolean;
  browserSecurity: boolean;
  textAnalyzer: boolean;
  motionDetection: boolean;
  rocSecurity: boolean;
  offLocationHour: boolean;
  excludeGroup: boolean;
  allowDesktop: boolean;
  allowMobile: boolean;
  allowTablet: boolean;
  uniqueIpLimit: number;
  speederThresholdPercent: number;
}

export const DEFAULT_SECURITY_POLICY: SecurityPolicyConfig = {
  preScreenEnabled: true,
  excludeDuplicates: true,
  geoLocationValidation: true,
  dynamicThanksUrl: false,
  verifyEmail: false,
  speederCheck: true,
  lhProtection: true,
  fraudCops: true,
  vpnDetection: true,
  botProtection: true,
  browserSecurity: true,
  textAnalyzer: false,
  motionDetection: false,
  rocSecurity: false,
  offLocationHour: false,
  excludeGroup: false,
  allowDesktop: true,
  allowMobile: true,
  allowTablet: true,
  uniqueIpLimit: 1,
  speederThresholdPercent: 0.3,
};

/**
 * Load global Security & Fraud policy from Supabase `smr_security_policy`
 */
export async function getSecurityPolicy(): Promise<SecurityPolicyConfig> {
  const policy: SecurityPolicyConfig = { ...DEFAULT_SECURITY_POLICY };
  try {
    const { data: rows } = await supabase.from("smr_security_policy").select("key, value").neq("key", "vendor_api_keys");
    (rows || []).forEach((r: any) => {
      if (r.key && r.value !== undefined && r.key in policy) {
        (policy as any)[r.key] = r.value;
      }
    });
  } catch (e) {
    console.warn("Could not load smr_security_policy, using defaults:", e);
  }
  return policy;
}

/**
 * Look up project's client security & hashing settings
 */
export async function getStudyClientConfig(pid: string): Promise<{
  securityEnabled: boolean;
  loi: number;
  hashAlgorithm: string;
  secretKey: string;
}> {
  const defaults = { securityEnabled: true, loi: 10, hashAlgorithm: "none", secretKey: "" };
  if (!pid || marketRef(pid)) return defaults;

  try {
    let { data: proj } = await supabase
      .from("smr_projects")
      .select("project_id, loi, client_id, client_name")
      .eq("project_id", pid)
      .maybeSingle();

    if (!proj) {
      try {
        const prjRes = await api.get<{ data: any[] }>("/manage/projects");
        proj = (prjRes.data || []).find((p: any) => String(p.project_id || "").toLowerCase() === pid.toLowerCase()) || null;
      } catch {}
    }

    if (!proj) return defaults;

    const loi = num(proj.loi, 10) || 10;
    let client: any = null;

    if (proj.client_id) {
      const { data: cById } = await supabase
        .from("smr_clients")
        .select("security_enabled, hash_algorithm, secret_key")
        .eq("id", proj.client_id)
        .maybeSingle();
      client = cById;
    }
    if (!client && proj.client_name) {
      const { data: cByName } = await supabase
        .from("smr_clients")
        .select("security_enabled, hash_algorithm, secret_key")
        .eq("client_name", proj.client_name)
        .maybeSingle();
      client = cByName;
    }

    return {
      securityEnabled: client ? Number(client.security_enabled ?? 1) !== 0 : true,
      loi,
      hashAlgorithm: String(client?.hash_algorithm || "none").toLowerCase(),
      secretKey: String(client?.secret_key || ""),
    };
  } catch {
    return defaults;
  }
}

export function detectHardwareDevice(userAgent?: string): "Desktop" | "Mobile" | "Tablet" {
  const ua = (userAgent || (typeof navigator !== "undefined" ? navigator.userAgent : "")).toLowerCase();
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) return "Tablet";
  if (/mobile|iphone|ipod|android|blackberry|iemobile|opera mini/i.test(ua)) return "Mobile";
  return "Desktop";
}

async function logSecurityBlock(params: {
  pid: string;
  vid: string;
  uid: string;
  reason: string;
  checkType: string;
  riskScore: number;
  device: string;
}): Promise<void> {
  try {
    await supabase.from("smr_fraud_logs").insert([
      {
        project_id: params.pid,
        vendor: params.vid || "Direct",
        uid: params.uid,
        reasons: params.reason,
        check_type: params.checkType,
        risk_score: params.riskScore,
        device: params.device,
        action: "BLOCKED",
        created_at: new Date().toISOString(),
      },
    ]);
  } catch {}
}

/**
 * Real-time Live Entrance Security Gate (runs on Prescreener entry)
 */
export async function evaluateLiveEntranceSecurity(opts: {
  pid: string;
  vid: string;
  uid: string;
  isTest?: boolean;
}): Promise<{
  allowed: boolean;
  reason?: string;
  checkType?: string;
  riskScore: number;
  policy: SecurityPolicyConfig;
  clientSecurityEnabled: boolean;
}> {
  const [policy, clientCfg] = await Promise.all([
    getSecurityPolicy(),
    getStudyClientConfig(opts.pid),
  ]);
  const device = detectHardwareDevice();

  // 1. Always respect existing explicit block records in smr_fraud_logs
  try {
    const { data: existingFraud } = await supabase
      .from("smr_fraud_logs")
      .select("id, reasons, check_type")
      .eq("uid", opts.uid)
      .eq("project_id", opts.pid)
      .limit(1)
      .maybeSingle();

    if (existingFraud) {
      return {
        allowed: false,
        reason: existingFraud.reasons || existingFraud.check_type || "Session previously flagged by security gate",
        checkType: existingFraud.check_type || "Security Block",
        riskScore: 90,
        policy,
        clientSecurityEnabled: clientCfg.securityEnabled,
      };
    }
  } catch {}

  if (!clientCfg.securityEnabled || opts.isTest) {
    return {
      allowed: true,
      riskScore: 5,
      policy,
      clientSecurityEnabled: clientCfg.securityEnabled,
    };
  }

  // 2. Bot & Browser Integrity Check
  if (policy.botProtection || policy.browserSecurity) {
    const ua = (typeof navigator !== "undefined" ? navigator.userAgent : "").toLowerCase();
    const isWebDriver = typeof navigator !== "undefined" && Boolean((navigator as any).webdriver);
    const botPattern = /(python-requests|curl\/|wget|bot|spider|crawler|headlesschrome|puppeteer|selenium|playwright|scraper)/i.test(ua);

    if ((policy.botProtection && (isWebDriver || botPattern)) || (policy.browserSecurity && isWebDriver)) {
      const reason = isWebDriver
        ? "Automated browser / WebDriver marker detected"
        : "Automated bot user-agent detected";
      await logSecurityBlock({
        pid: opts.pid,
        vid: opts.vid,
        uid: opts.uid,
        reason,
        checkType: "Bot / Browser Security",
        riskScore: 95,
        device,
      });
      return {
        allowed: false,
        reason,
        checkType: "Bot / Browser Security",
        riskScore: 95,
        policy,
        clientSecurityEnabled: true,
      };
    }
  }

  // 3. Hardware Device Policy Check
  if (
    (device === "Desktop" && policy.allowDesktop === false) ||
    (device === "Mobile" && policy.allowMobile === false) ||
    (device === "Tablet" && policy.allowTablet === false)
  ) {
    const reason = `${device} devices are restricted by active study security policy`;
    await logSecurityBlock({
      pid: opts.pid,
      vid: opts.vid,
      uid: opts.uid,
      reason,
      checkType: "Device Policy Block",
      riskScore: 80,
      device,
    });
    return {
      allowed: false,
      reason,
      checkType: "Device Policy Block",
      riskScore: 80,
      policy,
      clientSecurityEnabled: true,
    };
  }

  // 4. Duplicate Respondent Check against smr_leads
  if (policy.excludeDuplicates && opts.uid) {
    try {
      const { data: priorLeads } = await supabase
        .from("smr_leads")
        .select("id, status, created_at")
        .eq("uid", opts.uid)
        .eq("project_id", opts.pid)
        .limit(3);

      const hasDuplicate = (priorLeads || []).some((l: any) => {
        const st = String(l.status || "").toLowerCase();
        if (st && st !== "pending") return true;
        // Pending within last 24h is also duplicate entry
        const ageMs = l.created_at ? Date.now() - Date.parse(l.created_at) : 0;
        return ageMs >= 0 && ageMs < 86400000;
      });

      if (hasDuplicate) {
        const reason = "Duplicate respondent session: already attempted this study";
        await logSecurityBlock({
          pid: opts.pid,
          vid: opts.vid,
          uid: opts.uid,
          reason,
          checkType: "Duplicate Check",
          riskScore: 85,
          device,
        });
        return {
          allowed: false,
          reason,
          checkType: "Duplicate Check",
          riskScore: 85,
          policy,
          clientSecurityEnabled: true,
        };
      }
    } catch {}
  }

  return {
    allowed: true,
    riskScore: 5,
    policy,
    clientSecurityEnabled: true,
  };
}

/**
 * Evaluate Speeder Check on Survey Complete (Status 10)
 */
export async function checkSpeederOnComplete(opts: {
  pid: string;
  vid: string;
  uid: string;
  isTest?: boolean;
}): Promise<{ isSpeeder: boolean; elapsedSec: number; minRequiredSec: number }> {
  if (opts.isTest || !opts.uid || !opts.pid) {
    return { isSpeeder: false, elapsedSec: 0, minRequiredSec: 0 };
  }

  try {
    const [policy, clientCfg] = await Promise.all([
      getSecurityPolicy(),
      getStudyClientConfig(opts.pid),
    ]);

    if (!policy.speederCheck || !clientCfg.securityEnabled) {
      return { isSpeeder: false, elapsedSec: 0, minRequiredSec: 0 };
    }

    const { data: lead } = await supabase
      .from("smr_leads")
      .select("created_at")
      .eq("uid", opts.uid)
      .eq("project_id", opts.pid)
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!lead?.created_at) {
      return { isSpeeder: false, elapsedSec: 0, minRequiredSec: 0 };
    }

    const startMs = Date.parse(lead.created_at);
    if (Number.isNaN(startMs)) {
      return { isSpeeder: false, elapsedSec: 0, minRequiredSec: 0 };
    }

    const elapsedSec = Math.max(1, Math.floor((Date.now() - startMs) / 1000));
    const thresholdRatio = Number(policy.speederThresholdPercent) || 0.3;
    const minRequiredSec = Math.round(clientCfg.loi * 60 * thresholdRatio);

    if (minRequiredSec > 0 && elapsedSec < minRequiredSec) {
      const reason = `Speeder Violation: completed in ${elapsedSec}s (minimum ${minRequiredSec}s for ${clientCfg.loi}m LOI)`;
      await logSecurityBlock({
        pid: opts.pid,
        vid: opts.vid,
        uid: opts.uid,
        reason,
        checkType: "Speeder Check",
        riskScore: 95,
        device: detectHardwareDevice(),
      });
      return { isSpeeder: true, elapsedSec, minRequiredSec };
    }

    return { isSpeeder: false, elapsedSec, minRequiredSec };
  } catch {
    return { isSpeeder: false, elapsedSec: 0, minRequiredSec: 0 };
  }
}

function bytesToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function computeWebCryptoHash(algorithm: string, message: string, secretKey: string): Promise<string | null> {
  if (typeof window === "undefined" || !window.crypto?.subtle) return null;
  const enc = new TextEncoder();
  const alg = algorithm.toLowerCase();

  try {
    if (alg === "hmac-sha256" || alg === "hmac_sha256") {
      const key = await window.crypto.subtle.importKey(
        "raw",
        enc.encode(secretKey),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const sig = await window.crypto.subtle.sign("HMAC", key, enc.encode(message));
      return bytesToHex(sig);
    }
    if (alg === "sha256" || alg === "sha-256") {
      const digest = await window.crypto.subtle.digest("SHA-256", enc.encode(message));
      return bytesToHex(digest);
    }
    if (alg === "sha512" || alg === "sha-512") {
      const digest = await window.crypto.subtle.digest("SHA-512", enc.encode(message));
      return bytesToHex(digest);
    }
  } catch {}
  return null;
}

/**
 * Sign an outbound URL or template containing [HASH] using Web Crypto if client algorithm is supported
 */
export async function signUrlIfNeeded(url: string, pid: string, uid: string): Promise<string> {
  if (!url || !/\[HASH\]|\{\{HASH\}\}/i.test(url)) return url;
  const cfg = await getStudyClientConfig(pid);
  if (!cfg.secretKey || cfg.hashAlgorithm === "none") {
    return url.replace(/(\?|&)?(hash|sig)=\[HASH\]/gi, "").replace(/\[HASH\]|\{\{HASH\}\}/gi, "");
  }
  const cleanBase = url.replace(/(\?|&)?(hash|sig)=(\[HASH\]|\{\{HASH\}\})/gi, "");
  const payload = cfg.hashAlgorithm.includes("hmac") ? cleanBase : `${cleanBase}${cfg.secretKey}`;
  const hex = await computeWebCryptoHash(cfg.hashAlgorithm, payload, cfg.secretKey);
  if (!hex) {
    // Fallback digest if client uses SHA3-256/MD5 (full SHA3-256 requires server-side PHP/Edge)
    const fallbackHex = await computeWebCryptoHash("sha256", `${uid}${cfg.secretKey}`, cfg.secretKey);
    return url.replace(/\[HASH\]|\{\{HASH\}\}/gi, fallbackHex || "");
  }
  return url.replace(/\[HASH\]|\{\{HASH\}\}/gi, hex);
}

/**
 * Verify an incoming callback's redirect hash (`&hash=`, `&sig=`, `&hmac=`) against the client's configured algorithm & secret key
 */
export async function verifyIncomingRedirectHash(opts: {
  pid: string;
  vid: string;
  uid: string;
  fullUrl: string;
  providedHash: string;
}): Promise<{ checked: boolean; valid: boolean; reason?: string }> {
  if (!opts.providedHash) {
    return { checked: false, valid: true };
  }

  const cfg = await getStudyClientConfig(opts.pid);
  if (!cfg.secretKey || !cfg.hashAlgorithm || cfg.hashAlgorithm === "none") {
    return { checked: false, valid: true };
  }

  // SHA3-256 and MD5 are not supported natively by browser SubtleCrypto (handled by PHP server gateway)
  if (cfg.hashAlgorithm.includes("sha3") || cfg.hashAlgorithm.includes("md5")) {
    return { checked: false, valid: true };
  }

  const provided = opts.providedHash.trim().toLowerCase();
  const urlWithEmptyHash = opts.fullUrl.replace(/([?&](?:hash|sig|signature|hmac)=)[^&#]*/gi, "$1");
  const baseWithoutHash = opts.fullUrl.replace(/([?&])(hash|sig|signature|hmac)=[^&]*/gi, "").replace(/[?&]$/, "");
  const candidates = cfg.hashAlgorithm.includes("hmac")
    ? [urlWithEmptyHash, baseWithoutHash, opts.uid, `${opts.uid}:${opts.pid}`]
    : [
        `${baseWithoutHash}${cfg.secretKey}`,
        `${opts.uid}${cfg.secretKey}`,
        `${cfg.secretKey}${opts.uid}`,
        `${opts.uid}:${opts.pid}:${cfg.secretKey}`,
      ];

  for (const msg of candidates) {
    const computed = await computeWebCryptoHash(cfg.hashAlgorithm, msg, cfg.secretKey);
    if (computed && computed.toLowerCase() === provided) {
      return { checked: true, valid: true };
    }
  }

  const reason = `Redirect URL hash signature mismatch (${cfg.hashAlgorithm.toUpperCase()})`;
  await logSecurityBlock({
    pid: opts.pid,
    vid: opts.vid,
    uid: opts.uid,
    reason,
    checkType: "Redirect Hash Verification",
    riskScore: 95,
    device: detectHardwareDevice(),
  });
  return { checked: true, valid: false, reason };
}

/**
 * Retrieve the list of study IDs already attempted by this respondent UID
 */
export function getAttemptedStudies(uid: string): string[] {
  try {
    const raw = sessionStorage.getItem(`smr_attempted_${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    }
  } catch {}
  return [];
}

/**
 * Mark a study ID as attempted by this respondent UID
 */
export function markStudyAttempted(uid: string, pid: string): void {
  if (!uid || !pid) return;
  try {
    const existing = getAttemptedStudies(uid);
    if (!existing.includes(String(pid))) {
      existing.push(String(pid));
      sessionStorage.setItem(`smr_attempted_${uid}`, JSON.stringify(existing));
    }
  } catch {}
}

/**
 * Track an entrance / click for a study and automatically enforce the auto-pause condition:
 * If a study reaches `auto_pause_clicks` (default 50, or user configured limit like 10, 30, etc.)
 * with 0 completes, automatically set status to "Pause"!
 */
export async function recordStudyClickAndCheckAutoPause(
  pid: string,
  vid: string,
  uid: string,
): Promise<{ autoPaused: boolean; isLive: boolean; clicks: number; autoPauseLimit: number; liveUrl?: string }> {
  markStudyAttempted(uid, pid);

  let resolvedProjectName = pid;
  let resolvedLiveUrl: string | undefined = undefined;
  let currentClicks = 1;
  let autoPauseLimit = 50;
  let shouldAutoPause = false;
  let isLive = true;

  try {
    if (marketRef(pid)) {
      resolvedProjectName = studyTitle;
      resolvedLiveUrl = "/api/index.php?route=survey/launch";
    } else {
      // 1. Fetch current study state from smr_projects, fallback to merged Gateway projects
      const { data: proj } = await supabase
        .from("smr_projects")
        .select("id, project_id, project_name, status, auto_pause_clicks, live_url")
        .eq("project_id", pid)
        .maybeSingle();

      if (proj) {
        resolvedProjectName = proj.project_name || pid;
        resolvedLiveUrl = proj.live_url || undefined;
        autoPauseLimit = num(proj.auto_pause_clicks, 50);

        const { data: pLeads } = await supabase
          .from("smr_leads")
          .select("id,status,uid,project_id,vendor_code,created_at,reason")
          .eq("project_id", pid);
        const existingClicks = Array.isArray(pLeads) ? pLeads.length : 0;
        const currentCompletes = Array.isArray(pLeads)
          ? classifyOutcomes(pLeads).filter(l => isCompleteSt(l.status)).length
          : 0;
        currentClicks = existingClicks + 1;

        shouldAutoPause =
          autoPauseLimit > 0 &&
          currentClicks >= autoPauseLimit &&
          currentCompletes === 0 &&
          proj.status === "Live";

        isLive = !shouldAutoPause && (!proj.status || ["live", "active"].includes(String(proj.status).toLowerCase()));

        // 2. Auto-pause study if threshold reached with 0 completes
        if (shouldAutoPause) {
          console.warn(`[Auto-Pause Triggered] Study #${pid} reached ${currentClicks} clicks with 0 completes (limit: ${autoPauseLimit}). Auto-pausing study.`);
          await supabase
            .from("smr_projects")
            .update({
              status: "Pause",
              updated_at: new Date().toISOString(),
            })
            .eq("project_id", pid);
          emitRealtimeEvent("smr_projects", { eventType: "UPDATE" });
        }
      } else {
        try {
          const prjRes = await api.get<{ data: any[] }>("/manage/projects");
          const gwMatch = (prjRes.data || []).find((p: any) => String(p.project_id || "").toLowerCase() === pid.toLowerCase());
          if (gwMatch) {
            resolvedProjectName = gwMatch.project_name || gwMatch.survey_name || pid;
            resolvedLiveUrl = gwMatch.live_url || gwMatch.liveUrl || undefined;
            currentClicks = num(gwMatch.total_clicks, 0) + 1;
            autoPauseLimit = num(gwMatch.auto_pause_clicks, 50);
            isLive = !gwMatch.status || ["live", "active"].includes(String(gwMatch.status).toLowerCase());
          }
        } catch {}
      }
    }

    // 3. Always record click in smr_leads using exact schema columns
    try {
      const now = new Date().toISOString();
      await supabase.from("smr_leads").insert([
        {
          project_id: pid,
          project_name: resolvedProjectName,
          vendor_code: vid || "Direct",
          vendor_name: vid || "Direct",
          uid,
          status: "Pending",
          ip_address: "Live Session",
          country: "—",
          created_at: now,
        },
      ]);
      emitRealtimeEvent("smr_leads", { eventType: "INSERT" });
    } catch (leadErr) {
      console.warn("Could not insert smr_lead record:", leadErr);
    }

    return {
      autoPaused: shouldAutoPause,
      isLive,
      clicks: currentClicks,
      autoPauseLimit,
      liveUrl: resolvedLiveUrl,
    };
  } catch (e) {
    console.warn("Click tracking error:", e);
    return { autoPaused: false, isLive: true, clicks: 1, autoPauseLimit: 50 };
  }
}

/**
 * Record a successful completion (Status 10) in smr_leads & smr_vendor_allotments (idempotent)
 */
export async function recordStudyComplete(pid: string, vid: string, uid: string): Promise<void> {
  if (!pid || invalidUid(uid) || isTestUid(uid)) return;
  markStudyAttempted(uid, pid);

  try {
    // A browser refresh or an untracked callback must not create a paid response.
    const { data: attempts, error } = await supabase.from("smr_leads")
      .select("id,status").eq("uid", uid).eq("project_id", pid)
      .eq("vendor_code", vid || "Direct").order("id", { ascending: false });
    if (error || !attempts?.length || attempts.some(l => isCompleteSt(l.status))) return;
    const existingLead = attempts[0];
    if (!/^pending$/i.test(existingLead.status)) return;
    const now = new Date().toISOString();
    const { data: updated } = await supabase.from("smr_leads")
      .update({ status: "Complete", reason: "Client verified complete" })
      .eq("id", existingLead.id).eq("status", existingLead.status).select("id").maybeSingle();
    if (!updated) return;

    // 3. Increment complete_count in smr_vendor_allotments idempotently if vid is present
    if (vid) {
      const query = supabase.from("smr_vendor_allotments")
        .select("id, complete_count")
        .ilike("vendor_id", vid);
      const { data: allot } = await (marketRef(pid)
        ? query.or(`project_id.eq.${pid},entry_link.like.*/project/${pid}?*`)
        : query.eq("project_id", pid)).maybeSingle();

      if (allot) {
        const newAllotComp = num(allot.complete_count, 0) + 1;
        await supabase
          .from("smr_vendor_allotments")
          .update({
            complete_count: newAllotComp,
            updated_at: now,
          })
          .eq("id", allot.id);
      }
    }

    emitRealtimeEvent("smr_leads", { eventType: "UPDATE" });
    emitRealtimeEvent("smr_vendor_allotments", { eventType: "UPDATE" });
    emitRealtimeEvent("smr_projects", { eventType: "UPDATE" });
  } catch (err) {
    console.warn("recordStudyComplete error:", err);
  }
}

/**
 * Record a disqualification (Terminate 20, Quota Full 30, Security 40)
 */
export async function recordStudyDisqualify(
  pid: string,
  vid: string,
  uid: string,
  status: "20" | "30" | "40",
  reason?: string,
): Promise<boolean> {
  markStudyAttempted(uid, pid);

  const statusName = status === "20" ? "Terminate" : status === "30" ? "Overquota" : "Security";

  try {
    const uidLow = String(uid || "").trim().toLowerCase();
    const isPlaceholder =
      !uidLow ||
      ["[identifier]", "[uid]", "[rid]", "[respondent_id]", "resp-online", "unknown"].includes(uidLow);
    if (isPlaceholder || invalidUid(uid)) return false;

    const now = new Date().toISOString();
    const { data: existingLead, error: lookupError } = await supabase
      .from("smr_leads")
      .select("id,status")
      .eq("vendor_code", vid || "Direct")
      .eq("uid", uid)
      .eq("project_id", pid)
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupError || isCompleteSt(existingLead?.status)) return false;
    if (existingLead) {
      const { error } = await supabase
        .from("smr_leads")
        .update({
          status: statusName,
          reason: reason || null,
        })
        .eq("id", existingLead.id).eq("status", existingLead.status);
      if (error) return false;
    } else {
      const { error } = await supabase.from("smr_leads").insert([
        {
          project_id: pid,
          project_name: pid,
          vendor_code: vid || "Direct",
          vendor_name: vid || "Direct",
          uid,
          status: statusName,
          reason: reason || null,
          ip_address: "Live Session",
          country: "—",
          created_at: now,
        },
      ]);
      if (error) return false;
    }
    emitRealtimeEvent("smr_leads", { eventType: "UPDATE" });
  } catch { return false; }

  // Also log security flags if status 40
  if (status === "40") {
    try {
      await supabase.from("smr_fraud_logs").insert([
        {
          project_id: pid,
          vendor: vid || "Unknown",
          uid,
          reasons: reason || "Security Policy Gate Block",
          check_type: "Waterfall Security Block",
          risk_score: 85,
          action: "BLOCKED",
          created_at: new Date().toISOString(),
        },
      ]);
    } catch {}
  }
  return true;
}

// The gateway uses the same vendor-specific inventory and quota checks as the supply API.
export async function findNextAvailableStudy(currentPid: string, vid: string, uid: string) {
  if (!vid || invalidUid(uid)) return null;
  const attempted = [...new Set([currentPid, ...getAttemptedStudies(uid)].filter(Boolean))];
  const result = await api.post<{ next: string | null }>("/survey/next", { vendor: vid, uid, attempted });
  if (result.next === null) return null;
  if (!result.next || !/^VMH[A-Z0-9_-]+$/i.test(result.next)) throw new Error("Invalid survey reference.");
  if (attempted.includes(result.next)) return null;
  return result.next;
}
