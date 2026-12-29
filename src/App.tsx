import { Component, type ReactNode, useCallback, useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { auth, isVendorAccount, refreshCurrentUser, staffSession, type AuthUser } from "./lib/api";
import { FeedbackProvider } from "./components/feedback";
import { NAV, Shell } from "./components/Shell";
import { Button } from "./components/ui";
import { PERMS, PermissionsProvider, hasModuleAccess } from "./lib/permissions";
import { Login } from "./pages/Login";
import { Dashboard } from "./pages/Dashboard";
import { Surveys } from "./pages/Surveys";
import { Clients } from "./pages/Clients";
import { Vendors } from "./pages/Vendors";
import { Bids } from "./pages/Bids";
import { Leads } from "./pages/Leads";
import { Security } from "./pages/Security";
import { Payments } from "./pages/Payments";
import { Reports } from "./pages/Reports";
import { Users } from "./pages/Users";
import { Team } from "./pages/Team";
import { Reference } from "./pages/Reference";
import { Settings } from "./pages/Settings";
import { Prescreener } from "./pages/Prescreener";
import { SurveyCallback } from "./pages/SurveyCallback";
import { VendorRouter } from "./pages/VendorRouter";
import { VendorFeed } from "./pages/VendorFeed";
import { ApiDocs } from "./pages/ApiDocs";

const THEME_KEY = "smr_theme";

const ROUTE_PERM: Record<string, number | number[]> = {
  dashboard: PERMS.OVERVIEW,
  surveys: PERMS.SURVEYS,
  clients: PERMS.CLIENTS,
  vendors: PERMS.VENDORS,
  bids: [PERMS.SURVEYS, PERMS.CLIENTS],
  leads: PERMS.LEADS,
  security: PERMS.SECURITY,
  payments: PERMS.PAYMENTS,
  reports: [PERMS.OVERVIEW, PERMS.SURVEYS, PERMS.PAYMENTS, PERMS.CLIENTS, PERMS.VENDORS],
  users: PERMS.USERS,
  team: PERMS.TEAM,
  reference: PERMS.REFERENCE,
};

function useRoute() {
  const read = () => {
    const raw = window.location.hash.replace(/^#\/?/, "");
    const h = raw.split(/[/?]/)[0];
    const query = raw.includes("?") ? raw.split("?")[1] : window.location.search.replace(/^\?/, "");
    const params = new URLSearchParams(query);

    // Remove credentials from legacy documentation links before rendering.
    if (["api-docs", "hashing-guide", "s2s-guide", "vendor-feed", "feed"].includes(h)) {
      const url = new URL(window.location.href);
      for (const source of [url.searchParams, params]) {
        for (const name of [...source.keys()]) {
          if (/^(key|access[_-]?key|api[_-]?key)$/i.test(name) || /^[a-f0-9]{32}$/i.test(source.get(name) || "")) source.delete(name);
        }
      }
      url.hash = "/" + h + (raw.includes("?") && params.size ? "?" + params : "");
      if (url.href !== window.location.href) history.replaceState(history.state, "", url);
    }

    // If route is "security", disambiguate:
    // If it has respondent parameters (uid, status, vid, rid), treat as respondent callback
    // Otherwise (e.g. #/security or clicked from sidebar), it is the Admin "Security & Fraud Gate" module
    if (h === "security" && (params.has("uid") || params.has("status") || params.has("vid") || params.has("rid"))) {
      return "security-callback";
    }

    const PUBLIC_SURVEY_ROUTES = [
      "prescreener",
      "callback",
      "survey",
      "complete",
      "terminate",
      "overquota",
      "security-notice",
      "security-terminate",
      "security-callback",
      "router",
      "feed",
      "vendor-feed",
      "api-docs",
      "hashing-guide",
      "s2s-guide",
    ];
    if (PUBLIC_SURVEY_ROUTES.includes(h)) return h;
    return NAV.some((n) => n.id === h) ? h : "dashboard";
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

function useTheme() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem(THEME_KEY);
    return saved ? saved === "dark" : window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  });
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0b0c0e" : "#f6f7f9");
  }, [dark]);
  return [dark, setDark] as const;
}

