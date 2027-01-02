// Build docs/index.html: data + pre-rendered charts + copy, CSS and JS inlined; fonts copied; vercel.json CSP hashed.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { presetLines, price, statement, yearBlend } from "./src/js/pricing.js";
import { esc, historyChart, historyTable, pctFmt, scroller, specialtyChart, specialtyTable, usd, waterfall, distChart } from "./src/js/charts.js";
import { SPEC_NAMES } from "./src/js/names.js";

const R = (p) => new URL(`../${p}`, import.meta.url);
const read = (p) => readFileSync(R(p), "utf8");
const json = (p) => JSON.parse(read(p));
const SITE_URL = process.env.SITE_URL || "https://relative-value-rho.vercel.app";
const FEEDBACK = "https://docs.google.com/forms/d/e/1FAIpQLSekdB41siZs44_4gLNBGD2OqalK2TGNk7o8Q0bHl20ggYBy_Q/viewform"
  + `?entry.2047320042=${encodeURIComponent("Relative Value")}&entry.1326474028=${encodeURIComponent(SITE_URL + "/")}`;
const DATA_DATE = "December 17, 2026 (CY2027 PFS final rule, with CMS's corrections through that date and the stopgap law, H.R. 1520)";

const codes = json("docs/data/codes.json");
const locs = json("docs/data/localities.json");
const specs = json("docs/data/specialties.json");
const effects = json("pipeline/stats/specialty_effects.json");
const b12 = json("pipeline/stats/cms_b12.json");
const CFR = codes.cf[2027].nonqp / codes.cf[2026].nonqp - 1;
const CFR_QP = codes.cf[2027].qp / codes.cf[2026].qp - 1;
const CF_CUT = pctFmt(CFR, 2).slice(1); // "2.31%", the size of the cut without its sign

/* ---------- the Jan-Mar 2027 stopgap (pipeline/core/stopgap.json: the bill's figures live there only) ---------- */
const sg = json("pipeline/core/stopgap.json");
// The pricing keeps the work floor exactly as long as the payment increase; a text that splits them needs new pricing.
if (sg.workFloorUntil !== sg.until) throw new Error(`stopgap.json: the work floor ends ${sg.workFloorUntil} but the increase ends ${sg.until}; the Jan-Mar pricing assumes one window. Update pricing.js and this build.`);
const day = (iso) => new Date(`${iso}T12:00:00Z`);
/* The December 29, 2026 law that runs the stopgap's increase and work floor through all of 2027. Interim: the page still
   prices "Jan-Mar" and the final rule side by side; NOTICE and the copy below say which one applies until it is rebuilt. */
