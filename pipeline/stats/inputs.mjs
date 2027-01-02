// A fingerprint of everything specialty_effects.json is computed from, so the build can refuse stale figures.
// Law citations and notes are left out: only the numbers change a price.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const FILES = ["docs/data/codes.json", "docs/data/localities.json", "docs/data/m25.json", "docs/data/npi/meta.json", "web/src/js/pricing.js", "web/src/js/names.js", "pipeline/stats/specialty_effects.mjs"];

export function inputsHash(law) {
  const h = createHash("sha256");
  for (const f of FILES) h.update(readFileSync(new URL(`../../${f}`, import.meta.url)));
  h.update(JSON.stringify([law.cf, law.anesCf, law.behavioral.codes, law.behavioral.pct]));
  return h.digest("hex").slice(0, 16);
}
