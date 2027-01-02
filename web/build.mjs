// Build docs/index.html: data + pre-rendered charts + copy, CSS and JS inlined; fonts copied; vercel.json CSP hashed.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { enact, presetLines, price, statement } from "./src/js/pricing.js";
import { cls, esc, historyChart, historyTable, pctFmt, scroller, specialtyChart, specialtyTable, usd, waterfall, distChart } from "./src/js/charts.js";
import { SPEC_NAMES } from "./src/js/names.js";
import { pctBins } from "./src/js/map.js";
import { inputsHash } from "../pipeline/stats/inputs.mjs";

const R = (p) => new URL(`../${p}`, import.meta.url);
const read = (p) => readFileSync(R(p), "utf8");
const json = (p) => JSON.parse(read(p));
const SITE_URL = process.env.SITE_URL || "https://relative-value-rho.vercel.app";
const FEEDBACK = "https://docs.google.com/forms/d/e/1FAIpQLSekdB41siZs44_4gLNBGD2OqalK2TGNk7o8Q0bHl20ggYBy_Q/viewform"
  + `?entry.2047320042=${encodeURIComponent("Relative Value")}&entry.1326474028=${encodeURIComponent(SITE_URL + "/")}`;


const law = json("pipeline/core/law2027.json"); // what Congress changed: its figures live there only
const ruleCodes = json("docs/data/codes.json"), ruleLocs = json("docs/data/localities.json"); // the final rule's own 2027 rates
// The rates in force, which everything on the page uses unless it says "final rule".
const { table: codes, localities } = enact({ table: ruleCodes, localities: ruleLocs.localities }, law);
const locs = { ...ruleLocs, localities };
const specs = json("docs/data/specialties.json");
const effects = json("pipeline/stats/specialty_effects.json");
const b12 = json("pipeline/stats/cms_b12.json");
const CFR = codes.cf[2027].nonqp / codes.cf[2026].nonqp - 1;

/* ---------- the 2027 law (pipeline/core/law2027.json) ---------- */
if (law.until !== "2028-01-01") throw new Error("law2027.json: the page prices one set of rates for all of 2027; this date splits the year. Rework the pricing and copy.");
// CMS's January factors must be the final rule's raised by the law's percentage, give or take CMS's rounding.
for (const t of ["cf", "anesCf"]) for (const k of ["nonqp", "qp"]) {
  if (Math.abs(law[t][k] - ruleCodes[t][2027][k] * (1 + law.increase[k])) > 0.00015) throw new Error(`law2027.json ${t}.${k} ${law[t][k]} isn't the 2027 factor ${ruleCodes[t][2027][k]} raised by ${law.increase[k]}.`);
}
if (effects.inputs !== inputsHash(law)) throw new Error("pipeline/stats/specialty_effects.json is out of date (rates, localities, pricing code or the law changed): re-run node pipeline/stats/specialty_effects.mjs.");
// "Pub. L. 119-XXX" once posted; until then "H.R. 2290, signed 12/29/2026".
const LAW = /^Pub\. L\./.test(law.law) ? law.law : `${law.bill}, ${law.law}`;
const DATA_DATE = `January 1, 2027 (CY2027 PFS final rule, CMS's January 2027 rate file and ${LAW})`;
const THROUGH = "December 31, 2027";
const INC = pctFmt(law.increase.nonqp, 3).slice(1), INC_QP = pctFmt(law.increase.qp, 3).slice(1); // "2.365%", "1.864%"
const BHI = law.behavioral.codes, BHI_PCT = (y) => `${Math.round(law.behavioral.pct[y] * 100)}%`;
// SPEC_LEDE: "within a tenth of a cent".
if (Math.abs(codes.cf[2027].nonqp - codes.cf[2026].nonqp) >= 0.001) throw new Error("The copy says the 2027 conversion factor is the same as 2026's; with these rates it isn't. Rewrite it.");

/* ---------- specialty rows ---------- */
// About half of what radiation oncologists billed in the clinician file was under codes replaced in 2026 (G6015, 77014),
// which have no 2026 or 2027 rate: too little left to price the specialty on.
const CMS_BASIS = new Set(["RADIATION ONCOLOGY AND RADIATION THERAPY CENTERS"]);
const rows = specs.specialties
  .filter((s) => SPEC_NAMES[s.name])
  .map((s) => {
    const e = effects.groups[s.name];
    const anes = s.name === "ANESTHESIOLOGY" || s.name === "NURSE ANES / ANES ASST";
    const cf = anes ? codes.anesCf[2027].nonqp / codes.anesCf[2026].nonqp - 1 : CFR;
    // The same services, clinician by clinician. Where the file can't support that, CMS's figure with the other two changes.
    const basis = CMS_BASIS.has(s.name) ? "cms" : "services";
    const all = basis === "cms" ? (1 + s.cms.combined) * (1 + cf) * (1 + e.gpci) - 1 : e.pct;
    return {
      key: s.name, name: SPEC_NAMES[s.name], cms: s.cms.combined, all, basis,
      allowedMil: s.allowedMil, practitionersK: s.practitionersK, dist: s.dist, preset: s.preset,
    };
  })
  .sort((a, b) => b.all - a.all);
