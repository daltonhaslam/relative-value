// National pricing must reproduce CMS's "Impact on CY 2027 Payment for Selected Procedures" to the cent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { price, statement, codeKey, floored, stopPrice, stopRatio } from "../src/js/pricing.js";

const root = new URL("../../", import.meta.url);
const table = JSON.parse(readFileSync(new URL("docs/data/codes.json", root)));
const locs = JSON.parse(readFileSync(new URL("docs/data/localities.json", root)));
const cms = readFileSync(new URL("data/raw/pfs27/x/cy-2027-pfs-final-rule-impact-payment-selected-procedures/CMS-1848-F_Impact of Final Rule on CY 2026 Payment for Selected Procedures_508.txt", root), "latin1");

const money = (s) => (s && s.includes("$") ? Number(s.replace(/[$,"\s]/g, "")) : null);
const rows = cms.split(/\r?\n/).map((l) => l.split("\t")).filter((p) => /^[0-9A-Z]\d{3}[0-9A-Z]$/.test(p[0]));

// CMS revised these RVUs in its 12/08/2026 Addendum B but didn't reissue the selected-procedures table:
// the expected value is the corrected file's price (checked against RVU27A, 12/08/2026).
const REVISED = { "33533 F27": 1714.96 };

test("selected procedures match CMS to the cent", () => {
  let n = 0;
  const bad = [];
  const hit = new Set();
  for (const p of rows) {
    const key = codeKey(p[0].trim(), p[1].trim());
    const want = { F26: money(p[3]), F27: money(p[4]), O26: money(p[6]), O27: money(p[7]) };
    for (const [k, v] of Object.entries(want)) {
      if (v == null) continue;
      const got = price(table, key, { rvuYear: Number("20" + k.slice(1)), pos: k[0] });
      assert.ok(got != null, `${key} ${k} missing`);
      const revised = REVISED[`${key} ${k}`];
      if (revised != null) hit.add(`${key} ${k}`);
      if (revised != null && Math.abs(got - v) <= 0.011) bad.push(`${key} ${k}: matches CMS's table again; drop it from REVISED`);
      const want = revised ?? v;
      if (Math.abs(got - want) > 0.011) bad.push(`${key} ${k}: got ${got.toFixed(2)} want ${want}`);
      n++;
    }
  }
  assert.deepEqual(bad, []);
  assert.deepEqual(Object.keys(REVISED).filter((k) => !hit.has(k)), [], "REVISED names a row CMS's table no longer has");
  assert.ok(n > 60, `only ${n} comparisons`);
});

test("statement effects multiply to the total and CF effect equals the CF ratio", () => {
  const loc = locs.localities["10112-00"]; // Alabama: work GPCI falls from the 1.0 floor
  const ctx = { table, loc, anesWeights: locs.anesWeights, cfKind: "nonqp" };
  const lines = [
    { hcpcs: "99214", mod: "", pos: "O", services: 1000 },
    { hcpcs: "27447", mod: "", pos: "F", services: 50 },
  ];
  const s = statement(lines, ctx);
  assert.equal(s.rows.length, 2);
  const cfRatio = table.cf[2027].nonqp / table.cf[2026].nonqp;
  assert.ok(Math.abs(s.totals.cf / s.totals.base - cfRatio) < 1e-12);
  assert.ok(Math.abs(s.effects.cf + s.effects.rvu + s.effects.gpci - s.change) < 1e-6);
  assert.ok(s.effects.gpci < 0, "Alabama loses the work floor");
});

test("G2211 becomes modifier B1 on the same visits, and lines off the fee schedule are set aside", () => {
  const ctx = { table, loc: { g26: [1, 1, 1], g27: [1, 1, 1] }, anesWeights: locs.anesWeights, cfKind: "nonqp" };
  const s = statement([
    { hcpcs: "99214", mod: "", pos: "O", services: 100 },
    { hcpcs: "G2211", mod: "", pos: "O", services: 100 },
    { hcpcs: "J1100", mod: "", pos: "O", services: 10, avgAllowed: 1 },
  ], ctx);
  const g = s.rows.find((r) => r.line.hcpcs === "G2211");
  assert.equal(g.how, "b1");
  // 16% of the visit's TOTAL RVUs (final rule; CMS's B1/B2 file updated 12/08/2026), in the G2211 line's setting
  const r = table.codes["99214"];
  assert.ok(Math.abs(g.y27 - 100 * 0.16 * (r[4] + r[5] + r[7]) * table.cf[2027].nonqp) < 1e-6);
  const gF = statement([{ hcpcs: "99214", mod: "", pos: "O", services: 100 }, { hcpcs: "G2211", mod: "", pos: "F", services: 100 }], ctx).rows[1];
  assert.ok(Math.abs(gF.y27 - 100 * 0.16 * (r[4] + r[6] + r[7]) * table.cf[2027].nonqp) < 1e-6, "facility B1 uses facility PE");
  const b2 = statement([{ hcpcs: "99214", mod: "", pos: "O", services: 100 }, { hcpcs: "G2211", mod: "", pos: "O", services: 100 }], { ...ctx, aco: true });
  assert.ok(Math.abs(b2.rows[1].y27 - 2 * g.y27) < 1e-6, "B2 is twice B1");
  assert.equal(s.off.length, 1);
});

test("facility NA is paid at non-facility PE in both years; office keeps 2026's own NF value", async () => {
  const { groupShare, feeShare } = await import("../src/js/pricing.js");
  const g = table.codes.G0439; // facility PE NA in 2027
  assert.equal(g[6], null);
  assert.equal(g[2], null, "2026 facility PE nulled to match");
  const f26 = price(table, "G0439", { rvuYear: 2026, pos: "F" });
  const o26 = price(table, "G0439", { rvuYear: 2026, pos: "O" });
  const f27 = price(table, "G0439", { rvuYear: 2027, pos: "F" });
  const o27 = price(table, "G0439", { rvuYear: 2027, pos: "O" });
  assert.ok(Math.abs(f26 - o26) < 1e-9 && Math.abs(f27 - o27) < 1e-9);
  assert.ok(table.codes["59160"][1] != null, "59160 was office-payable in 2026");
  assert.equal(groupShare("NURSE PRACTITIONER"), 0.85);
  assert.equal(groupShare("CLINICAL SOCIAL WORKER"), 0.75);
  assert.equal(groupShare("FAMILY PRACTICE"), 1);
  assert.equal(feeShare("Registered Dietitian or Nutrition Professional"), 0.85);
});

test("stopgap: Jan-Mar prices are the 2027 RVUs at CMS's January conversion factors, with the 1.0 work floor kept", () => {
  const sg = JSON.parse(readFileSync(new URL("pipeline/core/stopgap.json", root)));
  const lines = [
    { hcpcs: "99214", mod: "", pos: "O", services: 1000 },
    { hcpcs: "27447", mod: "", pos: "F", services: 50 },
    { hcpcs: "G2211", mod: "", pos: "O", services: 300 },
    { hcpcs: "00142", mod: "", pos: "F", services: 20, avgAllowed: 400 },
  ];
  // CMS's January 2027 file (RVU27A, 12/17/2026): $33.4002, not 32.6286 x 1.02365 = $33.4003.
  assert.deepEqual([sg.cf, sg.anesCf], [{ nonqp: 33.4002, qp: 33.5691 }, { nonqp: 20.5811, qp: 20.6853 }]);
  const v = table.codes["99214"];
  assert.ok(Math.abs(stopPrice(table, "99214", { gpci: [1, 1, 1], pos: "O", stopgap: sg }) - (v[4] + v[5] + v[7]) * 33.4002) < 1e-9);
  for (const cfKind of ["nonqp", "qp"]) {
    const k = stopRatio(table, sg, cfKind), kAnes = stopRatio(table, sg, cfKind, true);
    assert.ok(Math.abs(k - 1 - sg.bump[cfKind]) < 5e-6 && Math.abs(kAnes - 1 - sg.bump[cfKind]) < 5e-6, `${cfKind}: CMS's factors carry the law's percentage`);
    const raised = (loc) => lines.reduce((sum, l) => sum + statement([l], { table, loc, anesWeights: locs.anesWeights, cfKind }).totals.full * (l.hcpcs === "00142" ? kAnes : k), 0);
    // A locality at or above the floor in 2027: only the increase.
    const hi = locs.localities["01182-18"] || Object.values(locs.localities).find((l) => l.g27[0] >= 1);
    const a = statement(lines, { table, loc: hi, anesWeights: locs.anesWeights, cfKind, stopgap: sg });
    assert.ok(hi.g27[0] >= 1);
    assert.ok(Math.abs(a.totals.stop - raised(hi)) < 0.01, `${cfKind}: increase only`);
    // Alabama's 2027 work GPCI is below 1.0: the floor adds to the increase.
    const al = locs.localities["10112-00"];
    const b = statement(lines, { table, loc: al, anesWeights: locs.anesWeights, cfKind, stopgap: sg });
    assert.ok(Math.abs(b.totals.stop - raised({ g26: al.g26, g27: floored(al.g27) })) < 0.01, `${cfKind}: floor and increase`);
    assert.ok(b.totals.stop / b.totals.full > k);
  }
  // Without ctx.stopgap nothing changes.
  const plain = statement(lines, { table, loc: locs.localities["10112-00"], anesWeights: locs.anesWeights, cfKind: "nonqp" });
  assert.equal(plain.totals.stop, undefined);
  assert.equal(plain.pctStop, null);
});