const YEAR_LAW = {
  name: "Health Care Extenders and Improvement Act", cite: "H.R. 2290, signed 12/29/2026, Div. A §205 (work floor: Div. A §201)",
  url: "https://www.govinfo.gov/content/pkg/BILLS-119hr2290enr/html/BILLS-119hr2290enr.htm", through: "December 31, 2027",
};
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const lastDay = new Date(day(sg.until).getTime() - 864e5);
// The page states the stopgap as law. Until stopgap.json says it was signed, only a preview build may run.
if (!sg.law && process.env.STOPGAP_PREVIEW !== "1") {
  throw new Error('stopgap.json has no "law": the bill isn\'t enacted yet. Set "law" ("Pub. L. 119-XXX", or "signed MM/DD/YYYY" until the number is posted), or build a local preview with STOPGAP_PREVIEW=1.');
}
// "Pub. L. 119-XXX" once posted; until then "H.R. 1520, signed 12/12/2026".
const LAW = !sg.law ? "the stopgap bill" : /^Pub\. L\./.test(sg.law) ? sg.law : `${sg.bill}, ${sg.law}`;
const SG = {
  ...sg,
  // e.g. "January 1 through March 31, 2027", "Jan–Mar", "April 1"
  span: `${MONTH[day(sg.from).getUTCMonth()]} ${day(sg.from).getUTCDate()} through ${MONTH[lastDay.getUTCMonth()]} ${lastDay.getUTCDate()}, ${lastDay.getUTCFullYear()}`,
  short: `${MONTH[day(sg.from).getUTCMonth()].slice(0, 3)}–${MONTH[lastDay.getUTCMonth()].slice(0, 3)}`,
  last: `${MONTH[lastDay.getUTCMonth()]} ${lastDay.getUTCDate()}`, // "March 31"
  after: `${MONTH[day(sg.until).getUTCMonth()]} ${day(sg.until).getUTCDate()}`,
  // The full name once (the hero box, Methods); elsewhere the public law number, or the bill and signing date until it's posted.
  full: `${LAW}, ${sg.act}, ${sg.bumpSection}`,
  cite: `${LAW}, ${sg.bumpSection}`,
  floorCite: `${LAW}, ${sg.floorSection}`,
  pct: pctFmt(sg.bump.nonqp, 3).slice(1), pctQp: pctFmt(sg.bump.qp, 3).slice(1), // "2.365%", "1.864%"
  cf: sg.cf, anesCf: sg.anesCf, // CMS's January 2027 file (stopgap.json cfSource)
  w: effects.stopgap.yearShare, // the stopgap's share of the year's days: full year = w x Jan-Mar + (1 - w) x final rule
};
if (JSON.stringify(effects.stopgap.builtFor) !== JSON.stringify({ from: sg.from, until: sg.until, bump: sg.bump, cf: sg.cf, anesCf: sg.anesCf })) {
  throw new Error("pipeline/stats/specialty_effects.json was built for a different stopgap (dates or rates): re-run node pipeline/stats/specialty_effects.mjs.");
}
// CMS's January factors must be the final rule's raised by the law's percentage, give or take CMS's rounding.
for (const [name, stop, full] of [["cf", sg.cf, codes.cf[2027]], ["anesCf", sg.anesCf, codes.anesCf[2027]]]) {
  for (const k of ["nonqp", "qp"]) if (Math.abs(stop[k] - full[k] * (1 + sg.bump[k])) > 0.00015) throw new Error(`stopgap.json ${name}.${k} ${stop[k]} isn't the 2027 factor ${full[k]} raised by ${sg.bump[k]}.`);
}
const yearOf = (stop, all) => yearBlend(SG.w, stop, all);
// The copy says the increase roughly cancels the conversion factor cut (Jan-Mar lands near CMS's RVU-only table).
if (Math.abs((1 + CFR) * (1 + sg.bump.nonqp) - 1) > 0.003) {
  throw new Error("SPEC_STOPGAP and the hero box say the stopgap roughly cancels the conversion factor cut; with these rates it doesn't. Rewrite that copy.");
}

/* ---------- specialty rows ---------- */
const rows = specs.specialties
  .filter((s) => SPEC_NAMES[s.name])
  .map((s) => {
    const e = effects.groups[s.name];
    const gpci = e ? e.gpci : 0;
    const anes = s.name === "ANESTHESIOLOGY" || s.name === "NURSE ANES / ANES ASST";
    const cf = anes ? codes.anesCf[2027].nonqp / codes.anesCf[2026].nonqp - 1 : CFR;
    const all = (1 + s.cms.combined) * (1 + cf) * (1 + gpci) - 1;
    // Jan-Mar: the same relative values, the conversion factor raised by the stopgap, the work floor kept.
    const stop = (1 + s.cms.combined) * (1 + cf) * (1 + sg.bump.nonqp) * (1 + (e ? e.gpciStop : 0)) - 1;
    return {
      key: s.name, name: SPEC_NAMES[s.name], cms: s.cms.combined, cf, gpci, all, stop, year: yearOf(stop, all),
      allowedMil: s.allowedMil, practitionersK: s.practitionersK, dist: s.dist, preset: s.preset,
    };
  })
  .sort((a, b) => b.all - a.all);
