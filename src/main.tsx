import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

// Strip old invitation credentials before mounting the router. Only a public
// partner ID may pass into subsequent URLs, callbacks and survey records.
async function start() {
  const url = new URL(location.href);
  const [route, query] = url.hash.split("?");
  const hashParams = new URLSearchParams(query);
  let legacy = "";
  if (/^#\/?(prescreener|router|survey|callback|complete|terminate|overquota)$/.test(route)) {
    for (const params of [hashParams, url.searchParams]) {
      for (const name of [...params.keys()]) {
        const value = params.get(name) || "";
        if (/^(key|access[_-]?key|api[_-]?key)$/i.test(name) ||
            (/^(vid|vendor|vendor_id|vendor_code|v)$/i.test(name) && /^[a-f0-9]{32}$/i.test(value))) {
          legacy ||= value;
          params.delete(name);
        }
      }
    }
    if (legacy) {
      const replace = () => {
        url.hash = route + (hashParams.size ? "?" + hashParams : "");
        history.replaceState(history.state, "", url);
      };
      replace();
      try {
        if (!/^[a-f0-9]{32}$/i.test(legacy)) {
          (query ? hashParams : url.searchParams).set("vid", legacy);
          replace();
        } else {
          const res = await fetch("/api/supply/identify", {
            headers: { "access-key": legacy }, cache: "no-store", redirect: "error",
          });
          const code = res.ok && (await res.json()).vendor?.vendor_code;
          if (!code) throw new Error();
          (query ? hashParams : url.searchParams).set("vid", code);
          replace();
        }
      } catch {
        document.getElementById("root")!.textContent = "This invitation is unavailable. Please request a new link.";
        return;
      }
    }
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
void start();