// The prose below names these specialties; fail the build if the data moves them.
if (rows[0].key !== "CLINICAL SOCIAL WORKER" || rows[1].key !== "CLINICAL PSYCHOLOGIST" || rows[rows.length - 1].key !== "ORTHOPEDIC SURGERY") {
  throw new Error(`SPEC_BODY names clinical social workers and psychologists as the biggest gains and orthopedic surgery as the biggest loss; the data now has ${rows[0].key}, ${rows[1].key} first and ${rows[rows.length - 1].key} last. Update SPEC_BODY.`);
}
const nCut = rows.filter((r) => cls(r.all) === "cut").length;
const nRaise = rows.filter((r) => cls(r.all) === "raise").length;
const pick = (k) => rows.find((r) => r.key === k);

/* ---------- demo statement (typical family medicine, national) ---------- */
const DEMO_SPEC = "FAMILY PRACTICE";
const demoSpec = pick(DEMO_SPEC);
const demoLines = presetLines(demoSpec.preset.slice(0, 6));
const fx = json("docs/data/m25.json");
const demoRes = statement(demoLines, {
  table: codes, loc: { g26: [1, 1, 1], g27: [1, 1, 1] }, anesWeights: locs.anesWeights, cfKind: "nonqp", m25: fx.factors[DEMO_SPEC],
});
function demoHtml() {
  let body = "";
  for (const r of demoRes.rows) {
    const code = r.line.mod ? `${r.line.hcpcs}-${r.line.mod}` : r.line.hcpcs;
    const p26 = r.y26 / r.line.services, p27 = r.y27 / r.line.services;
    body += `<tr><td class="code">${code}</td><td class="lbl">${esc(codes.labels[r.line.hcpcs] || "")}${r.line.pos === "F" ? "<small>in a facility</small>" : ""}</td><td class="n v">${usd(p26)}</td><td class="n v y27">${usd(p27)}</td><td class="n v chg ${cls(p27 / p26 - 1)}">${pctFmt(p27 / p26 - 1)}</td></tr>`;
  }
  const pct = demoRes.pct;
  return `<div class="printer"><div class="slot" aria-hidden="true"><i></i></div><div class="paper-clip"><div class="sheet">
    <div class="sheet-title"><span>FAMILY MEDICINE, 2026 VS 2027</span><span>National rates</span></div>
    <div class="stamp ${cls(pct)}" aria-hidden="true">${pct < 0 ? "CUT" : "RAISE"} ${pctFmt(Math.abs(pct)).slice(1)}<small>2027 vs 2026</small></div>
    <div class="lines-wrap"><table class="lines">
      <thead><tr><th>Code</th><th>Service</th><th class="n">2026</th><th class="n">2027</th><th class="n">Change</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="2">Yearly total, these six${demoRes.adj.mod25.y27 ? "*" : ""}</td><td class="n v">${usd(demoRes.totals.base, 0)}</td><td class="n v y27">${usd(demoRes.totals.full, 0)}</td><td class="n v chg ${cls(pct)}">${pctFmt(pct)}</td></tr></tfoot>
    </table></div>
    <p class="caption">The six services that bring an average family physician the most Medicare payment in CMS's 2025 claims, at national rates.${demoRes.adj.mod25.y27 ? " *Includes CMS's average cut for visits on the same day as a procedure." : ""}</p>
  </div></div></div>`;
}

/* ---------- conversion factor waterfall ---------- */
const cf26 = codes.cf[2026].nonqp, cfRule = ruleCodes.cf[2027].nonqp, cfNoBump = 32.5863, cfUpd = cfNoBump * 1.0025;
// The literals above are CMS's published steps; fail the build if the data no longer agrees with them.
if (Math.abs(cfNoBump * 1.0025 * 0.9988 - cfRule) >= 0.0006 || Math.abs(cf26 / 1.025 - cfNoBump) >= 0.0006) {
  throw new Error("Conversion factor waterfall literals (cfNoBump, +0.25%, -0.12%) no longer reproduce codes.json; update build.mjs.");
}
const steps = [
  { label: "2026 conversion factor", sub: "includes a one-year 2.50% increase", value: cf26 },
  { label: "The 2.50% increase ends", sub: "Pub. L. 119-21 §71202", value: cfNoBump - cf26 },
  { label: "Annual update set by law, +0.25%", sub: "SSA §1848(d)(20); +0.75% for QPs", value: cfUpd - cfNoBump },
  { label: "Budget neutrality, −0.12%", sub: "keeps RVU changes from adding cost", value: cfRule - cfUpd },
  { label: `Congress's 2027 increase, +${INC}`, sub: `${law.bill}, ${law.increase.section}`, value: codes.cf[2027].nonqp - cfRule },
  { label: "2027 conversion factor", sub: "for clinicians who aren't QPs", value: codes.cf[2027].nonqp },
];

