// Medicare PFS pricing, CY2026 vs CY2027. Pure functions: used by the page, the build and the tests.
//
// The 2027 rates are whatever table and localities the caller passes: the final rule's (codes.json as it is), or the
// rates in force (enact(), from pipeline/core/law2027.json), which is what the page shows.
//
// payment = (work RVU x work GPCI + PE RVU x PE GPCI + MP RVU x MP GPCI) x conversion factor
// Office (non-facility) lines use non-facility PE; a code with non-facility PE "NA" is paid at facility PE,
// and a code with facility PE "NA" is paid at non-facility PE.

const IDX = { 2026: [0, 1, 2, 3], 2027: [4, 5, 6, 7] };
const ANES = /^0[01]\d{3}$/;

const isAnesthesia = (hcpcs) => ANES.test(hcpcs);

export function codeKey(hcpcs, mod) {
  return mod ? `${hcpcs}-${mod}` : hcpcs;
}

/** RVUs for one year: { w, pe, mp } or null when the code isn't payable that year. */
function rvus(table, key, year, pos) {
  const r = table.codes[key];
  if (!r) return null;
  const [iw, inf, ifac, imp] = IDX[year];
  if (r[iw] == null && r[ifac] == null) return null;
  const pe = pos === "F" ? (r[ifac] ?? r[inf]) : (r[inf] ?? r[ifac]);
  return { w: r[iw] ?? 0, pe: pe ?? 0, mp: r[imp] ?? 0 };
}

const NATIONAL = [1, 1, 1];

/** Payment for one service. gpci = [work, PE, MP]. cfKind = "nonqp" | "qp". */
export function price(table, key, { rvuYear, gpci = NATIONAL, cfYear = rvuYear, pos = "O", cfKind = "nonqp" }) {
  const v = rvus(table, key, rvuYear, pos);
  if (!v) return null;
  return (v.w * gpci[0] + v.pe * gpci[1] + v.mp * gpci[2]) * table.cf[cfYear][cfKind] * lawPct(table, key, rvuYear);
}

/** The share of the fee schedule amount a law sets for a code in 2027 (175% for behavioral health integration), else 1. */
const lawPct = (table, key, rvuYear) => (rvuYear === 2027 && table.lawPct?.[key]) || 1;

/** 2027 GPCIs with the 1.0 work floor Congress kept (SSA §1848(e)(1)(E)). */
const floored = (g) => [Math.max(1, g[0]), g[1], g[2]];

/**
 * The 2027 rates in force: the final rule's table and localities (docs/data) as changed by pipeline/core/law2027.json.
 * The increase comes in as CMS's own January conversion factors; each 2027 work GPCI is held at the floor.
 */
export const enact = ({ table, localities = {} }, law) => ({
  table: {
    ...table,
    cf: { ...table.cf, 2027: law.cf },
    anesCf: { ...table.anesCf, 2027: law.anesCf },
    lawPct: Object.fromEntries(law.behavioral.codes.map((k) => [k, law.behavioral.pct[2027]])),
  },
  localities: Object.fromEntries(Object.entries(localities).map(([k, l]) => [k, { ...l, g27: floored(l.g27) }])),
});

/** Anesthesia conversion factor for a locality: national anesthesia CF x CMS's locality blend for the GPCI year. */
function anesCf(table, weights, gpci, gpciYear, year, cfKind = "nonqp") {
  const [a, b, c] = weights[gpciYear];
  return table.anesCf[year][cfKind] * (a * gpci[0] + b * gpci[1] + c * gpci[2]);
}

/**
 * Price one statement line under a scenario { rvuYear, gpciYear, cfYear }.
 * Returns { amount, how } where how explains non-standard pricing, or null if not on the fee schedule.
 *
 * line: { hcpcs, mod, pos, services, avgAllowed }
 * ctx:  { table, loc: {g26, g27}, anesWeights, cfKind, m25, aco, share }  (m25: CMS factors for one specialty)
 */
function priceLine(line, s, ctx) {
  const { table, loc, cfKind } = ctx;
  const gpci = s.gpciYear === 2026 ? loc.g26 : loc.g27;
  const key = codeKey(line.hcpcs, line.mod);
  const share = ctx.share ?? 1; // statutory share of the fee schedule (NP/PA 85%, LCSW and counselors 75%)

  if (isAnesthesia(line.hcpcs)) {
    // Base and time units aren't in CMS's public file: move the line's average allowed amount
    // by the change in this locality's anesthesia conversion factor.
    if (line.avgAllowed == null) return null;
    const base = anesCf(table, ctx.anesWeights, loc.g26, 2026, 2026, cfKind);
    const now = anesCf(table, ctx.anesWeights, gpci, s.gpciYear, s.cfYear, cfKind);
    return { amount: line.services * line.avgAllowed * (now / base), how: "anesthesia" };
  }

  if (line.hcpcs === "G2211" && s.rvuYear === 2027) {
    // G2211 ends in 2027. The same visits carry modifier B1 instead: 16% of the visit's total RVUs
    // (B2, 32%, for Shared Savings Program ACO and LEAD participants; final rule, CMS's B1/B2 file updated
    // 12/08/2026). The visit is the statement's own office/home visit mix, priced in the G2211 line's setting.
    const uplift = ctx.aco ? table.b1.b2 : table.b1.b1;
    let visit = 0;
    for (const [k, w] of ctx.emMix27 ?? [["99214", 1]]) visit += w * (price(table, k, { rvuYear: 2027, gpci, cfYear: s.cfYear, pos: line.pos, cfKind }) ?? 0);
    return { amount: line.services * uplift * visit * share, how: ctx.aco ? "b2" : "b1" };
  }

  let unit = price(table, key, { rvuYear: s.rvuYear, gpci, cfYear: s.cfYear, pos: line.pos, cfKind });
  if (unit == null && s.rvuYear === 2027 && table.crosswalk[key]) {
    // Code deleted for 2027: CMS's analytic crosswalk spreads its volume over the new codes.
    let sum = 0;
    let any = false;
    for (const [dst, ratio] of table.crosswalk[key]) {
      const p = price(table, dst, { rvuYear: 2027, gpci, cfYear: s.cfYear, pos: line.pos, cfKind });
      if (p != null) { sum += p * ratio; any = true; }
    }
    if (any) return { amount: line.services * sum * share, how: "crosswalk" };
  }
  if (unit == null) return null;
  const pct = lawPct(table, key, s.rvuYear);
  const out = { amount: line.services * unit * share, how: pct === 1 ? null : "bhi", adj: null };
  out.lawExtra = out.amount * (1 - 1 / pct);
  if (s.rvuYear === 2027) {
    // Modifier 25 (claims-time 20% same-day reduction): CMS's own average rate-setting factor for this
    // specialty, code and setting (2025 utilization file). Reported as its own adjustment row.
    const f25 = ctx.m25?.[`${key}|${line.pos === "F" ? "F" : "O"}`];
    if (f25 != null) out.adj = { mod25: out.amount * (f25 - 1) };
  }
  return out;
}

