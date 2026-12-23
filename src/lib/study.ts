// Keep provider-specific study numbers out of shared links, downloads and callback pages.
export const studyTitle = "VMH Research Study";
export const marketRef = (id: string) => /^VMH-S[A-F0-9]{18}$/.test(id);
export const vmhRef = (id: string) => /^VMH[A-Z0-9_-]+$/i.test(id);
export const studyLink = (origin: string, vendor: string, id: string) =>
  `${origin}/vendor/auth/${encodeURIComponent(vendor)}/project/${encodeURIComponent(id)}?uid=[RESPONDENT_ID]`;

const metadata = new Map<string, {loi?: number; ir?: number}>();
const privateProjects = new Map<string, string>();

export async function studyLabels(ids: string[], origin = "") {
  const labels = new Map<string, string>();
  const pending = [...new Set(ids.filter(Boolean))].filter(id => {
    if (!vmhRef(id)) return true;
    labels.set(id, id);
    return false;
  });
  for (let i = 0; i < pending.length; i += 500) {
    const batch = pending.slice(i, i + 500);
    const res = await fetch(origin + "/api/index.php?route=survey/labels", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: batch }),
    });
    if (!res.ok) throw new Error("Could not load VMH study references.");
    const { data, meta } = await res.json();
    for (const ref of Object.keys(meta || {})) metadata.set(ref, meta[ref]);
    for (const id of batch) {
      if (typeof data?.[id] !== "string" || !vmhRef(data[id])) throw new Error("Study reference unavailable.");
      labels.set(id, data[id]);
      if (data[id] !== id && data[id].startsWith("VMH-P")) privateProjects.set(data[id], id);
    }
  }
  return labels;
}

export async function publicStudyId(id: string) {
  return (await studyLabels([id])).get(id) || "";
}

export function assignedRef(row: {entry_link?: string}) {
  return row.entry_link?.match(/\/project\/(VMH-S[A-F0-9]{18})(?:\?|$)/)?.[1];
}

export async function vendorRows(rows: any[]) {
  const labels = await studyLabels(rows.map(r => String(r.project_id || "")));
  return rows.map(r => {
    const id = (vmhRef(r.vmh_id) && r.vmh_id) || assignedRef(r) || labels.get(String(r.project_id)) || "";
    const info = metadata.get(id);
    return { ...r, client_id: undefined, client_code: undefined, survey_id: id, loi: r.loi ?? info?.loi, ir: r.ir ?? info?.ir, project_id: id, project_name: studyTitle, client_name: "VMH GROUP",
      entry_link: id && r.vendor_id ? studyLink(window.location.origin, r.vendor_id, id) : undefined };
  });
}

export async function assignedProjectId(ref: string) {
  if (!/^VMH-P[A-F0-9]{18}$/.test(ref)) return ref;
  if (!privateProjects.has(ref)) {
    const { api } = await import("./api");
    const { data } = await api.get<{data: {project_id: string}[]}>("/manage/projects");
    await studyLabels(data.map(row => String(row.project_id || "")));
  }
  return privateProjects.get(ref) || "";
}