class PageErrorBoundary extends Component<{ children: ReactNode; route: string }, { hasError: boolean; error: Error | null }> {
  constructor(props: { children: ReactNode; route: string }) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, info: any) {
    console.error("Page error caught by boundary:", error, info);
  }
  componentDidUpdate(prevProps: { route: string }) {
    if (prevProps.route !== this.props.route && this.state.hasError) {
      this.setState({ hasError: false, error: null });
    }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center p-6 text-center">
          <div className="max-w-md rounded-2xl border border-line bg-surface p-6 shadow-sm">
            <h3 className="text-[17px] font-semibold text-ink">Something went wrong on this page</h3>
            <p className="mt-2 text-[13px] text-ink-3">
              {this.state.error?.message || "An unexpected error occurred while rendering this module."}
            </p>
            <Button
              className="mt-4"
              onClick={() => {
                this.setState({ hasError: false, error: null });
                window.location.reload();
              }}
            >
              Reload page
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

class RootErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; error: Error | null }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, info: any) {
    console.error("Root application error:", error, info);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center p-6 text-center bg-[#0b0c0e] text-white">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#15171b] p-8 shadow-2xl">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
              <Lock size={22} />
            </div>
            <h2 className="text-xl font-bold tracking-tight text-white">VMH GROUP · API Tool</h2>
            <p className="mt-2 text-sm text-slate-400">
              {this.state.error?.message || "An unexpected error occurred while loading this view."}
            </p>
            <button
              type="button"
              className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-blue-500 transition-colors cursor-pointer"
              onClick={() => {
                window.location.hash = "/dashboard";
                window.location.reload();
              }}
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Mounted only for dashboard pages. Respondents and partners do not need a staff session.
function StaffSession({ user, expired, children }: { user: AuthUser; expired: () => void; children: ReactNode }) {
  const [state, setState] = useState<"checking" | "ready" | "offline">("checking");
  const vendor = isVendorAccount(user);

  useEffect(() => {
    if (vendor) return;
    let active = true;
    let pending = false;
    let timer: number | undefined;
    const check = async () => {
      if (!active || pending) return;
      pending = true;
      window.clearTimeout(timer);
      try {
        const nextCheck = await staffSession(user);
        if (!active) return;
        if (!nextCheck) {
          expired();
          return;
        }
        setState("ready");
        timer = window.setTimeout(check, nextCheck * 1000);
      } catch {
        if (!active) return;
        // A temporary connection error should never destroy a working session.
        setState("offline");
        timer = window.setTimeout(check, 15000);
      } finally {
        pending = false;
      }
    };
    const visible = () => { if (!document.hidden) void check(); };
    void check();
    window.addEventListener("smr:check-session", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("smr:check-session", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [user, vendor, expired]);

  if (vendor || state === "ready") return <>{children}</>;
  return (
    <div role="status" className="grid min-h-dvh place-content-center justify-items-center gap-4 bg-bg text-sm text-ink">
      {state === "checking" ? "Checking your session…" : <>
        <p>We couldn’t reach the account service. We’ll retry automatically.</p>
        <Button onClick={() => window.dispatchEvent(new Event("smr:check-session"))}>Try again</Button>
      </>}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(() => (auth.token() ? auth.user() : null));
  const route = useRoute();
  const [dark, setDark] = useTheme();

  const expired = useCallback(() => {
    // Keep the URL, so a single sign-in returns to the requested page.
    auth.clear(false);
    setUser(null);
  }, []);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== "smr_auth_user" && event.key !== "smr_auth_token" && event.key !== null) return;
      const current = auth.token() ? auth.user() : null;
      setUser(prev => JSON.stringify(prev) === JSON.stringify(current) ? prev : current);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  // Refresh latest permissions once per signed-in user session
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    let active = true;
    refreshCurrentUser().then((fresh) => {
      if (!active || !fresh) return;
      setUser((prev) => {
        if (!prev) return fresh;
        const same =
          prev.id === fresh.id &&
          prev.name === fresh.name &&
          prev.role_id === fresh.role_id &&
          prev.role_name === fresh.role_name &&
          prev.vendor_code === fresh.vendor_code &&
          JSON.stringify(prev.menu_permissions || []) === JSON.stringify(fresh.menu_permissions || []) &&
          JSON.stringify(prev.granular_permissions || {}) === JSON.stringify(fresh.granular_permissions || {});
        return same ? prev : fresh;
      });
    });
    return () => {
      active = false;
    };
  }, [userId]);

  const [signingOut, setSigningOut] = useState(false);
  const logout = useCallback(async () => {
    setSigningOut(true);
    setUser(null);
    try {
      const request = auth.clear();
      sessionStorage.clear();
      // Give the gateway time to revoke the session before unloading this tab.
      await request;
    } catch (e) {
      console.warn("Could not confirm server sign-out:", e);
    }
    window.location.hash = "/";
    window.location.reload();
  }, []);

  if (signingOut) return <div role="status" className="grid min-h-dvh place-items-center bg-bg text-sm text-ink">Signing out…</div>;

  // Public respondent flows (no login or dashboard chrome required)
  // Evaluated AFTER all React hooks have run unconditionally
  if (route === "api-docs" || route === "hashing-guide" || route === "s2s-guide") {
    const initialSection = route === "hashing-guide" ? "hashing" : route === "s2s-guide" ? "s2s" : "supply";
    return (
      <RootErrorBoundary>
        <ApiDocs initialSection={initialSection} />
      </RootErrorBoundary>
    );
  }
  if (route === "router") {
    return (
      <RootErrorBoundary>
        <VendorRouter />
      </RootErrorBoundary>
    );
  }
  if (route === "feed" || route === "vendor-feed") {
    return (
      <RootErrorBoundary>
        <VendorFeed />
      </RootErrorBoundary>
    );
  }
  if (route === "prescreener") {
    return (
      <RootErrorBoundary>
        <Prescreener />
      </RootErrorBoundary>
    );
  }
  if (
    route === "callback" ||
    route === "survey" ||
    route === "complete" ||
    route === "terminate" ||
    route === "overquota" ||
    route === "security-notice" ||
    route === "security-terminate" ||
    route === "security-callback"
  ) {
    return (
      <RootErrorBoundary>
        <SurveyCallback />
      </RootErrorBoundary>
    );
  }

  const page = () => {
    if (!user) return null;

    const isVendorUser = isVendorAccount(user);
    const vendorBlockedRoutes = new Set(["bids", "clients", "vendors", "security", "users", "team", "reference"]);

    // Check module permission for the route
    const reqPerm = ROUTE_PERM[route];
    const allowed =
      (!isVendorUser || !vendorBlockedRoutes.has(route)) &&
      (!reqPerm ||
        (Array.isArray(reqPerm)
          ? reqPerm.some((p) => hasModuleAccess(user, p))
          : hasModuleAccess(user, reqPerm)));
    if (!allowed) {
      return (
        <div className="flex min-h-[55vh] flex-col items-center justify-center text-center px-4">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-orange-soft text-orange">
            <Lock size={24} />
          </div>
          <h2 className="text-[20px] font-bold text-ink">Access Restricted</h2>
          <p className="mt-1 max-w-md text-[14px] text-ink-3">
            You do not have permission to view the <span className="font-semibold text-ink">{route}</span> module.
            Please contact your administrator if you need access.
          </p>
          <Button className="mt-5" onClick={() => (window.location.hash = "/dashboard")}>
            Back to dashboard
          </Button>
        </div>
      );
    }

    switch (route) {
      case "surveys":
        return <Surveys />;
      case "clients":
        return <Clients />;
      case "vendors":
        return <Vendors />;
      case "bids":
        return <Bids />;
      case "leads":
        return <Leads />;
      case "security":
        return <Security />;
      case "payments":
        return <Payments />;
      case "reports":
        return <Reports />;
      case "users":
        return <Users />;
      case "team":
        return <Team />;
      case "reference":
        return <Reference />;
      case "settings":
        return <Settings user={user} dark={dark} onSetDark={setDark} onLogout={logout} />;
      default:
        return <Dashboard userName={user.name} />;
    }
  };

  return (
    <RootErrorBoundary>
      <FeedbackProvider>
        <PermissionsProvider user={user}>
          {!user ? (
            <Login onSuccess={setUser} />
          ) : (
            <StaffSession key={user.username} user={user} expired={expired}>
              <Shell route={route} user={user} dark={dark} onToggleTheme={() => setDark((d) => !d)} onLogout={logout}>
                <PageErrorBoundary route={route}>{page()}</PageErrorBoundary>
              </Shell>
            </StaffSession>
          )}
        </PermissionsProvider>
      </FeedbackProvider>
    </RootErrorBoundary>
  );
}
