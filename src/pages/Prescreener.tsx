import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, AlertTriangle, RefreshCw, ShieldCheck, ArrowRight, Laptop, Smartphone, Tablet } from "lucide-react";
import { supabase } from "../lib/supabase";
import {
  recordStudyClickAndCheckAutoPause,
  findNextAvailableStudy,
  markStudyAttempted,
  evaluateLiveEntranceSecurity,
  signUrlIfNeeded,
  DEFAULT_SECURITY_POLICY,
  type SecurityPolicyConfig,
} from "../lib/waterfall";
import { isAccessKey32, resolveVendorByAccessKey } from "../lib/partnerKey";

const DEVICE_OPTIONS = [
  { id: "desktop", label: "Laptop / Desktop Computer", icon: Laptop },
  { id: "mobile", label: "Smartphone (iOS or Android)", icon: Smartphone },
  { id: "tablet", label: "Tablet / iPad", icon: Tablet },
];

export function Prescreener() {
  // A waterfall can change just the query in the hash while this route stays mounted.
  const [entry, setEntry] = useState(0);
  useEffect(() => {
    const reset = () => setEntry(n => n + 1);
    const restore = (event: PageTransitionEvent) => { if (event.persisted) reset(); };
    window.addEventListener("hashchange", reset);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("hashchange", reset);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  return <SurveySession key={entry} />;
}

function SurveySession() {
  const [agreed, setAgreed] = useState(false);
  const active = useRef(true);
  const redirectTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      window.clearTimeout(redirectTimer.current);
    };
  }, []);
  // Step 0: Age (manual input), Step 1: Gender (dropdown), Step 2: Device (selection)
  const [step, setStep] = useState<number>(0);
  const [ageInput, setAgeInput] = useState<string>("");
  const [ageError, setAgeError] = useState<string>("");
  const [genderInput, setGenderInput] = useState<string>("");
  const [genderError, setGenderError] = useState<string>("");
  const [selectedDevice, setSelectedDevice] = useState<string>("");
  const [blockReason, setBlockReason] = useState<string>("");
  const [redirectCountdown, setRedirectCountdown] = useState<number>(1);
  const [finalUrl, setFinalUrl] = useState<string>("");
  const [dbLiveUrl, setDbLiveUrl] = useState<string>("");
  const [activePolicy, setActivePolicy] = useState<SecurityPolicyConfig>(DEFAULT_SECURITY_POLICY);
  const [clientSecurityOn, setClientSecurityOn] = useState<boolean>(true);

  // Parse URL Parameters
  const params = useMemo(
    () =>
      new URLSearchParams(
        window.location.hash.includes("?")
          ? window.location.hash.split("?")[1]
          : window.location.search
      ),
    []
  );

  const rawVidOrKey =
    params.get("vid") ||
    params.get("key") ||
    params.get("access_key") ||
    params.get("vendor_code") ||
    "VND-AFC01";
  const [vid, setVid] = useState<string>(() => (isAccessKey32(rawVidOrKey) ? "" : rawVidOrKey));
  const pid = params.get("pid") || "VMHPI000142026";
  const rawUid = params.get("uid") || "";
  const uid = useMemo(
    () =>
      rawUid && rawUid !== "[RESPONDENT_ID]" && rawUid !== "%5BRESPONDENT_ID%5D"
        ? rawUid
        : `RESP_${Math.random().toString(36).substring(2, 10).toUpperCase()}`,
    [rawUid]
  );
  const exitKey = "smr:age-exit:" + JSON.stringify([pid, uid]);
  const [status, setStatus] = useState<"terms" | "checking" | "screening" | "connecting" | "disqualified" | "blocked" | "underage">(() => {
    try { if (sessionStorage.getItem(exitKey)) return "underage"; } catch {}
    return "terms";
  });
  const targetParam = params.get("target") || "";
  const isTest =
    uid.toUpperCase().startsWith("TEST_") ||
    params.get("test") === "1" ||
    params.get("simulate") === "1";

  // Browser Tab Title - Always VMH GROUP Branding
  useEffect(() => {
    const prevTitle = document.title;
    document.title = "VMH GROUP • Survey";
    return () => {
      document.title = prevTitle;
    };
  }, []);

  // Entrance Click tracking, Auto-pause check, and Live Security Gate evaluation
  useEffect(() => {
    if (!pid || status !== "checking") return;

    markStudyAttempted(uid, pid);

    const initSession = async () => {
      let canonicalVid = rawVidOrKey;
      try {
        const resolvedVendor = await resolveVendorByAccessKey(rawVidOrKey, {
          strictKeyOnly: isAccessKey32(rawVidOrKey),
        });
        if (resolvedVendor) {
          canonicalVid = resolvedVendor.vendor_code;
        } else if (isAccessKey32(rawVidOrKey)) {
          setBlockReason("Invalid or revoked partner Access Key.");
          setStatus("blocked");
          return;
        }
      } catch (e) {
        console.warn("Partner key lookup fallback:", e);
      }
      if (!active.current) return;
      setVid(canonicalVid);

      // 1. Live Security & Fraud Policy Gate (Duplicate, Bot, Browser Integrity, Allowed Hardware)
      try {
        const sec = await evaluateLiveEntranceSecurity({ pid, vid: canonicalVid, uid, isTest });
        if (!active.current) return;
        setActivePolicy(sec.policy);
        setClientSecurityOn(sec.clientSecurityEnabled);

        if (!sec.allowed) {
          setBlockReason(sec.reason || "Blocked by Security & Fraud Gate");
          setStatus("blocked");
          return;
        }

        // 2. Track click entrance and automatically evaluate auto-pause condition
        const result = await recordStudyClickAndCheckAutoPause(pid, canonicalVid, uid);
        if (!active.current) return;
        if (result.liveUrl && !targetParam) {
          setDbLiveUrl(result.liveUrl);
        }

        // If the study was auto-paused, is not live, or is missing a liveUrl (and pid is not a direct numeric exchange ID):
        if (result.autoPaused || !result.isLive || (!result.liveUrl && !targetParam && !/^\d{8,12}$/.test(pid.trim()))) {
          console.warn(`[Prescreener Waterfall] Study #${pid} is paused or lacks destination. Rerouting respondent to next available study.`);
          const next = await findNextAvailableStudy(pid, canonicalVid, uid);
          if (next && active.current) {
            const nextTarget = next.live_url ? `&target=${encodeURIComponent(next.live_url)}` : "";
            window.location.hash = `#/prescreener?vid=${encodeURIComponent(canonicalVid)}&pid=${encodeURIComponent(next.project_id)}&uid=${encodeURIComponent(uid)}${nextTarget}&rerouted=1`;
            return;
          }
        }

        // 3. Respect Security Policy "Pre-screen" toggle: if disabled, bypass screening questions
        if (sec.policy.preScreenEnabled === false) {
          void completeScreener(undefined, result.liveUrl, canonicalVid);
          return;
        }
      } catch (e) {
        console.warn("Entrance check error:", e);
      }

      setStep(1);
      setStatus("screening");
    };

    const timer = setTimeout(initSession, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, pid, rawVidOrKey, targetParam, isTest, status]);

  const TOTAL_STEPS = 3;
  const percent = Math.round(((step + 1) / TOTAL_STEPS) * 100);

  async function recordAgeExit() {
    // PHP links have a pending gateway lead. Direct links start here.
    const receipt = params.get("entry");
    if (receipt) {
      void fetch("/api/index.php?route=survey/age-exit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receipt }),
        keepalive: true,
      }).catch(() => console.warn("Could not close the gateway entry."));
    }
    try {
      let vendor = rawVidOrKey;
      if (isAccessKey32(vendor)) {
        const partner = await resolveVendorByAccessKey(vendor, { strictKeyOnly: true });
        if (!partner) return;
        vendor = partner.vendor_code;
      }
      // This is an eligibility outcome, not a fraud flag or a vendor callback.
      const { error } = await supabase.from("smr_leads").insert({
        project_id: pid, project_name: pid, vendor_code: vendor, vendor_name: vendor, uid,
        status: "Security", reason: "Minimum age requirement", created_at: new Date().toISOString(),
      });
      if (error) console.warn("Could not record the screening outcome.");
    } catch {
      console.warn("Could not record the screening outcome.");
    }
  }

  // Step 0: Age handler (manual numeric entry)
  const handleAgeSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = ageInput.trim();
    if (!trimmed) {
      setAgeError("Please enter your age to continue");
      return;
    }
    if (!agreed || step !== 0 || status !== "screening") return;
    if (!/^[0-9]{1,2}$/.test(trimmed)) {
      setAgeError("Enter your age in whole years, up to 99.");
      return;
    }
    setAgeError("");
    setAgeInput("");
    if (Number(trimmed) < 18) {
      setStatus("underage");
      if (!isTest) {
        try { sessionStorage.setItem(exitKey, "40"); } catch {}
        void recordAgeExit();
      }
      return;
    }
    setStatus("checking");
  };

  // Step 1: Gender handler (dropdown select)
  const handleGenderSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!genderInput) {
      setGenderError("Please select your gender to continue");
      return;
    }
    setGenderError("");
    setStep(2);
  };

  // Step 2: Device handler (device selection + policy enforcement)
  const handleDeviceSelect = async (devId: string) => {
    setSelectedDevice(devId);

    if (clientSecurityOn && !isTest) {
      const restricted =
        (devId === "desktop" && activePolicy.allowDesktop === false) ||
        (devId === "mobile" && activePolicy.allowMobile === false) ||
        (devId === "tablet" && activePolicy.allowTablet === false);

      if (restricted) {
        const label = devId.charAt(0).toUpperCase() + devId.slice(1);
        const reason = `${label} devices are restricted by active study security policy`;
        try {
          await supabase.from("smr_fraud_logs").insert([
            {
              project_id: pid,
              vendor: vid || "Direct",
              uid,
              reason,
              check_type: "Device Policy Block",
              risk_score: 80,
              device: label,
              action: "BLOCKED",
              created_at: new Date().toISOString(),
            },
          ]);
        } catch {}
        setBlockReason(reason);
        setStatus("blocked");
        return;
      }
    }

    redirectTimer.current = window.setTimeout(() => {
      void completeScreener(devId);
    }, 220);
  };

  const completeScreener = async (_device?: string, overrideLiveUrl?: string, overrideVid?: string) => {
    if (!active.current || !agreed || (status !== "checking" && step !== 2)) return;
    setStatus("connecting");
    const activeVid = overrideVid || vid || rawVidOrKey || "VND-AFC01";

    // Resolve Final Target Survey URL
    const rawTarget = targetParam || overrideLiveUrl || dbLiveUrl;
    let resolved = "";
    if (rawTarget) {
      resolved = rawTarget
        .replace(/\[%%pid%%\]/gi, uid)
        .replace(/%%pid%%/gi, uid)
        .replace(/\[%%uid%%\]/gi, uid)
        .replace(/%%uid%%/gi, uid)
        .replace(/\[#UID#\]/gi, uid)
        .replace(/\[identifier\]/gi, uid)
        .replace(/\[RESPONDENT_ID\]/gi, uid)
        .replace(/\[TransactionId\]/gi, uid)
        .replace(/\{\{UID\}\}/gi, uid)
        .replace(/\{PID\}/gi, uid)
        .replace(/\{UID\}/gi, uid)
        .replace(/\{RID\}/gi, uid)
        .replace(/\[UID\]/gi, uid)
        .replace(/\[uid\]/gi, uid)
        .replace(/\[rid\]/gi, uid)
        .replace(/\[RID\]/gi, uid)
        .replace(/vmhgroupss/gi, uid);
      const sep = resolved.includes("?") ? "&" : "?";
      if (!resolved.includes("transaction_id") && !resolved.includes("rid") && !resolved.includes("uid=")) {
        resolved = `${resolved}${sep}transaction_id=${encodeURIComponent(uid)}&rid=${encodeURIComponent(uid)}`;
      }
      resolved = await signUrlIfNeeded(resolved, pid, uid);
    } else if (/^\d{8,12}$/.test(pid.trim())) {
      // Valid numeric Zamplia / PureSpectrum exchange study ID
      resolved = `https://res.zamplia.com/?vid=2138&isMap=1&sid=${encodeURIComponent(pid)}&username=${encodeURIComponent(activeVid)}&cid=42&transaction_id=${encodeURIComponent(uid)}&rid=${encodeURIComponent(uid)}`;
    } else {
      // Study has no destination URL or is closed: gracefully show SMR Quota Full / Complete callback instead of Calibr8 404
      resolved = `#/callback?status=30&pid=${encodeURIComponent(pid)}&uid=${encodeURIComponent(uid)}&vid=${encodeURIComponent(activeVid)}&reason=study_closed_or_quota_reached`;
    }

    if (!active.current) return;
    setFinalUrl(resolved);

    redirectTimer.current = window.setTimeout(() => {
      setRedirectCountdown(0);
      if (resolved.startsWith("#")) window.location.hash = resolved;
      else window.location.href = resolved;
    }, 800);
  };

  return (
    <div className="min-h-screen w-full bg-[#f6f7f9] text-[#111317] flex flex-col items-center justify-center p-4 sm:p-6">
      {/* Centered White Card (VMH Group Research Screener) */}
      <div className="relative w-full max-w-[540px] bg-white rounded-2xl p-6 sm:p-9 shadow-[0_1px_3px_rgba(16,24,40,0.06),0_12px_32px_rgba(16,24,40,0.05)] border border-black/[0.08]">
        
        {/* VMH GROUP Top Branding Header */}
        <div className="flex items-center justify-between pb-4 mb-6 border-b border-black/[0.07]">
          <div className="flex items-center gap-2.5">
            <img
              src="/vmh-logo.png"
              alt="VMH GROUP"
              className="h-7 w-auto object-contain rounded"
              onError={(e) => {
                (e.target as HTMLElement).style.display = "none";
              }}
            />
            <div>
              <div className="text-[13px] font-bold tracking-tight text-slate-900 uppercase">
                VMH GROUP
              </div>
              <div className="text-[11px] text-slate-500 font-medium">
                Survey participation
              </div>
            </div>
          </div>
          {status !== "underage" && <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/70">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            18+
          </span>}
        </div>
        
        {status === "terms" && (
          <form onSubmit={e => {
            e.preventDefault();
            if (agreed) setStatus("screening");
          }}>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">Before you begin</h1>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              You must be at least 18 to take this survey. Taking part is voluntary, and you can stop at any time.
            </p>
            <p className="mt-3 text-sm leading-6 text-slate-600">
              Read our <a href="https://vmhgroupsmr.com/terms-and-conditions/" target="_blank" rel="noopener noreferrer"
                className="font-semibold text-indigo-700 underline underline-offset-2">Terms &amp; Conditions</a> and{" "}
              <a href="https://vmhgroupsmr.com/privacy-policy/" target="_blank" rel="noopener noreferrer"
                className="font-semibold text-indigo-700 underline underline-offset-2">Privacy Policy</a>.
            </p>
            <label className="mt-6 flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm font-medium leading-5 text-slate-900">
              <input type="checkbox" required autoComplete="off" checked={agreed}
                onChange={e => setAgreed(e.target.checked)}
                className="h-5 w-5 shrink-0 cursor-pointer accent-indigo-600" />
              I agree to the Terms &amp; Conditions.
            </label>
            <button type="submit" disabled={!agreed}
              className="mt-5 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500">
              Continue <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        )}

        {status === "underage" && (
          <div role="alert" className="flex flex-col items-center py-6 text-center">
            <AlertTriangle className="mb-4 h-8 w-8 text-rose-600" aria-hidden="true" />
            <h1 className="text-xl font-bold tracking-tight text-slate-900">Security Terminate</h1>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              You must be 18 or older to take this survey. You can close this tab.
            </p>
          </div>
        )}

        {/* State 1: Verification Check */}
        {status === "checking" && (
          <div className="py-14 text-center flex flex-col items-center">
            <div className="w-9 h-9 rounded-full border-2 border-emerald-500/20 border-t-emerald-600 animate-spin mb-4" />
            <h3 className="text-base font-semibold text-slate-900 mb-1">Checking your survey…</h3>
          </div>
        )}

        {/* State 2: Active Screening Questions */}
        {status === "screening" && (
          <div>
            {/* Top Progress bar and percentage */}
            <div className="flex items-center gap-4 mb-7">
              <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#10b981] rounded-full transition-all duration-300"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <span className="text-xs font-semibold text-slate-700 tabular-nums">
                {percent}%
              </span>
            </div>

            {/* Step 0: Age (Manual numeric entry) */}
            {step === 0 && (
              <div>
                <h2 className="text-[18px] font-bold text-slate-900 text-center leading-snug mb-1.5 max-w-md mx-auto">
                  How old are you?
                </h2>
                <p className="text-xs text-slate-500 text-center mb-6">
                  Enter your age in years.
                </p>

                <form onSubmit={handleAgeSubmit} className="flex flex-col items-center">
                  <div className="w-full max-w-xs">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      aria-label="Age in years"
                      aria-invalid={!!ageError}
                      autoFocus
                      value={ageInput}
                      onChange={(e) => {
                        setAgeInput(e.target.value);
                        setAgeError("");
                      }}
                      placeholder="Age in years"
                      className="w-full text-center text-2xl font-bold tracking-tight tabular-nums py-3 px-4 rounded-xl border border-slate-200 bg-white text-slate-900 focus:border-indigo-600 focus:ring-3 focus:ring-indigo-500/15 outline-none transition-all placeholder:text-slate-300 placeholder:font-normal placeholder:text-base"
                    />
                    {ageError && (
                      <p role="alert" className="text-xs text-rose-600 font-medium text-center mt-2">
                        {ageError}
                      </p>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={!ageInput.trim()}
                    className="mt-5 w-full max-w-xs py-3 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    Continue
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
              </div>
            )}

            {/* Step 1: Gender (Dropdown box) */}
            {step === 1 && (
              <div>
                <h2 className="text-[18px] font-bold text-slate-900 text-center leading-snug mb-1.5 max-w-md mx-auto">
                  What is your gender?
                </h2>

                <form onSubmit={handleGenderSubmit} className="flex flex-col items-center">
                  <div className="w-full max-w-xs">
                    <div className="relative">
                      <select
                        autoFocus
                        value={genderInput}
                        onChange={(e) => {
                          setGenderInput(e.target.value);
                          setGenderError("");
                        }}
                        className="w-full text-sm font-medium py-3 px-4 rounded-xl border border-slate-200 bg-white text-slate-900 focus:border-indigo-600 focus:ring-3 focus:ring-indigo-500/15 outline-none transition-all cursor-pointer appearance-none"
                      >
                        <option value="">-- Select Gender --</option>
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other / Prefer not to say</option>
                      </select>
                      <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3.5 text-slate-500">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                        </svg>
                      </div>
                    </div>
                    {genderError && (
                      <p className="text-xs text-rose-600 font-medium text-center mt-2">
                        {genderError}
                      </p>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={!genderInput}
                    className="mt-5 w-full max-w-xs py-3 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    Continue
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
              </div>
            )}

            {/* Step 2: Device (Which device are you using) */}
            {step === 2 && (
              <div>
                <h2 className="text-[18px] font-bold text-slate-900 text-center leading-snug mb-1.5 max-w-md mx-auto">
                  Which device are you using to take this survey?
                </h2>
                <p className="text-xs text-slate-500 text-center mb-6">
                  Select your current device to begin
                </p>

                <div className="space-y-2.5 max-w-md mx-auto">
                  {DEVICE_OPTIONS.map((opt) => {
                    const isSelected = selectedDevice === opt.id;
                    const IconComponent = opt.icon;
                    return (
                      <button
                        type="button"
                        key={opt.id}
                        onClick={() => handleDeviceSelect(opt.id)}
                        className={`w-full flex items-center gap-3.5 px-4 py-3 rounded-xl border transition-all cursor-pointer text-left ${
                          isSelected
                            ? "border-indigo-600 bg-indigo-50/40"
                            : "border-slate-200 hover:border-slate-300 hover:bg-slate-50/70 bg-white"
                        }`}
                      >
                        <div
                          className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                            isSelected ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          <IconComponent className="w-5 h-5" />
                        </div>
                        <div className="flex-1">
                          <span className="text-[14px] font-semibold text-slate-900 leading-snug block">
                            {opt.label}
                          </span>
                        </div>
                        <div
                          className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                            isSelected ? "border-indigo-600 bg-white" : "border-slate-300 bg-white"
                          }`}
                        >
                          {isSelected && <div className="w-2.5 h-2.5 rounded-full bg-indigo-600" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* State 3: Qualified & Redirecting */}
        {status === "connecting" && (
          <div className="py-10 text-center flex flex-col items-center">
            <div className="w-12 h-12 rounded-xl bg-emerald-50 border border-emerald-200/60 text-emerald-600 flex items-center justify-center mb-4">
              <CheckCircle2 className="w-7 h-7" />
            </div>
            <h3 className="text-lg font-bold text-slate-900 mb-1">Pre-Screening Complete</h3>
            <p className="text-xs text-slate-500 mb-6 max-w-sm">
              You match the requirements for this study. Transferring you to the survey in <span className="tabular-nums font-semibold">{redirectCountdown}s</span>...
            </p>

            <div className="w-full p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-left">
              <div className="text-xs font-semibold text-indigo-600 mb-1 flex items-center gap-2">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                Connecting to study...
              </div>
              <div className="text-[11px] text-slate-500 truncate font-mono">
                {finalUrl || "Preparing secure survey link..."}
              </div>
            </div>
          </div>
        )}

        {/* State 4: Disqualified (Status 20) */}
        {status === "disqualified" && (
          <div className="py-10 text-center flex flex-col items-center">
            <div className="w-12 h-12 rounded-xl bg-amber-50 border border-amber-200/60 text-amber-600 flex items-center justify-center mb-4">
              <AlertTriangle className="w-7 h-7" />
            </div>
            <h3 className="text-lg font-bold text-slate-900 mb-1">Survey Screening Notice</h3>
            <p className="text-xs text-slate-500 mb-6 max-w-sm">
              {blockReason || "Thank you for your time. Unfortunately, the demographic profile needed for this specific survey has already been fulfilled or does not match."}
            </p>

            <a
              href={`#/callback?status=20&uid=${encodeURIComponent(uid)}&vid=${encodeURIComponent(vid)}&pid=${encodeURIComponent(pid)}&reason=demographic_screenout`}
              className="inline-flex items-center justify-center px-6 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition-colors"
            >
              View Screening Notice
            </a>
          </div>
        )}

        {/* State 5: Security Block (Status 40) */}
        {status === "blocked" && (
          <div className="py-10 text-center flex flex-col items-center">
            <div className="w-12 h-12 rounded-xl bg-rose-50 border border-rose-200/60 text-rose-600 flex items-center justify-center mb-4">
              <AlertTriangle className="w-7 h-7" />
            </div>
            <h3 className="text-lg font-bold text-slate-900 mb-1">Verification Unsuccessful</h3>
            <p className="text-xs text-slate-500 mb-6 max-w-sm">
              {blockReason || "This session could not be verified by the security screening gate."}
            </p>

            <a
              href={`#/callback?status=40&uid=${encodeURIComponent(uid)}&vid=${encodeURIComponent(vid)}&pid=${encodeURIComponent(pid)}&reason=security_risk`}
              className="inline-flex items-center justify-center px-6 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition-colors"
            >
              View Security Notice
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