/** The statement's 2027 office and home visit mix, [[code, share of visits], …], for pricing B1 on G2211 lines. */
function emMix27(table, lines) {
  const n = new Map();
  let total = 0;
  for (const l of lines) {
    if (!table.b1.codes.includes(l.hcpcs) || table.codes[l.hcpcs]?.[4] == null || !(l.services > 0)) continue;
    n.set(l.hcpcs, (n.get(l.hcpcs) ?? 0) + l.services);
    total += l.services;
  }
  return total ? [...n].map(([k, v]) => [k, v / total]) : null;
}

/** Statement lines from a specialty preset: [[code, pos, services], …] with code "HCPCS" or "HCPCS-MOD". */
export function presetLines(preset) {
  return preset.map(([code, pos, n]) => {
    const [hcpcs, mod = ""] = code.split("-");
    return { hcpcs, mod, pos, services: n };
  });
}

/** Medicare pays some clinicians a statutory share of the fee schedule amount. Mirrors pipeline/npi/modguess.py PAYMENT_PCT. */
export function feeShare(providerType) {
  if (/^(Nurse Practitioner|Physician Assistant|Certified Clinical Nurse Specialist|Registered Dietitian or Nutrition Professional)$/.test(providerType || "")) return 0.85;
  if (/^(Licensed Clinical Social Worker|Licensed Professional Counselor|Marriage and Family Therapist)$/.test(providerType || "")) return 0.75;
  return 1;
}

/** The same statutory share by CMS impact-table group, for typical-practice statements (no clinician type). Mirrors modguess.PAYMENT_PCT. */
export function groupShare(impactGroup) {
  if (impactGroup === "NURSE PRACTITIONER" || impactGroup === "PHYSICIAN ASSISTANT") return 0.85;
  if (impactGroup === "CLINICAL SOCIAL WORKER") return 0.75;
  return 1;
}

const S = {
  base: { rvuYear: 2026, gpciYear: 2026, cfYear: 2026 },
  cf: { rvuYear: 2026, gpciYear: 2026, cfYear: 2027 },
  rvu: { rvuYear: 2027, gpciYear: 2026, cfYear: 2027 },
  full: { rvuYear: 2027, gpciYear: 2027, cfYear: 2027 },
};

/**
 * Price a whole statement. Steps are applied in order (conversion factor, then RVUs, then GPCIs)
 * so the three effects multiply to the total change.
 */
export function statement(lines, ctx) {
  const rows = [];
  const keys = Object.keys(S);
  const totals = Object.fromEntries(keys.map((k) => [k, 0]));
  const lawExtra = { rvu: 0, full: 0 }; // what the law's percentage adds (lawPct), already in the totals
  const adj = { mod25: { y26: 0, y27: 0 } };
  if (lines.some((l) => l.hcpcs === "G2211")) ctx = { ...ctx, emMix27: emMix27(ctx.table, lines) };
  const off = [];
  for (const line of lines) {
    const p = {};
    let ok = true;
    for (const k of keys) {
      const r = priceLine(line, S[k], ctx);
      if (!r) { ok = false; break; }
      p[k] = r;
    }
    if (!ok) { off.push(line); continue; }
    for (const k of keys) {
      totals[k] += p[k].amount;
      if (p[k].adj) totals[k] += p[k].adj.mod25;
    }
    for (const k of ["rvu", "full"]) lawExtra[k] += p[k].lawExtra ?? 0;
    if (p.full.adj) adj.mod25.y27 += p.full.adj.mod25;
    rows.push({ line, y26: p.base.amount, y27: p.full.amount, how: p.full.how || p.base.how });
  }
  const pct = (a, b) => (b ? a / b - 1 : 0);
  return {
    rows, off, totals, adj, lawExtra,
    change: totals.full - totals.base,
    pct: pct(totals.full, totals.base),
    effects: {
      cf: totals.cf - totals.base,
      rvu: totals.rvu - totals.cf,
      gpci: totals.full - totals.rvu,
    },
  };
}