// The prose below names these specialties; fail the build if the data moves them.
if (rows[0].key !== "CLINICAL SOCIAL WORKER" || rows[1].key !== "CLINICAL PSYCHOLOGIST" || rows[rows.length - 1].key !== "ORTHOPEDIC SURGERY") {
  throw new Error(`SPEC_BODY names clinical social workers and psychologists as the biggest gains and orthopedic surgery as the biggest loss; the data now has ${rows[0].key}, ${rows[1].key} first and ${rows[rows.length - 1].key} last. Update SPEC_BODY.`);
}
const nCut = rows.filter((r) => r.all < -0.0005).length;
const nRaise = rows.filter((r) => r.all > 0.0005).length;
const nCutStop = rows.filter((r) => r.stop < -0.0005).length;
// The stopgap is a flat percentage, so it leaves the gaps between specialties where the final rule put them.
const spread = (k) => Math.max(...rows.map((r) => r[k])) - Math.min(...rows.map((r) => r[k]));
const pts = (v) => `${(v * 100).toFixed(1)} points`;
const lift = rows.map((r) => r.stop - r.all);
const liftLo = Math.min(...lift), liftHi = Math.max(...lift);
const pick = (k) => rows.find((r) => r.key === k);

/* ---------- demo statement (typical family medicine, national) ---------- */
const DEMO_SPEC = "FAMILY PRACTICE";
const demoSpec = pick(DEMO_SPEC);
const demoLines = presetLines(demoSpec.preset.slice(0, 6));
const fx = json("docs/data/m25.json");
const demoRes = statement(demoLines, {
  table: codes, loc: { g26: [1, 1, 1], g27: [1, 1, 1] }, anesWeights: locs.anesWeights, cfKind: "nonqp", m25: fx.factors[DEMO_SPEC],
});
const cls = (v) => (v < -0.0005 ? "cut" : v > 0.0005 ? "raise" : "");
function demoHtml() {
  let body = "";
  for (const r of demoRes.rows) {
    const code = r.line.mod ? `${r.line.hcpcs}-${r.line.mod}` : r.line.hcpcs;
    const p26 = r.y26 / r.line.services, p27 = r.y27 / r.line.services;
    body += `<tr><td class="code">${code}</td><td class="lbl">${esc(codes.labels[r.line.hcpcs] || "")}${r.line.pos === "F" ? "<small>in a facility</small>" : ""}</td><td class="n v">${usd(p26)}</td><td class="n v y27">${usd(p27)}</td><td class="n v chg ${cls(p27 / p26 - 1)}">${pctFmt(p27 / p26 - 1)}</td></tr>`;
  }
  const pct = demoRes.pct;
  return `<div class="printer"><div class="slot" aria-hidden="true"><i></i></div><div class="paper-clip"><div class="sheet">
    <div class="sheet-title"><span>REMITTANCE PREVIEW, CY2027</span><span>National rates</span></div>
    <div class="stamp ${cls(pct)}" aria-hidden="true">${pct < 0 ? "CUT" : "RAISE"} ${pctFmt(Math.abs(pct)).slice(1)}<small>2027 vs 2026</small></div>
    <div class="lines-wrap"><table class="lines">
      <thead><tr><th>Code</th><th>Service</th><th class="n">2026</th><th class="n">2027</th><th class="n">Change</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="2">A year of these six${demoRes.adj.mod25.y27 ? "*" : ""}</td><td class="n v">${usd(demoRes.totals.base, 0)}</td><td class="n v y27">${usd(demoRes.totals.full, 0)}</td><td class="n v chg ${cls(pct)}">${pctFmt(pct)}</td></tr></tfoot>
    </table></div>
    <p class="caption">An average family physician's six highest-paid services in CMS's 2025 claims, at national rates.${demoRes.adj.mod25.y27 ? " *Total includes CMS's average modifier-25 reduction." : ""}</p>
  </div></div></div>`;
}

