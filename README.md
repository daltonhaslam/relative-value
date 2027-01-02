# Relative Value

**What the CY2027 Medicare physician fee schedule pays for the same work.**
Every specialty's raise or cut, why, and a statement that prices any clinician's own services and locality at 2026 and 2027 rates.

## What the site shows

- **2027 payment change by specialty.** CMS's specialty impact table counts relative-value changes only. The chart prices every clinician's own services at the 2026 and 2027 rates in force, by specialty, beside CMS's figure.
- **Your 2027 statement.** Look up a clinician by name or NPI in CMS's public file, or start from a specialty's typical code mix. The same services are priced at 2026 and 2027 rates, split into conversion-factor, relative-value and geographic effects. Every line can be edited: volumes, place of service, codes, ZIP code, QP status, ACO.
- **What Congress prevented, and what could return in 2028.** The page shows the rates in force for all of 2027: the final rule as changed by H.R. 2290 (signed December 29, 2026), which runs a 2.365% increase and the 1.0 work GPCI floor through the year and pays six behavioral health integration codes at 175%. Those figures and citations live only in `pipeline/core/law2027.json`; after changing it, re-run `node pipeline/stats/specialty_effects.mjs`, then the build.
- **The spread** of practitioner-level changes within a specialty, from CMS's practitioner file.
- **A county map** of what one service pays, and how much it changes, in every Medicare payment locality.
- **Why:** the conversion factor build, and the policies that moved relative values (modifier 25, G2211 to B1/B2, the indirect practice cost index, joint replacement, behavioral health, the work floor).
- **The conversion factor since 1992,** against the Medicare Economic Index.

## Build

```
python3 -E pipeline/core/build_core.py          # codes, localities, specialties, CMS factors -> docs/data/
node pipeline/stats/specialty_effects.mjs        # prices every clinician (re-run after editing pipeline/core/law2027.json)
cd web && npm ci && npm test && npm run build    # -> docs/index.html, vercel.json
python3 -m http.server 8765 -d ../docs &         # then: npm run e2e
```

The clinician lookup and map data (`docs/data/npi`, `docs/data/names`, `docs/data/map`, `docs/data/zip-locality.json`, `docs/data/rbcs.json`) are built by `pipeline/npi` and `pipeline/geo`; see their READMEs. Raw CMS downloads live in `data/raw/` (not committed); `pipeline/sources.json` pins their URLs and SHA-256 hashes.

The page is one static HTML file with inlined CSS and JS, self-hosted fonts (SIL Open Font License) and lazily loaded data files from the same origin. Searches and entries are not recorded or sent anywhere. Page views are counted anonymously with Vercel Web Analytics (no cookies, no personal identifiers, only the page path). No third-party requests.

## Checks

- `web/test/pricing.test.mjs`: the pricing code reproduces CMS's "Impact on CY 2027 Payment for Selected Procedures" to the cent at the final rule's rates, for every code and setting in it, and the rates in force follow the law's text.
- `pipeline/core/recompute.py`: a recompute of CMS's specialty table from CMS's own utilization file.
- `pipeline/npi/test_npi.py`, `pipeline/geo/test_geo.py`: shard round-trips, name index coverage, modifier-guess sanity, complete county-to-locality mapping.
- `web/e2e/smoke.mjs`: drives the built page in a browser (lookup, search, editing, ZIP, map, share image, URL state).

## Data and licenses

Public CMS and Federal Register data; BLS CPI-U; Census cartographic boundaries via us-atlas. CPT codes and descriptions are copyright the American Medical Association: the site shows CPT code numbers only, with its own plain-English labels, and never AMA descriptor text.

An independent, personal project. It does not represent the views of the author's employer, CMS or any medical society.

Built by Dalton Haslam, MD, MBA. Built with Claude Code. Code: MIT.
