// Price every clinician in CMS's public file with the page's own pricing code (web/src/js/pricing.js),
// at their own locality, and aggregate: per-specialty geographic effect + headline counts.
// Run: node pipeline/stats/specialty_effects.mjs  (writes pipeline/stats/specialty_effects.json)
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { enact, feeShare, floored, statement } from "../../web/src/js/pricing.js";
import { impactGroup } from "../../web/src/js/names.js";

const D = (p) => new URL(`../../docs/data/${p}`, import.meta.url);
const table = JSON.parse(readFileSync(D("codes.json")));
const locs = JSON.parse(readFileSync(D("localities.json")));
const FX = JSON.parse(readFileSync(D("m25.json")));
const m25 = FX.factors;
const meta = JSON.parse(readFileSync(D("npi/meta.json")));
const F = meta.recordFields, L = meta.lineFields;
const [iHcpcs, iMod, iPos, iServices, iAvg] = ["hcpcs", "mod", "pos", "services", "avgAllowed"].map((k) => L.indexOf(k));
// The rates in force: the final rule as changed by pipeline/core/law2027.json. Everything below is at those rates
// except `rule`, the same services at the final rule's own rates: what Congress prevented.
const law = JSON.parse(readFileSync(new URL("../core/law2027.json", import.meta.url)));
const now = enact(table, law);

const groups = {};
const pcts = [];
const PAID_LESS = -0.0005, PAID_MORE = 0.0005;
let floorValue = 0;
const g2211 = { y26: 0, y27: 0, n: 0 };
let n = 0, nCut = 0, nRaise = 0, nNoLoc = 0, nEmpty = 0, nFloorKept = 0, nBhi = 0, bhi = 0, nCutRule = 0, ruleFull = 0;
const all = { base: 0, cf: 0, rvu: 0, full: 0 };
for (let s = 0; s < 1000; s++) {
  const shard = JSON.parse(gunzipSync(readFileSync(D(`npi/${String(s).padStart(3, "0")}.json.gz`))));
  for (const r of shard.recs) {
    const rec = Object.fromEntries(F.map((k, i) => [k, r[i]]));
    const loc = locs.localities[rec.locality];
    if (!loc) { nNoLoc++; continue; }
    const lines = rec.lines.map((l) => ({ hcpcs: l[iHcpcs], mod: l[iMod] || "", pos: l[iPos] === "F" ? "F" : "O", services: Number(l[iServices]), avgAllowed: l[iAvg] }));
    const g = impactGroup(rec.providerType);
    const ctx = { anesWeights: locs.anesWeights, cfKind: "nonqp", m25: m25[g] || null, share: feeShare(rec.providerType) };
    const res = statement(lines, { ...ctx, table: now, loc: { g26: loc.g26, g27: floored(loc.g27) } });
    if (!res.rows.length || res.totals.base <= 0) { nEmpty++; continue; }
    n++;
    if (res.pct < PAID_LESS) nCut++; else if (res.pct > PAID_MORE) nRaise++;
    const rule = statement(lines, { ...ctx, table, loc });
    ruleFull += rule.totals.full;
    if (rule.pct < PAID_LESS) nCutRule++;
    if (loc.g27[0] < 1) {
      nFloorKept++;
      // The same prices without the 1.0 work floor: what keeping it is worth.
      floorValue += res.totals.full - statement(lines, { ...ctx, table: now, loc }).totals.full;
    }
    pcts.push(res.pct);
    for (const row of res.rows) if (row.how === "b1" || row.how === "b2" || row.line.hcpcs === "G2211") { g2211.y26 += row.y26; g2211.y27 += row.y27; g2211.n++; }
    const a = (groups[g] ||= { n: 0, base: 0, cf: 0, rvu: 0, full: 0, cut: 0, bhi: 0 });
    a.n++; if (res.pct < PAID_LESS) a.cut++;
    // What the law's percentage for behavioral health integration adds, on top of the usual amount.
    const extra = res.rows.reduce((t, row) => t + (row.how === "bhi" ? row.y27 * (1 - 1 / law.behavioral.pct[2027]) : 0), 0);
    if (extra) { nBhi++; bhi += extra; a.bhi += extra; }
    for (const k of Object.keys(all)) { a[k] += res.totals[k]; all[k] += res.totals[k]; }
  }
}
pcts.sort((a, b) => a - b);
const q = (p) => pcts[Math.floor(p * (pcts.length - 1))];
const out = {
  note: "Every clinician in CMS's Provider-and-Service file with a locality and at least one fee-schedule line, priced at its own locality, non-QP CF, CMS modifier-25 factors by specialty; G2211 becomes B1 on the same visits. Rates in force (the final rule as changed by pipeline/core/law2027.json), except `rule`: the final rule's own rates. gpci = full/rvu - 1 aggregated by impact group; bhi = what the behavioral health integration percentage adds to the group's total.",
  dataYear: meta.dataYear,
  builtFor: { cf: law.cf, anesCf: law.anesCf, behavioral: law.behavioral },
  floor: { value: Math.round(floorValue), clinicians: nFloorKept }, behavioral: { value: Math.round(bhi), clinicians: nBhi }, g2211: { clinicians: g2211.n, dollars2026: Math.round(g2211.y26), b1SameVisits2027: Math.round(g2211.y27) }, clinicians: n, cut: nCut, raise: nRaise, flat: n - nCut - nRaise, noLocality: nNoLoc, noFeeScheduleLines: nEmpty,
  pctQuantiles: { p10: q(0.1), p25: q(0.25), median: q(0.5), p75: q(0.75), p90: q(0.9) },
  overall: { pct: all.full / all.base - 1, cf: all.cf / all.base - 1, rvu: all.rvu / all.cf - 1, gpci: all.full / all.rvu - 1, base: all.base, change: all.full - all.base },
  rule: { cut: nCutRule, pct: ruleFull / all.base - 1, change: ruleFull - all.base },
  groups: Object.fromEntries(Object.entries(groups).map(([k, a]) => [k, { n: a.n, cut: a.cut, pct: a.full / a.base - 1, rvu: a.rvu / a.cf - 1, gpci: a.full / a.rvu - 1, bhi: a.full / (a.full - a.bhi) - 1, base: Math.round(a.base) }])),
};
writeFileSync(new URL("specialty_effects.json", import.meta.url), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ...out, groups: undefined }, null, 1));
