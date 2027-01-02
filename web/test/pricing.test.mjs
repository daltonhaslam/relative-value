// National pricing must reproduce CMS's "Impact on CY 2027 Payment for Selected Procedures" to the cent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { price, statement, codeKey, enact } from "../src/js/pricing.js";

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

/* ---------- the rates in force: the final rule as changed by H.R. 2290 (pipeline/core/law2027.json) ---------- */
const law = JSON.parse(readFileSync(new URL("pipeline/core/law2027.json", root)));
const { table: now, localities } = enact({ table, localities: locs.localities }, law);
const national = { g26: [1, 1, 1], g27: [1, 1, 1] };
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) < eps, `${msg ?? ""} got ${a}, want ${b}`);

test("in force: 2027 prices use CMS's January conversion factors; 2026 and the final rule's table are untouched", () => {
  // CMS's January 2027 file (RVU27A, 12/17/2026): $33.4002, not 32.6286 x 1.02365 = $33.4003.
  assert.deepEqual([now.cf[2027], now.anesCf[2027]], [{ nonqp: 33.4002, qp: 33.5691 }, { nonqp: 20.5811, qp: 20.6853 }]);
  assert.deepEqual([now.cf[2026], now.anesCf[2026]], [table.cf[2026], table.anesCf[2026]]);
  assert.equal(table.cf[2027].nonqp, 32.6286);
  for (const k of ["nonqp", "qp"]) {
    near(now.cf[2027][k], table.cf[2027][k] * (1 + law.increase[k]), 1.5e-4, `cf ${k}`);
    near(now.anesCf[2027][k], table.anesCf[2027][k] * (1 + law.increase[k]), 1.5e-4, `anesCf ${k}`);
  }
  const v = table.codes["99214"];
  near(price(now, "99214", { rvuYear: 2027, pos: "O" }), (v[4] + v[5] + v[7]) * 33.4002, 1e-9);
  near(price(now, "99214", { rvuYear: 2027, pos: "O", cfKind: "qp" }), (v[4] + v[5] + v[7]) * 33.5691, 1e-9);
  near(price(now, "99214", { rvuYear: 2026, pos: "O" }), price(table, "99214", { rvuYear: 2026, pos: "O" }), 1e-12);
});

test("in force: the six behavioral health integration codes are paid 175% in 2027, once, and no other code is", () => {
  const six = ["99484", "99492", "99493", "99494", "G0323", "G2214"];
  assert.deepEqual([...law.behavioral.codes].sort(), six);
  for (const k of six) {
    const v = table.codes[k];
    near(price(now, k, { rvuYear: 2027, pos: "O" }), 1.75 * (v[4] + v[5] + v[7]) * 33.4002, 1e-9, k);
    near(price(now, k, { rvuYear: 2026, pos: "O" }), price(table, k, { rvuYear: 2026, pos: "O" }), 1e-12, `${k} in 2026`);
    near(price(table, k, { rvuYear: 2027, pos: "O" }), (v[4] + v[5] + v[7]) * 32.6286, 1e-9, `${k} under the final rule`);
  }
  for (const k of Object.keys(table.codes)) {
    if (six.includes(k)) continue;
    const a = price(now, k, { rvuYear: 2027, pos: "O" }), b = price(table, k, { rvuYear: 2027, pos: "O" });
    if (b) near(a / b, 33.4002 / 32.6286, 1e-12, k);
  }
  const line = { hcpcs: "99492", mod: "", pos: "O", services: 10 };
  const s = statement([line], { table: now, loc: national, anesWeights: locs.anesWeights, cfKind: "nonqp" });
  assert.equal(s.rows[0].how, "bhi");
  near(s.rows[0].y27, 10 * price(now, "99492", { rvuYear: 2027, pos: "O" }), 1e-9);
  // Reported on its own too: CMS's distribution bins count RVU changes, which leave the percentage out.
  const plain = statement([line], { table: { ...now, lawPct: {} }, loc: national, anesWeights: locs.anesWeights, cfKind: "nonqp" });
  near(s.lawExtra.full, s.totals.full - plain.totals.full, 1e-9, "lawExtra");
  near(s.effects.rvu - s.lawExtra.rvu, plain.effects.rvu, 1e-9, "RVU change alone");
  assert.equal(plain.lawExtra.full, 0);
  // The percentage is a 2027 payment rule: it sits in that effect, not in the conversion factor's.
  near(s.effects.cf / s.totals.base, 33.4002 / table.cf[2026].nonqp - 1, 1e-12);
  near(s.effects.cf + s.effects.rvu + s.effects.gpci, s.change, 1e-9);
});

test("in force: modifier B1 and anesthesia carry the increase, and a floored locality only changes work", () => {
  const lines = [
    { hcpcs: "99214", mod: "", pos: "O", services: 1000 },
    { hcpcs: "27447", mod: "", pos: "F", services: 50 },
    { hcpcs: "G2211", mod: "", pos: "O", services: 300 },
    { hcpcs: "00142", mod: "", pos: "F", services: 20, avgAllowed: 400 },
  ];
  const al = locs.localities["10112-00"]; // Alabama: 2027 work GPCI below 1.0 without the floor
  assert.ok(al.g27[0] < 1);
  const kept = localities["10112-00"];
  assert.deepEqual([kept.g26, kept.g27], [al.g26, [1, al.g27[1], al.g27[2]]]);
  for (const [k, l] of Object.entries(locs.localities)) if (l.g27[0] >= 1) assert.deepEqual(localities[k].g27, l.g27);
  for (const cfKind of ["nonqp", "qp"]) {
    const a = statement(lines, { table: now, loc: kept, anesWeights: locs.anesWeights, cfKind });
    const b = statement(lines, { table, loc: kept, anesWeights: locs.anesWeights, cfKind });
    a.rows.forEach((r, i) => {
      const t = r.line.hcpcs === "00142" ? "anesCf" : "cf";
      near(r.y27 / b.rows[i].y27, now[t][2027][cfKind] / table[t][2027][cfKind], 1e-12, `${r.line.hcpcs} ${cfKind}`);
      near(r.y26, b.rows[i].y26, 1e-9, `${r.line.hcpcs} 2026`);
    });
    assert.ok(a.totals.full > statement(lines, { table: now, loc: al, anesWeights: locs.anesWeights, cfKind }).totals.full, "the floor adds");
  }
});

test("map colors: red below zero, blue above, whatever the service's national change", async () => {
  const { pctBins } = await import("../src/js/map.js");
  for (const nat of [-0.1585, -0.0099, -0.0002, 0.0028, 0.124]) {
    const b = pctBins(nat);
    assert.equal(new Set(b.cls).size, 6, `${nat}: six shades`);
    assert.ok(b.edges[0] < nat && b.edges[4] > nat, `${nat}: bins surround the national change`);
    for (const d of [-0.014, -0.006, -0.001, 0.001, 0.006, 0.014]) assert.equal(b.of(nat + d)[0], nat + d < 0 ? "q" : "u", `${nat} ${d}`);
  }
});