/* ---------- history ---------- */
const hist = read("pipeline/history/history.csv").trim().split(/\r?\n/);
const hh = hist[0].split(",");
const parseCsv = (line) => { const out = []; let cur = "", q = false; for (const ch of line) { if (ch === '"') q = !q; else if (ch === "," && !q) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; };
let meiRun = null;
const series = hist.slice(1).map(parseCsv).map((p) => {
  const o = Object.fromEntries(hh.map((k, i) => [k, p[i]]));
  const year = Number(o.year);
  const cf = Number(o.cf_wtd || o.cf);
  meiRun = meiRun == null ? cf : meiRun * (1 + Number(o.mei_pct) / 100);
  return { year, cf, mei: meiRun };
});
if (series[series.length - 1].cf !== law.cf.nonqp) throw new Error("history.csv's 2027 conversion factor isn't law2027.json's.");
const h0 = series[0], hN = series[series.length - 1];

/* ---------- drivers (CMS-1848-F, public-inspection page cites) ---------- */
const p90837 = [2026, 2027].map((rvuYear) => price(codes, "90837", { rvuYear, pos: "O" }));
// Joint replacement: the copy names 27130 and 27447 with one pair of work RVUs.
const tka = codes.codes["27447"], tha = codes.codes["27130"];
if (tka[0] !== tha[0] || tka[4] !== tha[4]) throw new Error(`Drivers copy gives 27130 and 27447 one pair of work RVUs; the data has 27130 ${tha[0]} -> ${tha[4]}, 27447 ${tka[0]} -> ${tka[4]}. Update the joint-replacement driver.`);
const pTka = [2026, 2027].map((rvuYear) => price(codes, "27447", { rvuYear, pos: "F" }));
const tkaPct = pctFmt(pTka[1] / pTka[0] - 1, 0);
// B1 on a level-4 established office visit (16% of its 2027 non-facility total RVUs) vs the G2211 it replaces (2026 total).
if (codes.b1.b1 !== 0.16 || codes.b1.b2 !== 0.32) throw new Error(`Copy says B1 is 16% and B2 32% of total RVUs; codes.json has ${codes.b1.b1}, ${codes.b1.b2}. Update the G2211 driver, HOW_NOTES and methods.`);
const e214 = codes.codes["99214"];
const b1Rvu = (codes.b1.b1 * (e214[4] + e214[5] + e214[7])).toFixed(2);
const g2211 = codes.codes.G2211;
const g2211Rvu = (g2211[0] + g2211[1] + g2211[3]).toFixed(2);
// Without the work GPCI floor: the lowest final-rule work GPCI and the localities at it.
const ruleL = Object.values(ruleLocs.localities);
const minWork27 = Math.min(...ruleL.map((l) => l.g27[0]));
const andList = (a) => (a.length < 3 ? a.join(" and ") : `${a.slice(0, -1).join(", ")}, and ${a[a.length - 1]}`);
const lowestTxt = `${andList(ruleL.filter((l) => l.g27[0] === minWork27).map((l) => l.name))} would be lowest, at ${minWork27.toFixed(3)}`;
const drivers = [
  ["−20%", "Same-day visits with modifier 25", "This applies when an office visit billed with modifier 25 falls on the same day as a procedure with a 0-day global period, by the same physician or a same-specialty colleague in the group. The higher-paid of the two is paid in full. The other is paid 20% less. In CMS's examples, a second 0-day procedure that day is paid at 50%. The 20% cut doesn't stack with the existing multiple-procedure reduction (CMS modifier 25 Q&A, updated December 10, 2026). CMS had proposed 50% across 0-, 10- and 90-day globals. The final 20% cut hits dermatology, otolaryngology and podiatry hardest (PI pp. 402–403, 1975)."],
  ["G2211 → B1", "The complexity add-on becomes a modifier", `G2211 ends. Office and home visits that would have qualified for it (ongoing, longitudinal care) instead carry modifier B1, worth 16% of the visit's total RVUs, or B2 (32%) when billed by clinicians in a Shared Savings Program ACO or by LEAD Participant Providers. On a level-4 established office visit B1 adds ${b1Rvu} RVU; G2211 added ${g2211Rvu} (PI pp. 326, 329, 341; CMS B1/B2 file). In setting 2027 rates, CMS expects B1 and B2 to pay about $${(b12.b12Dollars2027 / 1e9).toFixed(1)} billion in 2027. For comparison, the G2211 visits in CMS's ${effects.dataYear} clinician file paid $${Math.round(effects.g2211.dollars2026 / 1e6)} million for the add-on at 2026 rates. B1 on those same visits would pay $${Math.round(effects.g2211.b1SameVisits2027 / 1e6)} million.`],
  ["½", "The indirect practice cost index is halved", "CMS is removing the index it uses to spread indirect practice costs across specialties. Half goes in 2027 and the rest in 2028. A new cap limits how much the practice-expense value of most existing codes can change, to 5% a year. New, revised and revalued codes are exempt (PI pp. 38–42)."],
  [tkaPct, "Total hip and knee replacement", `The work RVUs for total hip (27130) and total knee (27447) replacement fall from ${tka[0].toFixed(2)} to ${tka[4].toFixed(2)}. The national facility payment for a total knee drops from ${usd(pTka[0])} to ${usd(pTka[1])}.`],
  [pctFmt(p90837[1] / p90837[0] - 1, 1), "Behavioral health", `Two changes lift psychotherapy: the last of four annual increases to behavioral health work values, and the practice-expense changes. Nationally, 90837 in an office goes from $${p90837[0].toFixed(2)} to $${p90837[1].toFixed(2)}. In CMS's own table, clinical social workers (${pctFmt(pick("CLINICAL SOCIAL WORKER").cms, 0)}) and psychologists (${pctFmt(pick("CLINICAL PSYCHOLOGIST").cms, 0)}) gain the most (PI pp. 1973–1974).`],
  [BHI_PCT(2027), "Behavioral health integration", `Separately, Congress raised the rate for six behavioral health integration codes, including the collaborative care model (${BHI.join(", ")}). They pay ${BHI_PCT(2027)} of the usual amount in 2027, ${BHI_PCT(2028)} in 2028 and ${BHI_PCT(2029)} in 2029. The increase is not offset by cuts elsewhere (${LAW}, ${law.behavioral.section}). This page prices them as the law reads; CMS hadn't published instructions as of January 1. Few clinicians bill them: ${effects.behavioral.clinicians.toLocaleString("en-US")} in CMS's ${effects.dataYear} file, for whom the change adds about $${Math.round(effects.behavioral.value / 1e6)} million.`],
  ["Not in 2027", "The efficiency adjustment", "In 2026, CMS cut work RVUs by 2.5% for services that aren't based on time. That cut is not repeated in 2027. CMS plans one every three years, and the next is in 2029 (PI pp. 114–115)."],
];

/* ---------- copy ---------- */
// methods.html is static text with ${name} placeholders for figures that come from the data.
function fillMethods(src) {
  const m = {
    effects_year: String(effects.dataYear),
    cf26: usd(codes.cf[2026].nonqp, 4), cf26qp: usd(codes.cf[2026].qp, 4),
    cf27: usd(codes.cf[2027].nonqp, 4), cf27qp: usd(codes.cf[2027].qp, 4),
    anes26: usd(codes.anesCf[2026].nonqp, 4), anes27: usd(codes.anesCf[2027].nonqp, 4),
    rule_cf: usd(cfRule, 4), rule_cf_qp: usd(ruleCodes.cf[2027].qp, 4),
    anes27qp: usd(codes.anesCf[2027].qp, 4), inc: INC, inc_qp: INC_QP, through: THROUGH,
    law: esc(LAW), act: esc(law.act), law_text: esc(law.text), law_url: esc(law.url),
    inc_sec: esc(law.increase.section), floor_sec: esc(law.workFloor.section), bhi_sec: esc(law.behavioral.section),
    bhi_codes: BHI.join(", "), bhi27: BHI_PCT(2027),
    b12_bil: `$${(b12.b12Dollars2027 / 1e9).toFixed(1)}`,
    clinicians_mil: (effects.clinicians / 1e6).toFixed(2),
  };
  return src.replace(/\$\{(\w+)\}/g, (_, k) => {
    if (!(k in m)) throw new Error(`methods.html placeholder \${${k}} has no value in build.mjs fillMethods`);
    return m[k];
  });
}
const below = ruleL.filter((l) => l.g27[0] < 1).length;
const nLoc = Object.keys(locs.localities).length;
const pct0 = (v) => `${Math.round(v * 100)}%`;
const mil = (v) => `${(v / 1e6).toFixed(2)} million`;
const bil = (v) => `$${(Math.abs(v) / 1e9).toFixed(1)} billion`;
const up = (v, d = 1) => pctFmt(Math.abs(v), d).slice(1); // the size of a change, no sign
const ortho = pick("ORTHOPEDIC SURGERY"), csw = pick("CLINICAL SOCIAL WORKER"), ent = pick("OTOLARNGOLOGY"), psy = pick("CLINICAL PSYCHOLOGIST"), fam = pick("FAMILY PRACTICE");
if (rows[rows.length - 2] !== ent) throw new Error("SPEC_BODY names otolaryngology as the second-biggest loss; it no longer is.");
if (!(fam.all < -0.0005 && fam.cms > 0.0005)) throw new Error("SPEC_GAP uses family medicine as the example where CMS's table and the same services disagree in sign; they no longer do.");
const prevented = effects.overall.change - effects.rule.change;
const incValue = prevented - effects.floor.value - effects.behavioral.value;
/* One service's change across localities, for the map's lede. */
const moves = Object.values(locs.localities).map((l) => ({ name: l.name, v: price(codes, "99214", { rvuYear: 2027, gpci: l.g27, pos: "O" }) / price(codes, "99214", { rvuYear: 2026, gpci: l.g26, pos: "O" }) - 1 })).sort((a, b) => a.v - b.v);
const moveLo = moves[0], moveHi = moves[moves.length - 1];
const congressRows = [
  ["Conversion factor", usd(cfRule, 4), usd(codes.cf[2027].nonqp, 4)],
  ["Same services, against 2026", pctFmt(effects.rule.pct), pctFmt(effects.overall.pct)],
  ["In dollars a year", `${usd(effects.rule.change / 1e9, 1)}B`, `${usd(effects.overall.change / 1e9, 1)}B`],
  ["Clinicians paid less", pct0(effects.rule.cut / effects.clinicians), pct0(effects.cut / effects.clinicians)],
  ["Localities with a work GPCI below 1.0", `${below} of ${nLoc}`, "None"],
  ["Six behavioral health integration codes", "Usual amount", `${BHI_PCT(2027)} of it`],
];
const MAP_SERVICES = [["99214|O", "Established-patient office visit, level 4"], ["99213|O", "Established-patient office visit, level 3"], ["99232|F", "Hospital follow-up visit, level 2"], ["99284|F", "ED visit, level 4"], ["90837|O", "Psychotherapy, 60 minutes"], ["27447|F", "Total knee replacement"], ["93306|O", "Complete echocardiogram"], ["66984|F", "Cataract removal with lens implant"]];
// The map's colors say "red is paid less, blue more": every locality must land in a bin of its own sign.
for (const [v, label] of MAP_SERVICES) {
  const [k, pos] = v.split("|"), chg = (a, b) => price(codes, k, { rvuYear: 2027, gpci: b, pos }) / price(codes, k, { rvuYear: 2026, gpci: a, pos }) - 1;
  const bins = pctBins(chg());
  for (const l of Object.values(localities)) { const c = chg(l.g26, l.g27); if (c < 0 !== (bins.of(c)[0] === "q")) throw new Error(`Map: ${label} changes ${pctFmt(c, 2)} in ${l.name}, but its bin is the other color. Rework pctBins in map.js.`); }
}
const copy = {
  DESCRIPTION: `Medicare's 2027 physician fee schedule pays about the same in total, but not to the same people: orthopedic surgery ${pctFmt(ortho.all)}, clinical social workers ${pctFmt(csw.all)}. See every specialty's change and price any clinician's own services and locality.`,
  HERO_DEK: `In 2027 Medicare pays clinicians about the same overall, but splits it differently. The services that ${mil(effects.clinicians)} clinicians billed in ${effects.dataYear} pay <strong>${up(effects.overall.pct)}</strong> less at 2027 rates than at 2026 rates. Orthopedic surgery loses <strong>${up(ortho.all)}</strong>, clinical social workers gain <strong>${up(csw.all)}</strong>, and <strong>${pct0(effects.cut / effects.clinicians)}</strong> of clinicians are paid less. Look up any clinician below.`,
  LOOKUP_NOTE: `Names, NPIs and service counts are from CMS's public file of Medicare Part B services by clinician (${effects.dataYear}, the latest year published). Your searches and entries are not recorded or sent anywhere. Page views are counted anonymously with Vercel Web Analytics: no cookies, no personal identifiers, only the page path.`,
  HERO_CHIPS: ["FAMILY PRACTICE", "INTERNAL MEDICINE", "CARDIOLOGY", "ORTHOPEDIC SURGERY", "DERMATOLOGY", "NURSE PRACTITIONER", "CLINICAL SOCIAL WORKER", "OPHTHALMOLOGY", "EMERGENCY MEDICINE", "RADIOLOGY"]
    .map((k) => `<button type="button" class="chip" data-spec="${esc(k)}">${esc(SPEC_NAMES[k])}</button>`).join(""),
  SPEC_LEDE: `Medicare pays for a service by multiplying its relative value units (RVUs) by a dollar amount, the conversion factor. That dollar amount is within a tenth of a cent of last year's. What changed is the RVUs, so some specialties gain while others lose.`,
  SPEC_FACTS: `Across every clinician in CMS's file, 2027 rates pay $${Math.round(-effects.overall.change / 1e6)} million (${up(effects.overall.pct)}) less a year than 2026 rates for the same services. The median clinician's change is ${pctFmt(effects.pctQuantiles.median)}. Half of all clinicians fall between ${pctFmt(effects.pctQuantiles.p25)} and ${pctFmt(effects.pctQuantiles.p75)}.`,
  SPEC_GAP: `In the chart, hollow marks are CMS's own estimates. For primary care they look better than this page's figures: family medicine is ${pctFmt(fam.cms, 0)} in CMS's table and ${pctFmt(fam.all)} on this page. Much of that gap is likely the new visit add-on, billed as modifier B1 or B2, which replaces G2211. CMS expects it to pay about ${bil(b12.b12Dollars2027)}. This page counts it only on visits that were billed with G2211 in ${effects.dataYear}. A practice that uses the add-on on more visits will do better than the figures here.`,
  N_CUT: String(nCut),
  N_RAISE: String(nRaise),
  SPEC_BODY: `Clinical social workers (${pctFmt(csw.all)}) and psychologists (${pctFmt(psy.all)}) gain the most. Two changes drive that: new practice-expense values, and the last of four annual increases to the work values of behavioral health services. Orthopedic surgery (${pctFmt(ortho.all)}) and otolaryngology (${pctFmt(ent.all)}) lose the most. Three changes drive that: a new cut when a visit and a procedure fall on the same day (modifier 25), the halving of an index CMS uses to spread indirect practice costs across specialties, and, for joint replacement, ${/^(8|11|18)/.test(tkaPct.slice(1)) ? "an" : "a"} ${tkaPct.slice(1)} cut per case. Click a specialty to price a typical practice.`,
  SPEC_NOTE: `Each figure is a change in payment per service, holding the mix of services fixed. More or fewer services will move actual revenue. Anesthesia services use the anesthesia conversion factor (${pctFmt(codes.anesCf[2027].nonqp / codes.anesCf[2026].nonqp - 1)}).`,
  SPEC_CHART: scroller(specialtyChart(rows), "Specialty chart") + specialtyTable(rows),
  SPEC_CAPTION: `Filled mark: this page's figure. It prices each clinician's ${effects.dataYear} services at 2026 and 2027 rates in their own locality, then adds them up by specialty. Hollow mark: CMS's estimate of how RVU changes alone affect 2027 allowed charges, in whole percents (CY2027 PFS final rule specialty impact file, updated November 5, 2026). Radiation oncology's filled mark is CMS's figure with the conversion factor and geographic changes, because about half of that specialty's ${effects.dataYear} billing used codes replaced in 2026. Suppliers and facilities (labs, testing facilities, portable x-ray) are left off.`,
  SPEC_OPTIONS: [...rows].sort((a, b) => a.name.localeCompare(b.name)).filter((r) => r.preset.length).map((r) => `<option value="${esc(r.key)}"${r.key === DEMO_SPEC ? " selected" : ""}>${esc(r.name)}</option>`).join(""),
  STATEMENT_STATIC: `<p class="empty">The statement needs JavaScript. The specialty chart above and the methods below work without it.</p>`,
  STATEMENT_NOTE: `2027 rates are the ones in force from January 1 through ${THROUGH}. They include Congress's ${INC} increase (${INC_QP} with the QP box ticked) and the work floor, which keeps every locality's index for physician work at 1.0 or higher. A QP is a clinician who meets CMS's thresholds for taking part in an advanced alternative payment model. LEAD is CMS's Long-term Enhanced ACO Design model. Rates are Medicare allowed amounts (Medicare's payment plus the patient's coinsurance) before sequestration and MIPS adjustments, which this page doesn't price. Place of service follows CMS's file: “Office” is non-facility, “Facility” is a hospital or ASC. A clinician's locality comes from the practice ZIP in CMS's file; clinicians who work in several localities are priced in one.`,
  DIST_LEDE: "CMS also estimates how the change spreads across individual practitioners. In most specialties, many clinicians land well above or below the average, because practices bill different mixes of services.",
  DIST_NOTE: "These bars count RVU changes only. They leave out the conversion factor and geographic changes. Anesthesia services are excluded, as in CMS's file.",
  DIST_CHART: scroller(distChart(pick(DEMO_SPEC).dist, specs.bins), "Distribution chart"),
  MAP_LEDE: `Medicare adjusts every payment for local costs with three geographic practice cost indices (GPCIs): one each for work, practice expense and malpractice. For 2027, CMS changed them in nearly all of its ${nLoc} payment localities. The change for the same level-4 office visit runs from ${pctFmt(moveLo.v)} in ${esc(moveLo.name)} to ${pctFmt(moveHi.v)} in ${esc(moveHi.name)}.`,
  MAP_OPTIONS: MAP_SERVICES
    .map(([v, l], i) => `<option value="${v}"${i ? "" : " selected"}>${esc(l)} (${v.split("|")[0]})</option>`).join(""),
  MAP_ALT: "Map of US counties shaded by the 2026-to-2027 change in Medicare payment for the selected service in each payment locality.",
  MAP_CAPTION: `Each county takes its Medicare payment locality's rate (CMS 2026 locality-county file). 2027 GPCIs are from Addendum E of the CY2027 final rule, with work GPCIs held at the 1.0 floor Congress kept. Rates are for clinicians who aren't QPs.`,
  WHY_LEDE: `Congress's one-year 2.50% increase for 2026 ended, and the final rule let the conversion factor fall ${up(cfRule / cf26 - 1, 2)}. A new one-year increase of ${INC} puts it back almost exactly where it was. So nearly all of this year's overall change comes from RVUs, not the conversion factor.`,
  WATERFALL: scroller(waterfall(steps), "Conversion factor chart"),
  WATERFALL_CAPTION: `CY2027 PFS final rule, Table D-B2; CMS's January 2027 rate file (RVU27A) for the last step. Qualifying participants in advanced alternative payment models (QPs) get a +0.75% update and a ${INC_QP} increase: ${usd(codes.cf[2026].qp, 4)} to ${usd(codes.cf[2027].qp, 4)}.`,
  CONGRESS_LEDE: `The final rule's own rates would have paid ${up(effects.rule.pct)} less than 2026 for the same services. Two laws signed in December replaced those rates, the first through March and the second for the rest of 2027. Together they are worth about ${bil(prevented)}: ${bil(incValue)} from the ${INC} increase, $${Math.round(effects.floor.value / 1e6)} million from keeping the work GPCI floor and $${Math.round(effects.behavioral.value / 1e6)} million from the behavioral health integration rate.`,
  CONGRESS_TABLE: `<table class="lines"><caption class="sr">2027 under the final rule alone and as the law now stands</caption><thead><tr><th>2027</th><th class="n">Final rule alone</th><th class="n">In force</th></tr></thead><tbody>${congressRows.map(([a, b, c]) => `<tr><td>${esc(a)}</td><td class="n v">${esc(b)}</td><td class="n v">${esc(c)}</td></tr>`).join("")}</tbody></table>`,
  CONGRESS_NEXT: `<li>The ${INC} increase ends on ${THROUGH}, and by law it doesn't carry into later rates (SSA §1848(t)(2)(C)). Without a new one, 2028 starts from a conversion factor ${up(1 / (1 + law.increase.nonqp) - 1)} lower, before that year's own update.</li>
      <li>The work GPCI floor ends the same day. At the final rule's 2027 indices, ${below} of ${nLoc} localities would fall below 1.0; ${esc(lowestTxt)}.</li>
      <li>The behavioral health integration rate steps down from ${BHI_PCT(2027)} to ${BHI_PCT(2028)}.</li>
      <li>CMS plans to remove the other half of the indirect practice cost index, which would shift more money between specialties (PI pp. 38–42).</li>
      <li>One new limit: from 2028, budget-neutrality adjustments can't move the conversion factor by more than 2.5% in a year (${esc(LAW)}, Div. A §214).</li>`,
  CONGRESS_SRC: `<a href="${esc(law.url)}" rel="noopener">${esc(law.act)}</a>, ${esc(LAW)}: increase ${esc(law.increase.section)}, work floor ${esc(law.workFloor.section)}, behavioral health integration ${esc(law.behavioral.section)}. The first law, H.R. 1520 (signed 12/12/2026), ran the increase and the floor through March 31. Both columns hold each clinician's ${effects.dataYear} services fixed.`,
  DRIVERS: drivers.map(([fig, h, p]) => `<li><span class="fig">${esc(fig)}</span><div><h4>${esc(h)}</h4><p>${esc(p)}</p></div></li>`).join(""),
  HISTORY_LEDE: `In ${h0.year} the conversion factor was $${h0.cf.toFixed(2)}. In ${hN.year} it is $${hN.cf.toFixed(2)}. Over the same years CMS's Medicare Economic Index, its own measure of the cost of running a practice, rose ${Math.round((hN.mei / h0.cf - 1) * 100)}%. Had the ${h0.year} conversion factor grown with that index (the MEI), it would be $${hN.mei.toFixed(2)} in ${hN.year}, ${(hN.mei / hN.cf).toFixed(1)} times the actual $${hN.cf.toFixed(2)}.`,
  HISTORY_NOTE: "Before 1998 Medicare had separate conversion factors for surgery, primary care and other services; the line follows the primary-care factor for 1993–1997. Years with a mid-year change use the day-weighted average. Values for 1992–1994 are from the House Ways and Means Green Book; later years from each year's final rule or CMS rate file. The 2027 MEI (2.6%) is CMS's estimate.",
  HISTORY_CHART: scroller(historyChart(series), "Conversion factor history chart") + historyTable(series),
  HISTORY_CAPTION: "Conversion factor (from 2026, the one for clinicians who aren't QPs) and the 1992 factor grown each year by the MEI used in that year's rule. Relative values are rescaled over time, so the conversion factor alone is not the price of any one service.",
  METHODS: fillMethods(read("web/src/methods.html")),
  FEEDBACK: FEEDBACK,
  DATA_DATE,
  SITE_URL,
};

/* ---------- boot data for the page script ---------- */
const bootData = {
  siteUrl: SITE_URL,
  dataYear: effects.dataYear,
  defaultSpec: DEMO_SPEC,
  anesWeights: locs.anesWeights,
  bins: specs.bins,
  law: { cf: law.cf, anesCf: law.anesCf, behavioral: { codes: BHI, pct: law.behavioral.pct, note: `2027 column: ${BHI_PCT(2027)} of the fee schedule amount, per the law (${LAW}, ${law.behavioral.section})` } },
  localities: Object.fromEntries(Object.entries(locs.localities).map(([k, l]) => [k, { name: l.name, state: l.state, g26: l.g26, g27: l.g27 }])),
  specs: rows.map((r) => ({ key: r.key, name: r.name, cms: r.cms, all: r.all, basis: r.basis, allowedMil: r.allowedMil, practitionersK: r.practitionersK, dist: r.dist, preset: r.preset })),
};

/* ---------- bundle ---------- */
const js = await build({ entryPoints: [new URL("src/js/main.js", import.meta.url).pathname], bundle: true, format: "esm", minify: true, write: false, target: "es2020" });
const jsText = js.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const css = read("web/src/styles/site.css");
let html = read("web/src/shell.html");
const fill = { ...copy, CSS: css, JS: jsText, BOOT: JSON.stringify(bootData).replace(/</g, "\\u003c"), DEMO: demoHtml() };
html = html.replace(/\{\{([A-Z_0-9]+)\}\}/g, (m, k) => {
  if (!(k in fill)) throw new Error(`missing fill ${k}`);
  return fill[k];
});

mkdirSync(R("docs/fonts"), { recursive: true });
for (const f of ["@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2", "@fontsource/courier-prime/files/courier-prime-latin-400-normal.woff2", "@fontsource/courier-prime/files/courier-prime-latin-700-normal.woff2"]) {
  copyFileSync(new URL(`node_modules/${f}`, import.meta.url), R(`docs/fonts/${f.split("/").pop()}`));
}
copyFileSync(new URL("src/favicon.svg", import.meta.url), R("docs/favicon.svg"));
writeFileSync(R("docs/index.html"), html);

const sha = (s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;
const scriptHash = sha(jsText);
const vercel = {
  $schema: "https://openapi.vercel.sh/vercel.json",
  framework: null,
  outputDirectory: "docs",
  redirects: [{ source: "/index.html", destination: "/", permanent: true }],
  headers: [
    { source: "/(.*)", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "Content-Security-Policy", value: `default-src 'self'; script-src 'self' ${scriptHash}; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` },
    ] },
    { source: "/fonts/(.*)", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
    { source: "/data/(.*)", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
  ],
};
writeFileSync(R("vercel.json"), JSON.stringify(vercel, null, 2) + "\n");
console.log(`docs/index.html ${(html.length / 1024).toFixed(0)} KB; ${nCut} cut, ${nRaise} raise; script ${scriptHash}`);
