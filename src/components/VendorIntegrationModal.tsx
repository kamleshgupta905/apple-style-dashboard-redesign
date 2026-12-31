import { useEffect, useState } from "react";
import { ArrowRight, Check, Code2, Copy, ExternalLink, KeyRound, RefreshCw } from "lucide-react";
import { supabase } from "../lib/supabase";
import { UID_TAGS } from "../lib/data";
import { api } from "../lib/api";
import { Badge, Button, CopyButton, Field, Input, Modal, Segmented } from "./ui";
import { useFeedback } from "./feedback";

export function VendorIntegrationModal({
  vendor,
  onClose,
  onSaved,
}: {
  vendor: any | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { toast, confirm } = useFeedback();
  const [tab, setTab] = useState<"links" | "callbacks" | "api">("links");
  const [busy, setBusy] = useState(false);
  const [rotatingKey, setRotatingKey] = useState(false);
  const [copiedSpec, setCopiedSpec] = useState(false);
  const [copying, setCopying] = useState(false);
  const [checking, setChecking] = useState(false);
  const [retrySetup, setRetrySetup] = useState(false);
  const [connection, setConnection] = useState<{ code: string; message: string } | null>(null);

  // Callbacks state
  const [endpoint, setEndpoint] = useState("");
  const [delivery, setDelivery] = useState<{ enabled: boolean; host: string; retrying?: number } | null>(null);
  const [savingPostback, setSavingPostback] = useState(false);
  const [cbComplete, setCbComplete] = useState("");
  const [cbTerm, setCbTerm] = useState("");
  const [cbOverquota, setCbOverquota] = useState("");
  const [cbSecurity, setCbSecurity] = useState("");

  const vCode = vendor?.code || vendor?.vendor_code || "";
  const vName = vendor?.name || vendor?.vendor_name || vCode;

  useEffect(() => {
    let active = true;
    setConnection(null);
    setRetrySetup(false);
    if (!vCode) return;

    supabase
      .from("smr_vendors")
      .select("callback_complete, callback_terminate, callback_overquota, callback_security")
      .eq("vendor_code", vCode)
      .maybeSingle()
      .then(({ data }) => {
        if (!active || !data) return;
        setCbComplete(data.callback_complete || "");
        setCbTerm(data.callback_terminate || "");
        setCbOverquota(data.callback_overquota || "");
        setCbSecurity(data.callback_security || "");
      });

    return () => {
      active = false;
    };
  }, [vCode]);

  useEffect(() => {
    let active = true;
    setDelivery(null);
    setEndpoint("");
    if (vCode && tab === "callbacks") {
      api.post<{enabled: boolean; host: string}>("/partner/postback", { code: vCode, action: "read" })
        .then(result => { if (active) setDelivery(result); })
        .catch(() => { if (active) toast("Could not check the postback settings.", "error"); });
    }
    return () => { active = false; };
  }, [vCode, tab]);

  if (!vendor) return null;

  const savePostback = async (action: "save" | "disable") => {
    if (delivery?.enabled && !await confirm({
      title: action === "disable" ? "Disable vendor postbacks?" : "Change the vendor endpoint?",
      message: "This affects future callbacks and any pending deliveries for " + vName + ".",
      confirmLabel: action === "disable" ? "Disable" : "Update endpoint",
    })) return;
    setSavingPostback(true);
    try {
      const result = await api.post<{enabled: boolean; host: string}>("/partner/postback", { code: vCode, action, endpoint });
      setDelivery(result);
      setEndpoint("");
      toast(result.enabled ? "Vendor postbacks enabled." : "Vendor postbacks disabled.");
    } catch (err: any) {
      toast(err.message || "Could not update postbacks.", "error");
    } finally { setSavingPostback(false); }
  };

  const publicOrigin =
    typeof window !== "undefined" && window.location.hostname.includes("vmhgroupsmr.com")
      ? window.location.origin
      : "https://api.vmhgroupsmr.com";
  const localOrigin = typeof window !== "undefined" ? window.location.origin : "https://api.vmhgroupsmr.com";
  const routerUrl = `${publicOrigin}/#/router?vid=${encodeURIComponent(vCode)}&uid=[RESPONDENT_ID]`;
  const testRouterUrl = `${localOrigin}/#/router?vid=${encodeURIComponent(vCode)}&uid=TEST_USER_${Date.now().toString().slice(-4)}`;
  const campaignTemplate = `${publicOrigin}/#/prescreener?pid=[STUDY_ID]&vid=${encodeURIComponent(vCode)}&uid=[RESPONDENT_ID]`;
  const feedUrl = `${publicOrigin}/#/vendor-feed`;
  const supplyEndpointUrl = `${publicOrigin}/api/supply/projects`;
  const supplyDocUrl = `${publicOrigin}/#/api-docs`;
  const hashingDocUrl = `${publicOrigin}/#/hashing-guide`;
  const s2sDocUrl = `${publicOrigin}/#/s2s-guide`;

  const copyVendorOnboardingSpec = async () => {
    if (copying || rotatingKey || !vCode) return;
    setCopying(true);
    try {
      const { accessKey } = await api.post<{accessKey: string}>("/partner/credential", { code: vCode, action: "copy" });
      if (!/^[0-9a-f]{32}$/i.test(accessKey)) throw new Error("Partner key unavailable.");
      const text = [
        `VMH GROUP | Partner ID ${vCode}`,
        `GET ${supplyEndpointUrl}`,
        `access-key: ${accessKey}`,
        "Accept: application/json",
        "",
        "Send the access-key header from your server. Keep the key private.",
        "A successful response contains total and surveys. A total of 0 means no live assignments are available.",
        "Use each survey's entry_link. Replace [RESPONDENT_ID] with a unique URL-encoded respondent ID.",
        `Single survey: GET ${supplyEndpointUrl}/{survey_id}`,
        `OpenAPI JSON: ${publicOrigin}/api/supply/openapi.json`,
        `Universal router: ${routerUrl}`,
        "",
        "Browser links for your team",
        `Feed preview: ${feedUrl}`,
        `API guide: ${publicOrigin}/#/api-docs`,
        `Redirect signing: ${publicOrigin}/#/hashing-guide`,
        `S2S and return URLs: ${publicOrigin}/#/s2s-guide`,
        "",
        "For server callbacks, share a public HTTPS endpoint accepting JSON POST.",
        "Statuses: 1 Complete, 2 Terminate, 3 Overquota, 4 Security, 5 Rejected after completion.",
        "Match reversals by transactionId. Deduplicate retries by eventId. cpi is the assigned USD rate. amount is the signed adjustment.",
        "Please send your return URLs with [UID] for Complete (10), Terminate (20), Overquota (30) and optionally Security (40).",
      ].join("\n");
      await navigator.clipboard.writeText(text);
      setCopiedSpec(true);
      toast("Partner spec copied. Share it privately.");
      setTimeout(() => setCopiedSpec(false), 2500);
    } catch (err: any) {
      toast(err?.message || "Unable to copy the partner spec.", "error");
    } finally {
      setCopying(false);
    }
  };

  const checkApi = async (retry = false) => {
    setChecking(true);
    setConnection(null);
    try {
      const result = await api.post<{ connected: boolean; total: number }>("/partner/credential", { code: vCode, action: retry ? "provision" : "check" });
      if (!result.connected) throw new Error("Could not confirm API access.");
      setRetrySetup(false);
      setConnection({ code: vCode, message: result.total
        ? "API connected. Live studies available: " + result.total
        : "API connected. No live studies are assigned right now." });
    } catch (err: any) {
      setRetrySetup(true);
      setConnection({ code: vCode, message: err.message || "Could not confirm API access. Please retry." });
    } finally {
      setChecking(false);
    }
  };

  const rotateAccessKey = async () => {
    const ok = await confirm({
      title: "Regenerate Partner Access Key?",
      message: `${vName} will immediately need the new access key for API calls.`,
      confirmLabel: "Regenerate Key",
      danger: true,
    });
    if (!ok) return;

    setRotatingKey(true);
    try {
      await api.post("/partner/credential", { code: vCode, action: "rotate" });
      setConnection(null);
      toast(`New 32-char Access Key issued for ${vName}`);
    } catch (e: any) {
      toast(e?.message || "Failed to regenerate access key", "error");
    } finally {
      setRotatingKey(false);
    }
  };

  const saveCallbacks = async () => {
    setBusy(true);
    try {
      const { error } = await supabase
        .from("smr_vendors")
        .update({
          callback_complete: cbComplete.trim() || null,
          callback_terminate: cbTerm.trim() || null,
          callback_overquota: cbOverquota.trim() || null,
          callback_security: cbSecurity.trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq("vendor_code", vCode);

      if (error) throw error;
      toast(`Callback settings saved for partner ${vName}!`);
      onSaved?.();
    } catch (e: any) {
      toast(e.message || "Failed to save callbacks", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!vendor}
      onClose={onClose}
      size="lg"
      title={`Vendor Integration · ${vName}`}
      subtitle={`Partner ID: ${vCode} · Share your 32-char Access Key & 3 integration guides`}
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <Button
            size="sm"
            variant="secondary"
            icon={copiedSpec ? <Check size={14} /> : <Copy size={14} />}
            disabled={copying || rotatingKey || !vCode}
            onClick={copyVendorOnboardingSpec}
          >
            {copiedSpec ? "Copied!" : "Copy Full Partner Spec"}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <Segmented
          value={tab}
          onChange={setTab as any}
          options={[
            { value: "links", label: "Entry Links (1)" },
            { value: "callbacks", label: "Return URLs & S2S" },
            { value: "api", label: "API Key & 3 Guides" },
          ]}
        />

        {/* Tab 1: Survey Entry Links */}
        {tab === "links" && (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-2xl border border-line bg-fill/50 p-4 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Badge tone="blue">We Give Vendor</Badge>
                  <span className="text-[12.5px] font-semibold text-ink">1 Entry Link + Key</span>
                </div>
                <p className="text-[12px] leading-relaxed text-ink-3">
                  Share the <strong>universal router link</strong> or a study link with respondents. Keep the API key private.
                </p>
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Badge tone="green">Vendor Gives Us</Badge>
                  <span className="text-[12.5px] font-semibold text-ink">3 (+1) Return Redirects</span>
                </div>
                <p className="text-[12px] leading-relaxed text-ink-3">
                  Collect their <strong>Complete (10)</strong>, <strong>Terminate (20)</strong>, <strong>Overquota (30)</strong> (+ optional <strong>Security 40</strong>) URLs.
                </p>
              </div>
            </div>

            {/* 1. Universal Router Link */}
            <div className="rounded-2xl border border-accent/25 bg-accent-soft/20 p-4 space-y-3">
              <div>
                <h4 className="text-sm font-semibold text-ink mb-1">
                  1. Universal Survey Router Link (Recommended · 1 Single Link)
                </h4>
                <p className="text-xs text-ink-3 leading-relaxed">
                  Share this single router link with <strong>{vName}</strong>. Any live study assigned to them automatically routes traffic here.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={routerUrl}
                  className="flex-1 rounded-xl border border-line bg-surface px-3 py-2.5 font-mono text-[12px] text-ink select-all focus:outline-none"
                />
                <CopyButton text={routerUrl} label="Copy Link" />
                <a
                  href={testRouterUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-2.5 rounded-xl border border-line bg-surface hover:bg-fill text-ink text-xs font-medium transition"
                  title="Test router with test respondent UID"
                >
                  Test
                  <ExternalLink size={12} />
                </a>
              </div>
            </div>

            {/* 2. Per-Study Link */}
            <div className="rounded-2xl border border-line bg-surface p-4 space-y-3">
              <div>
                <h4 className="text-sm font-semibold text-ink mb-1">
                  2. Per-Study Direct Entry Link Template
                </h4>
                <p className="text-xs text-ink-3 leading-relaxed">
                  Also returned inside each study record in <code className="font-mono">/api/supply/projects</code> with <code className="font-mono">[STUDY_ID]</code> pre-filled.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={campaignTemplate}
                  className="flex-1 rounded-xl border border-line bg-fill px-3 py-2.5 font-mono text-[12px] text-ink select-all focus:outline-none"
                />
                <CopyButton text={campaignTemplate} label="Copy Template" />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-line bg-fill/40 px-4 py-2.5 text-[12px]">
              <span className="text-ink-2">Have you received the 3–4 return links from {vName}?</span>
              <button
                type="button"
                onClick={() => setTab("callbacks")}
                className="inline-flex cursor-pointer items-center gap-1 font-semibold text-accent hover:underline"
              >
                Configure Return URLs <ArrowRight size={13} />
              </button>
            </div>
          </div>
        )}

        {/* Tab 2: S2S Callbacks & Postbacks */}
        {tab === "callbacks" && (
          <div className="space-y-4">
            <section className="space-y-3 rounded-2xl border border-line p-4">
              <h4 className="text-sm font-semibold">Vendor postbacks</h4>
              <p className="text-xs text-ink-3 break-all" role="status">
                {delivery ? delivery.enabled ? "Enabled for " + delivery.host : "Disabled" : "Checking configuration…"}
              </p>
              {!!delivery?.retrying && <p className="text-xs text-orange">Awaiting delivery after a failed attempt: {delivery.retrying}</p>}
              <Field label="HTTPS endpoint" hint="We send final outcomes and confirmed rejections here. Use the transaction ID to match each reversal.">
                <Input type="url" autoComplete="off" value={endpoint} placeholder="https://panel.example/postback"
                  onChange={e => setEndpoint(e.target.value)} />
              </Field>
              <div className="flex flex-wrap justify-end gap-2">
                {delivery?.enabled && <Button size="sm" variant="ghost" disabled={savingPostback} onClick={() => savePostback("disable")}>Disable</Button>}
                <Button size="sm" loading={savingPostback} disabled={!delivery || !endpoint.trim()} onClick={() => savePostback("save")}>
                  Save endpoint
                </Button>
              </div>
            </section>
            <p className="text-xs text-ink-3 leading-relaxed">
              Save <strong>{vName}&apos;s</strong> 3 core return links (Complete, Terminate, Overquota) plus optional Security link using <code className="font-mono">[UID]</code>.
            </p>

            <div className="space-y-3">
              <Field label="1. Complete Return URL (Status 10) *" hint="Required — redirects/fires when respondent completes the survey">
                <Input
                  value={cbComplete}
                  onChange={(e) => setCbComplete(e.target.value)}
                  placeholder="https://vendor.com/redirect?status=10&uid=[UID]"
                />
              </Field>

              <Field label="2. Terminate / Screenout Return URL (Status 20) *" hint="Required — fired when demographic criteria do not match">
                <Input
                  value={cbTerm}
                  onChange={(e) => setCbTerm(e.target.value)}
                  placeholder="https://vendor.com/redirect?status=20&uid=[UID]"
                />
              </Field>

              <Field label="3. Overquota / Quota Full Return URL (Status 30) *" hint="Required — fired when study quota is full or paused">
                <Input
                  value={cbOverquota}
                  onChange={(e) => setCbOverquota(e.target.value)}
                  placeholder="https://vendor.com/redirect?status=30&uid=[UID]"
                />
              </Field>

              <Field label="4. Security / Fraud Return URL (Status 40 · Optional)" hint="Optional — fired when duplicate IP / fraud protection triggers">
                <Input
                  value={cbSecurity}
                  onChange={(e) => setCbSecurity(e.target.value)}
                  placeholder="https://vendor.com/redirect?status=40&uid=[UID]"
                />
              </Field>

              <div className="pt-2 flex justify-end">
                <Button loading={busy} onClick={saveCallbacks}>
                  Save Return Callback URLs
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Tab 3: Supply API & 3-Guide Kit */}
        {tab === "api" && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-line bg-fill/50 p-4 text-xs text-ink-3 leading-relaxed">
              For <strong>{vName}</strong>, use the GET endpoint below with the <code>access-key</code> header. The feed preview and guides open in a browser. Share the key privately with the integration team.
            </div>

            <div className="rounded-2xl border border-accent/25 bg-accent-soft/20 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound size={15} className="text-accent" />
                  <h4 className="text-sm font-semibold text-ink">Partner Access Key (32-Char Hex)</h4>
                </div>
                <Badge tone="blue">Header: access-key</Badge>
              </div>
              <div className="flex items-center gap-2">
                <span className="flex-1 text-xs text-ink-2">The key is included only when you copy the full partner spec.</span>
                <Button size="sm" variant="secondary" loading={checking} disabled={rotatingKey} onClick={() => checkApi(retrySetup)}>{retrySetup ? "Retry setup" : "Check API"}</Button>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={rotatingKey} disabled={copying || checking}
                  icon={<RefreshCw size={13} />}
                  onClick={rotateAccessKey}
                  title="Issue a fresh random 32-char key"
                >
                  Regenerate
                </Button>
              </div>
              {connection && connection.code === vCode && <p role="status" className="mt-2 text-xs text-ink-2">{connection.message}</p>}
            </div>

            <div className="rounded-2xl border border-line bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Code2 size={15} className="text-ink-2" />
                  <h4 className="text-sm font-semibold text-ink">Survey API endpoint</h4>
                </div>
                <Badge tone="green">GET · application/json</Badge>
              </div>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={supplyEndpointUrl}
                  className="flex-1 rounded-xl border border-line bg-fill px-3 py-2 font-mono text-[12px] text-ink select-all focus:outline-none"
                />
                <CopyButton text={supplyEndpointUrl} label="Copy Endpoint" />
              </div>
              <p className="text-xs text-ink-3">Browser preview for your team</p>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={feedUrl}
                  className="flex-1 rounded-xl border border-line bg-fill px-3 py-2 font-mono text-[12px] text-ink select-all focus:outline-none"
                />
                <CopyButton text={feedUrl} label="Copy Feed UI" />
                <a
                  href={feedUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-line bg-surface hover:bg-fill text-ink text-xs font-medium transition"
                >
                  Open
                  <ExternalLink size={12} />
                </a>
              </div>
            </div>

            <div className="rounded-2xl border border-line bg-surface divide-y divide-line">
              {[
                {
                  title: "1. Supply API Documentation (Interactive Swagger Portal)",
                  desc: "Live endpoints, schema reference & interactive Execute query runner",
                  url: supplyDocUrl,
                },
                {
                  title: "2. Redirect URL Hashing Guide (HMAC-SHA256)",
                  desc: "Parameter signing formula, examples & live hash verifier",
                  url: hashingDocUrl,
                },
                {
                  title: "3. S2S & Return Redirect Integration Guide",
                  desc: "Status codes (10/20/30/40), [UID] macros & callback URL builder",
                  url: s2sDocUrl,
                },
              ].map((g) => (
                <div key={g.url} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <h4 className="text-xs font-semibold text-ink">{g.title}</h4>
                    <p className="text-[11px] text-ink-3 mt-0.5">{g.desc}</p>
                    <p className="text-[11px] font-mono text-ink-3 truncate mt-1">{g.url}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <CopyButton text={g.url} label="Copy URL" />
                    <a
                      href={g.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-line bg-fill hover:bg-fill-2 text-ink text-xs font-medium transition"
                    >
                      Open <ExternalLink size={12} />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Macro Placeholders Guide footer */}
        <div className="pt-3 border-t border-line text-xs">
          <span className="text-[11px] font-semibold text-ink-3 uppercase block mb-1.5">
            Supported Respondent UID Macros:
          </span>
          <div className="flex flex-wrap gap-1.5">
            {UID_TAGS.map((tag) => (
              <span key={tag} className="font-mono text-[11px] bg-fill px-2 py-0.5 rounded border border-line text-ink-2">
                {tag}
              </span>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
