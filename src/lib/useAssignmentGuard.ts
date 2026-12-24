import { useEffect, useState } from "react";
import { api, ApiError, type Allotment } from "./api";

const key = (vendor: string, study: string) =>
  JSON.stringify([vendor.trim().toLowerCase(), study.trim().toLowerCase()]);

// A paused or closed assignment still belongs to the vendor.
export function useAssignmentGuard(open: boolean) {
  const [existing, setExisting] = useState<Set<string> | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    setExisting(null);
    setError(false);
    if (!open) return;
    let current = true;
    api.get<{ data: (Allotment & { vmh_id?: string })[] }>("/vendor/allotments").then(({ data }) => {
      if (!current) return;
      const keys = new Set<string>();
      for (const row of data) {
        const vendor = String(row.vendor_id);
        keys.add(key(vendor, String(row.project_id)));
        if (row.vmh_id) keys.add(key(vendor, row.vmh_id));
      }
      setExisting(keys);
    }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [open]);

  const assigned = (vendor: string, study: string, ref?: string) =>
    !!existing && (existing.has(key(vendor, study)) || (!!ref && existing.has(key(vendor, ref))));

  const create = async (row: Pick<Allotment, "vendor_id" | "project_id" | "vendor_name" | "quota_limit" | "status"> & {
    vmh_id?: string; vendor_cpi: number;
  }) => {
    if (!existing) throw new Error("Please wait while we check existing assignments.");
    if (assigned(row.vendor_id, row.project_id, row.vmh_id)) return null;
    try {
      const result = await api.post<{entry_link: string}>("/vendor/allot", row);
      return result;
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409) throw e;
      setExisting(prev => new Set(prev).add(key(row.vendor_id, row.project_id)));
      return null;
    }
  };

  return { assigned, create, ready: !!existing, error };
}