/* ---------- conversion factor waterfall ---------- */
const cf26 = codes.cf[2026].nonqp, cfNoBump = 32.5863, cfUpd = cfNoBump * 1.0025;
// The literals above are CMS's published steps; fail the build if the data no longer agrees with them.
if (Math.abs(cfNoBump * 1.0025 * 0.9988 - codes.cf[2027].nonqp) >= 0.0006 || Math.abs(cf26 / 1.025 - cfNoBump) >= 0.0006) {
  throw new Error("Conversion factor waterfall literals (cfNoBump, +0.25%, -0.12%) no longer reproduce codes.json; update build.mjs.");
}
const steps = [
  { label: "2026 conversion factor", sub: "includes a one-year 2.50% increase", value: cf26 },
  { label: "The 2.50% increase ends", sub: "Pub. L. 119-21 §71202", value: cfNoBump - cf26 },
  { label: "Statutory update, +0.25%", sub: "SSA §1848(d)(20); +0.75% for QPs", value: cfUpd - cfNoBump },
  { label: "Budget neutrality, −0.12%", sub: "offsets 2027 relative-value changes", value: codes.cf[2027].nonqp - cfUpd },
  { label: "2027 conversion factor", sub: "non-qualifying APM", value: codes.cf[2027].nonqp },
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
// 2027 changes mid-year (the stopgap): like 2024, the history uses the day-weighted average conversion factor.
const h27 = series.find((d) => d.year === 2027);
if (h27) h27.cf = yearOf(SG.cf.nonqp, codes.cf[2027].nonqp);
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
// The end of the work GPCI floor: the lowest 2027 work GPCI and the localities at it.
const minWork27 = Math.min(...Object.values(locs.localities).map((l) => l.g27[0]));
const lowest = Object.values(locs.localities).filter((l) => l.g27[0] === minWork27).map((l) => l.name);
const andList = (a) => (a.length < 3 ? a.join(" and ") : `${a.slice(0, -1).join(", ")}, and ${a[a.length - 1]}`);
const lowestTxt = `${andList(lowest)} ${lowest.length === 1 ? "falls" : "fall"} furthest, to ${minWork27.toFixed(3)}.`;
const drivers = [
  [pctFmt(CFR, 2), "The conversion factor", `${usd(codes.cf[2026].nonqp, 4)} becomes ${usd(codes.cf[2027].nonqp, 4)}. Losing 2026's one-year 2.50% increase takes off ${pctFmt(cfNoBump / cf26 - 1, 2).slice(1)}, more than the whole drop; the statute's +0.25% update gives a little back, and a −0.12% budget-neutrality factor takes some of that away. Qualifying APM participants get ${usd(codes.cf[2027].qp, 4)} (${pctFmt(CFR_QP, 2)}). CMS's specialty table leaves this out: the conversion factor updates "are not captured in the specialty impacts" (PI pp. 1971–1977). For ${SG.span}, the stopgap raises payments ${SG.pct} (${SG.pctQp} for qualifying APM participants), to a conversion factor of ${usd(SG.cf.nonqp, 4)}, or ${usd(SG.cf.qp, 4)} for qualifying APM participants (${SG.cite}; CMS RVU27A).`],
  ["−20%", "Same-day visits with modifier 25", "When an office visit billed with modifier 25 falls on the same day as a 0-day-global procedure by the same physician, or a same-specialty colleague in the group, the higher-paid of the two is paid in full and the other is paid 20% less. A second 0-day procedure that day is paid at 50% in CMS's examples; the 20% cut doesn't stack with the existing multiple-procedure reduction (CMS modifier 25 Q&A, updated December 10, 2026). CMS had proposed 50% across 0-, 10- and 90-day globals. It hits dermatology, otolaryngology and podiatry hardest (PI pp. 402–403, 1975)."],
  ["G2211 → B1", "The complexity add-on becomes a modifier", `G2211 ends. Office and home visits that would have qualified for it (ongoing, longitudinal care) instead carry modifier B1, worth 16% of the visit's total RVUs, or B2 (32%) when billed by clinicians in a Shared Savings Program ACO or by LEAD Participant Providers. On a level-4 established office visit B1 adds ${b1Rvu} RVU; G2211 added ${g2211Rvu} (PI pp. 326, 329, 341; CMS B1/B2 file). CMS's budget-neutrality math expects B1 and B2 to pay about $${(b12.b12Dollars2027 / 1e9).toFixed(1)} billion in 2027. In CMS's ${effects.dataYear} clinician file G2211 paid $${Math.round(effects.g2211.dollars2026 / 1e6)} million at 2026 rates; B1 on those same visits would pay $${Math.round(effects.g2211.b1SameVisits2027 / 1e6)} million.`],
  ["½", "The indirect practice cost index is halved", "CMS is removing the index it uses to spread indirect practice costs across specialties: half in 2027, all of it in 2028. A new cap limits most existing codes' practice-expense change to 5% a year; new, revised and revalued codes are exempt (PI pp. 38–42)."],
  [tkaPct, "Total hip and knee replacement", `Work RVUs for 27130 and 27447 fall from ${tka[0].toFixed(2)} to ${tka[4].toFixed(2)}. With the conversion factor, the national facility payment for a total knee drops from ${usd(pTka[0])} to ${usd(pTka[1])} (CMS selected-procedures file).`],
  [pctFmt(p90837[1] / p90837[0] - 1, 1), "Behavioral health", `The last of four annual behavioral-health work increases and the practice-expense changes lift psychotherapy: 90837 in an office goes from $${p90837[0].toFixed(2)} to $${p90837[1].toFixed(2)} nationally. Clinical social workers (${pctFmt(pick("CLINICAL SOCIAL WORKER").cms, 0)}) and psychologists (${pctFmt(pick("CLINICAL PSYCHOLOGIST").cms, 0)}) lead CMS's table (PI pp. 1973–1974).`],
  [`1.0 → ${minWork27.toFixed(3)}`, "The work GPCI floor", `Since 2004 no locality's work GPCI could be below 1.0. The final rule ended that floor for 2027; Congress has since kept it through ${YEAR_LAW.through} (SSA §1848(e)(1)(E), as amended by H.R. 2290, Div. A §201). It isn't offset anywhere in the 2027 conversion factor. ${lowestTxt}`],
  ["Not in 2027", "The efficiency adjustment", "The −2.5% cut to work RVUs for non-time-based services applied in 2026 is not repeated. CMS plans it every three years; the next is CY2029 (PI pp. 114–115)."],
];

/* ---------- copy ---------- */
// methods.html is static text with ${name} placeholders for figures that come from the data.
function fillMethods(src) {
  const m = {
    effects_year: String(effects.dataYear),
    cf26: usd(codes.cf[2026].nonqp, 4), cf26qp: usd(codes.cf[2026].qp, 4),
    cf27: usd(codes.cf[2027].nonqp, 4), cf27qp: usd(codes.cf[2027].qp, 4),
    anes26: usd(codes.anesCf[2026].nonqp, 4), anes27: usd(codes.anesCf[2027].nonqp, 4),
    sg_span: SG.span, sg_after: SG.after, sg_pct: SG.pct, sg_pct_qp: SG.pctQp,
    sg_cf: usd(SG.cf.nonqp, 4), sg_cf_qp: usd(SG.cf.qp, 4), sg_anes: usd(SG.anesCf.nonqp, 4), sg_anes_qp: usd(SG.anesCf.qp, 4),
    sg_share: `${(SG.w * 100).toFixed(1)}%`, sg_days: String(Math.round(SG.w * 365)),
    sg_act: esc(sg.act), sg_law: esc(`${LAW}, `), sg_text: esc(sg.text), sg_url: esc(sg.url),
    sg_bump_sec: esc(sg.bumpSection), sg_floor_sec: esc(sg.floorSection),
    b12_bil: `$${(b12.b12Dollars2027 / 1e9).toFixed(1)}`,
    clinicians_mil: (effects.clinicians / 1e6).toFixed(2),
  };
  return src.replace(/\$\{(\w+)\}/g, (_, k) => {
    if (!(k in m)) throw new Error(`methods.html placeholder \${${k}} has no value in build.mjs fillMethods`);
    return m[k];
  });
}
const below = Object.values(locs.localities).filter((l) => l.g27[0] < 1).length;
const nLoc = Object.keys(locs.localities).length;
const pct0 = (v) => `${Math.round(v * 100)}%`;
const mil = (v) => `${(v / 1e6).toFixed(2)} million`;
const copy = {
  DESCRIPTION: `What Medicare's 2027 physician fee schedule pays for the same work. Congress has extended a ${SG.pct} payment increase and the work GPCI floor through all of 2027. See every specialty's change and price any clinician's own services and locality.`,
  HERO_DEK: `Under the 2027 final rule the conversion factor falls <strong>${CF_CUT}</strong> and the floor under the work GPCI ends. Priced on what each clinician billed in ${effects.dataYear}, <strong>${pct0(effects.cut / effects.clinicians)}</strong> of the ${mil(effects.clinicians)} clinicians in CMS's public file would be paid less for the same work at those rates. Congress has since replaced them for all of 2027. Look anyone up.`,
  STOPGAP: `<span class="lab">Update: the increase now lasts all of 2027</span>
    <p>A law signed December 29 extends the <strong>${SG.pct}</strong> payment increase (${SG.pctQp} for qualifying APM participants) and the 1.0 work GPCI floor through <strong>${YEAR_LAW.through}</strong>. They had been set to end ${SG.last}. The 2027 conversion factor is ${usd(SG.cf.nonqp, 4)}, against ${usd(codes.cf[2026].nonqp, 4)} in 2026, and across all clinicians payment changes <strong>${pctFmt(effects.stopgap.pct)}</strong>, not ${pctFmt(effects.overall.pct)}.</p>
    <p>This page is not rebuilt yet. Read its “${SG.short}” figures as the rates for all of 2027. Its “from ${SG.after}” and “full year” figures no longer apply. It also leaves out a 2027 rate of 175% for six behavioral health integration codes (99484, 99492, 99493, 99494, G2214, G0323).</p>
    <p class="src"><a href="${YEAR_LAW.url}" rel="noopener">${esc(YEAR_LAW.name)}</a>, ${esc(YEAR_LAW.cite)}.</p>`,
  LOOKUP_NOTE: `Names, NPIs and service counts are from CMS's public file of Medicare Part B services by clinician (${effects.dataYear}, the latest year published). Your searches and entries are not recorded or sent anywhere. Page views are counted anonymously with Vercel Web Analytics: no cookies, no personal identifiers, only the page path.`,
  HERO_CHIPS: ["FAMILY PRACTICE", "INTERNAL MEDICINE", "CARDIOLOGY", "ORTHOPEDIC SURGERY", "DERMATOLOGY", "NURSE PRACTITIONER", "CLINICAL SOCIAL WORKER", "OPHTHALMOLOGY", "EMERGENCY MEDICINE", "RADIOLOGY"]
    .map((k) => `<button type="button" class="chip" data-spec="${esc(k)}">${esc(SPEC_NAMES[k])}</button>`).join(""),
  SPEC_LEDE: "CMS's impact table shows how each specialty's relative values move. It leaves out the conversion factor, which falls for everyone, and the end of the work GPCI floor.",
  SPEC_FACTS: `Priced clinician by clinician on the services each billed in ${effects.dataYear}, Medicare would pay $${(-effects.overall.change / 1e9).toFixed(1)} billion (${pctFmt(effects.overall.pct)}) less a year at final-rule rates for the same work, or $${(-effects.stopgap.changeYear / 1e9).toFixed(1)} billion (${pctFmt(effects.stopgap.pctYear)}) over 2027 with the ${SG.short} stopgap; the median clinician sees ${pctFmt(effects.pctQuantiles.median)} at final-rule rates. That is deeper than CMS's table, mostly because the table leaves out the conversion factor and the geographic changes. The visit add-on likely explains part of the rest: this page prices modifier B1 only on visits billed with G2211 in ${effects.dataYear}, while CMS's table uses 2025 claims and includes B2 at twice the B1 rate. The end of the work floor alone accounts for about $${Math.round(effects.floorCost / 1e6)} million a year at final-rule rates, in the ${below} localities that lose it.`,
  N_CUT: String(nCut),
  N_RAISE: String(nRaise),
  SPEC_BODY: `Clinical social workers and psychologists gain the most, from practice-expense changes and the last step of the behavioral-health work increase. Orthopedic surgery and otolaryngology lose the most, from the new same-day modifier-25 reduction, the halving of the indirect practice cost index and, for joint replacement, ${/^(8|11|18)/.test(tkaPct.slice(1)) ? "an" : "a"} ${tkaPct.slice(1)} cut per case. Click a specialty to price a typical practice.`,
  SPEC_STOPGAP: `For ${SG.short} the stopgap lifts every specialty by ${(liftLo * 100).toFixed(1)} to ${pts(liftHi)}: the same ${SG.pct} increase for all, plus more in specialties that practice where keeping the work floor matters. That roughly cancels the conversion factor cut, so in those months each specialty lands close to CMS's own table (the triangles sit on the hollow marks). It doesn't even out the specialties: the top and bottom are ${pts(spread("stop"))} apart in ${SG.short}, against ${pts(spread("all"))} under the final rule, and ${nCutStop === nCut ? `the same ${nCut} specialties` : `${nCutStop} specialties, not ${nCut},`} are still paid less per service than in 2026.`,
  SPEC_NOTE: `Each figure is a change in payment per service, holding the specialty's 2025 mix of services fixed. More or fewer services will move actual revenue. CMS rounds its table to whole percents, so the combined figures can be off by about half a point. Anesthesia services use the anesthesia conversion factor (${pctFmt(codes.anesCf[2027].nonqp / codes.anesCf[2026].nonqp - 1)}).`,
  SPEC_CHART: scroller(specialtyChart(rows, { stopLabel: SG.short }), "Specialty chart") + specialtyTable(rows, { stopLabel: SG.short, after: SG.after }),
  STOP_SHORT: SG.short,
  STOP_AFTER: SG.after,
  SPEC_CAPTION: `Hollow mark: CMS's estimated impact of relative-value changes on 2027 allowed charges, by specialty (CY2027 PFS final rule specialty impact file, updated November 5, 2026). Filled mark: that change combined with the conversion factor (Tables D-B1, D-B2) and each specialty's average change in geographic indices, from CMS's ${effects.dataYear} clinician-level file priced at 2026 and 2027 GPCIs: the final-rule rates, which apply from ${SG.after}. Triangle: ${SG.span}, with the stopgap's ${SG.pct} and the work floor kept (${esc(SG.cite)}). Suppliers and facilities (labs, testing facilities, portable x-ray) are left off.`,
  SPEC_OPTIONS: [...rows].sort((a, b) => a.name.localeCompare(b.name)).filter((r) => r.preset.length).map((r) => `<option value="${esc(r.key)}"${r.key === DEMO_SPEC ? " selected" : ""}>${esc(r.name)}</option>`).join(""),
  STATEMENT_STATIC: `<p class="empty">The statement needs JavaScript. The specialty chart above and the methods below work without it.</p>`,
  STATEMENT_NOTE: `The 2027 column is the final-rule rate, which Congress has replaced for all of 2027: the rates in force are ${SG.pct} higher (${SG.pctQp} with the QP box ticked) and keep the 1.0 work GPCI floor. Use the “${SG.short}” percentage below for the whole year. ` + "Rates are Medicare allowed amounts (Medicare's payment plus the patient's coinsurance) before sequestration and MIPS adjustments, which apply the same way in both years. Place of service follows CMS's file: “Office” is non-facility, “Facility” is a hospital or ASC. A clinician's locality comes from the practice ZIP in CMS's file; clinicians who work in several localities are priced in one.",
  DIST_LEDE: "CMS also estimates how the change spreads across individual practitioners. In most specialties a real share lands well above or below the average, because no two practices bill the same mix.",
  DIST_NOTE: "These bins count relative-value changes only, before the conversion factor and geographic changes. Anesthesia services are excluded, as in CMS's file.",
  DIST_CHART: scroller(distChart(pick(DEMO_SPEC).dist, specs.bins), "Distribution chart"),
  MAP_LEDE: `Since 2004 no locality's work GPCI could fall below 1.0. Congress has kept that floor through ${YEAR_LAW.through}. Under the final rule, without it, ${below} of ${nLoc} Medicare payment localities would have a work GPCI below 1.0, and the same service would pay less there on top of the national cut. The map shows those final-rule rates; the line under it gives the “${SG.short}” rate, which now applies all year.`,
  MAP_OPTIONS: [["99214|O", "Established-patient office visit, level 4"], ["99213|O", "Established-patient office visit, level 3"], ["99232|F", "Hospital follow-up visit, level 2"], ["99284|F", "ED visit, level 4"], ["90837|O", "Psychotherapy, 60 minutes"], ["27447|F", "Total knee replacement"], ["93306|O", "Complete echocardiogram"], ["66984|F", "Cataract removal with lens implant"]]
    .map(([v, l], i) => `<option value="${v}"${i ? "" : " selected"}>${esc(l)} (${v.split("|")[0]})</option>`).join(""),
  MAP_ALT: "Map of US counties shaded by the 2026-to-2027 change in Medicare payment for the selected service in each payment locality.",
  MAP_CAPTION: `Each county takes its Medicare payment locality's rate (CMS 2026 locality-county file). 2026 work GPCIs include the 1.0 floor; 2027 work GPCIs are from Addendum E of the CY2027 final rule and apply from ${SG.after}. The map shows those final-rule rates; the table, the hover box and the line above add ${SG.short} 2027, with the stopgap's ${SG.pct} and the floor kept. Non-qualifying APM conversion factor.`,
  WHY_LEDE: `Most of the 2027 cut isn't new. It's the end of a one-year 2.50% increase Congress set for 2026. Underneath, CMS moved value between specialties, and the work GPCI floor lapses. Congress has put back ${SG.pct}, and the floor, for all of 2027.`,
  WATERFALL: scroller(waterfall(steps), "Conversion factor chart"),
  WATERFALL_CAPTION: `CY2027 PFS final rule, Table D-B2. The qualifying APM conversion factor follows the same steps with a +0.75% update: ${usd(codes.cf[2026].qp, 4)} to ${usd(codes.cf[2027].qp, 4)} (Table D-B1). For ${SG.span} the stopgap raises payments ${SG.pct} (${SG.pctQp} for QPs): ${usd(SG.cf.nonqp, 4)}, or ${usd(SG.cf.qp, 4)} for QPs (CMS's January 2027 file, RVU27A; ${esc(SG.cite)}).`,
  DRIVERS: drivers.map(([fig, h, p]) => `<li><span class="fig">${esc(fig)}</span><div><h4>${esc(h)}</h4><p>${esc(p)}</p></div></li>`).join(""),
  HISTORY_LEDE: `In ${h0.year} the conversion factor was $${h0.cf.toFixed(2)}. In ${hN.year} it averages $${hN.cf.toFixed(2)}, counting the ${SG.short} stopgap. Over the same years CMS's Medicare Economic Index, its own measure of the cost of running a practice, rose ${Math.round((hN.mei / h0.cf - 1) * 100)}%. A ${h0.year} conversion factor grown by the MEI would be $${hN.mei.toFixed(2)} in ${hN.year}.`,
  HISTORY_NOTE: "Before 1998 Medicare had separate conversion factors for surgery, primary care and other services; the line follows the primary-care factor for 1993–1997. Years with a mid-year change use the day-weighted average (2027: the stopgap's conversion factor for " + SG.short + ", then the final rule's). Values for 1992–1994 are from the House Ways and Means Green Book; later years from each year's final rule or CMS rate file. The 2027 MEI (2.6%) is CMS's estimate.",
  HISTORY_CHART: scroller(historyChart(series), "Conversion factor history chart") + historyTable(series),
  HISTORY_CAPTION: "Conversion factor (non-qualifying APM from 2026) and the 1992 factor grown each year by the MEI used in that year's rule. Relative values are rescaled over time, so the conversion factor alone is not the price of any one service.",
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
  stopgap: { short: SG.short, after: SG.after, cf: SG.cf, anesCf: SG.anesCf, w: SG.w },
  localities: Object.fromEntries(Object.entries(locs.localities).map(([k, l]) => [k, { name: l.name, state: l.state, g26: l.g26, g27: l.g27 }])),
  specs: rows.map((r) => ({ key: r.key, name: r.name, cms: r.cms, cf: r.cf, gpci: r.gpci, all: r.all, stop: r.stop, year: r.year, allowedMil: r.allowedMil, practitionersK: r.practitionersK, dist: r.dist, preset: r.preset })),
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
