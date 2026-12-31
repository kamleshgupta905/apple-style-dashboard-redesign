import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const file = readFileSync(new URL("../src/lib/settlement.ts", import.meta.url), "utf8");
const js = ts.transpileModule(file, { compilerOptions: {
  module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
} }).outputText;
const { assignmentCpi, classifyOutcomes, settlement, voucherOwner, canSettle } =
  await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));

assert.equal(assignmentCpi(5, 40), 2);
assert.equal(assignmentCpi(4.75, 40), 1.90);
assert.equal(assignmentCpi(5, 0, 1.50), 1.50);
assert.equal(assignmentCpi(5, 70, 0), 0);
assert.equal(assignmentCpi(2.01, 50), 1.01);
const lead = { id: 1, uid: "abc-100", status: "10", vendor_code: "V1", project_id: "A",
  vmh_id: "VMH-S1", created_at: "2026-12-02T00:00:00Z", study_cpi: "4.75", cpi: 1 };
const assignment = { project_id: "A", vendor_id: "v1", vmh_id: "VMH-S1", vendor_cpi: "1.25",
  complete_count: 50, created_at: "2026-12-01T00:00:00Z" };
const verified = {...lead, receipt_cpi: "2.00"};
assert.equal(settlement([verified], [assignment]).total_payout, 2);
const reversed = classifyOutcomes([{...verified, rejected:true}]);
assert.equal(reversed[0].status, "Rejected");
for (const field of ["total_completes","total_revenue","total_payout","matched_margin"]) {
  assert.equal(settlement(reversed, [assignment])[field], 0);
}
const entries = classifyOutcomes([
  { ...lead, id: 2, created_at: "2026-12-03T00:00:00Z", status: "Complete" }, lead,
  ...["TEST_VERIFY", "test123", "verify-123", "QA_123", "sandbox_1"].map(uid => ({...lead, uid})),
  ...["", "[RESPONDENT_ID]", "%5BUID%5D", "{RID}", "RESP-ONLINE"].map(uid => ({...lead, uid})),
  { ...lead, uid: "abc-102", is_test: true }, { ...lead, uid: "abc-103", simulate: 1 },
  { ...lead, uid: "abc-104", status: "Incomplete" },
]);
assert.equal(entries.filter(r => r.excluded === "Test").length, 7);
assert.equal(entries.filter(r => r.excluded === "Unverified").length, 5);
assert.equal(entries.find(r => r.id === 2).excluded, "Duplicate");
assert.deepEqual(settlement(entries, [assignment]), {
  total_completes: 1, total_revenue: 4.75, total_payout: 1.25,
  unpriced_completes: 0, missing_vendor_rate: 0, matched_completes: 1,
  matched_revenue: 4.75, matched_margin: 3.5, review_count: 0,
});
assert.equal(settlement(entries.filter(r => r.created_at > lead.created_at), [assignment]).total_payout, 0);
const unmatched = classifyOutcomes([lead, {...lead, vendor_code:"V2"}, {...lead, vmh_id:"VMH-S2"},
  {...lead, uid:"different", study_cpi:null}, {...lead, uid:"early", created_at:"2026-11-01"}]);
const totals = settlement(unmatched, [assignment]);
assert.equal(totals.total_completes, 5);
assert.equal(totals.total_payout, 2.50);
assert.equal(totals.total_revenue, 19);
assert.equal(totals.matched_margin, 3.50);
assert.equal(totals.review_count, 4);
assert.equal(settlement([], [assignment]).total_payout, 0);
assert.equal(settlement([lead], [{...assignment, vendor_cpi: 6}]).matched_margin, -1.25);
assert.equal(settlement([lead], [assignment, assignment]).total_payout, 0);
const vendor = { vendor_code: "V1", vendor_name: "Example" };
const p = { vendor_id: "V1", vendor_name: "Example", amount: "1.25", status: "Pending", payment_source: "supabase" };
assert.equal(voucherOwner(p,[vendor]), "v1");
assert.equal(voucherOwner({...p,vendor_id:"old"},[vendor]), "");
assert.equal(voucherOwner({vendor_name:"Example"},[vendor,vendor]), "");
assert(canSettle(p));
for (const change of [{status:"Rejected"}, {status:"Paid"}, {amount:0}, {amount:-1}, {payment_source:"gateway"}]) {
  assert(!canSettle({...p,...change}));
}
console.log("PASS respondent exclusions, replay, project and vendor isolation, partial rates, losses and voucher guards");
