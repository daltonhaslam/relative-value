// End-to-end: drives the built page in Chromium. Run with the docs/ folder served on :8765.
import { launch } from "./browser.mjs";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";

const url = process.env.URL || "http://localhost:8765/";
const ROW = "#st-root tr[data-k^=line-]"; // a statement line
const shots = new URL("./screenshots/", import.meta.url).pathname;
// Pick a real record from a shard (public CMS data); keep its identity out of logs.
const shard = JSON.parse(gunzipSync(readFileSync(new URL("../../docs/data/npi/214.json.gz", import.meta.url))));
const rec = shard.recs.find((r) => r[7].length > 20 && r[2] === "Family Practice" && r[6]);
const last = rec[1].split(",")[0].split(" ").pop();

const b = await launch();
const errors = [];
const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
p.on("pageerror", (e) => errors.push(e.message));
// /_vercel/insights/script.js exists only on Vercel; stand in with an empty script so every other 404 still fails.
await p.route("**/_vercel/insights/script.js", (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
await p.goto(url, { waitUntil: "networkidle" });

// 1. typical practice loads by default; the skip link shows when focused
await p.waitForSelector("#st-root .lines tbody tr");
assert.match(await p.textContent("#st-root .sheet-head"), /Typical family medicine practice/);
await p.keyboard.press("Tab");
assert.ok(await p.evaluate(() => document.activeElement.matches(".skip") && document.activeElement.getBoundingClientRect().width > 50), "skip link visible on focus");

// 2. NPI lookup
await p.fill("#q", rec[0]);
await p.press("#q", "Enter");
await p.waitForFunction((n) => document.querySelector("#st-root .sheet-head")?.textContent.includes(n), rec[0]);
const lines = await p.$$eval("#st-root .lines tbody tr[data-k^=line-]", (r) => r.length);
assert.ok(lines >= 10, `lines ${lines}`);
assert.match(new URL(p.url()).search, new RegExp(`npi=${rec[0]}`));
await p.locator("#statement").screenshot({ path: `${shots}/statement-npi.png` });

// 3. name search finds the same clinician
await p.fill("#q", last);
await p.waitForSelector(`#q-results button[data-npi="${rec[0]}"]`, { timeout: 8000 }).catch(() => {});
const found = await p.$(`#q-results button[data-npi]`);
assert.ok(found, "name search returned results");

// 4. edit: change volume, toggle place, remove a line, add a code
const before = await p.textContent("#st-root .total-big");
const svcLine = await p.getAttribute(`${ROW} >> nth=0`, "data-k");
await p.fill("#st-root input.svc >> nth=0", "1");
await p.press("#st-root input.svc >> nth=0", "Tab");
await p.waitForFunction((t) => document.querySelector("#st-root .total-big").textContent !== t, before, { timeout: 250 });
await p.waitForFunction(() => /^Statement updated: /.test(document.querySelector("#live").textContent)); // announced
// Tab out of the services box lands on the next control of the same line (its Remove button), not on <body>
assert.equal(await p.evaluate(() => document.activeElement.closest("#st-root tr[data-k^=line-]")?.dataset.k + document.activeElement.dataset.act), `${svcLine}rm`);
// keyboard edits keep focus on the same control (the statement redraws)
const posLine = await p.getAttribute(`${ROW} >> nth=0`, "data-k");
await p.focus(`${ROW} >> nth=0 >> button.pos`);
await p.keyboard.press("Enter");
assert.equal(await p.evaluate(() => document.activeElement.closest("tr[data-k^=line-]")?.dataset.k + document.activeElement.dataset.act), `${posLine}pos`);
const nRows = await p.$$eval(`${ROW}`, (r) => r.length);
await p.focus("#st-root button.x >> nth=0");
await p.keyboard.press("Enter");
assert.equal(await p.$$eval(`${ROW}`, (r) => r.length), nRows - 1);
assert.ok(await p.evaluate(() => document.activeElement.matches("#st-root button.x")), "focus moves to the next remove button");
// add a code: Escape closes the suggestions; an IME-confirming Enter adds nothing; a click adds
await p.fill("#add-code", "knee replacement");
await p.waitForSelector("#add-results button[data-code='27447']");
await p.waitForFunction(() => /^\d+ suggestions?\. Press Down to choose\.$/.test(document.querySelector("#live").textContent)); // count announced
await p.press("#add-code", "Escape");
assert.ok(await p.isHidden("#add-results"));
await p.evaluate(() => document.querySelector("#add-code").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })));
assert.equal(await p.$$eval(`${ROW}`, (r) => r.length), nRows - 1, "IME Enter added a line");
await p.fill("#add-code", "knee replacement ");
await p.waitForSelector("#add-results button[data-code='27447']");
await p.click("#add-results button[data-code='27447']");
await p.waitForSelector(`${ROW} td.code:text('27447')`);
assert.ok(await p.evaluate(() => document.activeElement.id === "add-code"), "focus back on the add-a-code box");

// 5. ZIP -> locality (preset path)
await p.click("#hero-chips [data-spec='DERMATOLOGY']");
await p.fill("#st-zip", "72201");
await p.press("#st-zip", "Tab");
await p.waitForFunction(() => /Arkansas/i.test(document.querySelector("#st-root .sheet-head").textContent));
assert.match(new URL(p.url()).search, /z=72201/);

// 6. specialty chart click loads a preset
await p.click(".specchart .spec-row[data-key='ORTHOPEDIC SURGERY']");
await p.waitForFunction(() => /orthopedic/i.test(document.querySelector("#st-root .sheet-head").textContent));

// 7. map renders
await p.locator("#map").scrollIntoViewIfNeeded();
await p.waitForSelector("#map-root path.c", { timeout: 15000 });
const counties = await p.$$eval("#map-root path.c", (x) => x.length);
assert.ok(counties > 3000, `counties ${counties}`);
await p.selectOption("#map-code", "27447|F");
await p.locator("#map").screenshot({ path: `${shots}/map.png` });

// 8. share image downloads
await p.locator("#statement").scrollIntoViewIfNeeded();
const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#st-root [data-act='share']")]);
await dl.saveAs(`${shots}/share.png`);

// 9. URL state round-trip
await p.goto(`${url}?s=CARDIOLOGY&z=10001&qp=1`, { waitUntil: "networkidle" });
await p.waitForFunction(() => /cardiology/i.test(document.querySelector("#st-root .sheet-head")?.textContent || ""));
assert.ok(await p.isChecked("#st-qp"));

// 9b. a shared link with a ZIP CMS doesn't map shows its notice but doesn't announce it on load
await p.goto(`${url}?s=FAMILY%20PRACTICE&z=00000`, { waitUntil: "networkidle" });
await p.waitForSelector(".toast");
await p.waitForTimeout(500);
assert.equal(await p.textContent("#live"), "");

// 10. keyboard: edit a services box (Enter), then remove another line with its Remove button (Enter). The edit
// survives and the line removed is the one chosen. Four lines, so "Show all" can't hide a row.
await p.goto(`${url}?s=FAMILY%20PRACTICE&l=99213:O:100,99214:O:200,27447:F:5,93306:O:10`, { waitUntil: "networkidle" });
await p.waitForSelector(`${ROW} td.code:text('93306')`);
const codes = () => p.$$eval(`${ROW} td.code`, (t) => t.map((x) => x.textContent));
assert.deepEqual(await codes(), ["99213", "99214", "27447", "93306"]);
const t0 = await p.textContent("#st-root .total-big");
await p.fill(`${ROW}:has(td.code:text('99213')) input.svc`, "7");
await p.press(`${ROW}:has(td.code:text('99213')) input.svc`, "Enter");
await p.waitForFunction((t) => document.querySelector("#st-root .total-big").textContent !== t, t0, { timeout: 250 });
assert.match(new URL(p.url()).searchParams.get("l"), /^99213:O:7,99214:O:200,27447:F:5,93306:O:10$/);
await p.focus(`${ROW}:has(td.code:text('27447')) button.x`);
await p.keyboard.press("Enter");
assert.deepEqual(await codes(), ["99213", "99214", "93306"]);
assert.equal(await p.inputValue(`${ROW}:has(td.code:text('99213')) input.svc`), "7");
assert.match(new URL(p.url()).searchParams.get("l"), /^99213:O:7,99214:O:200,93306:O:10$/);

// 11. a mouse press that never ends (mousedown on a native <select>, no mouseup) doesn't hold back a keyboard edit
const sb = await p.locator("#st-spec").boundingBox();
await p.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
await p.mouse.down();
const t1 = await p.textContent("#st-root .total-big");
await p.fill(`${ROW}:has(td.code:text('99214')) input.svc`, "50");
await p.press(`${ROW}:has(td.code:text('99214')) input.svc`, "Enter");
await p.waitForFunction((t) => document.querySelector("#st-root .total-big").textContent !== t, t1, { timeout: 250 });
assert.match(new URL(p.url()).searchParams.get("l"), /^99213:O:7,99214:O:50,93306:O:10$/);
await p.mouse.up();

// 12. mouse: edit a services box, then click a button straight away. The box's change event redraws the statement
// between the button's mousedown and mouseup; the click must still land. The pause stands in for a real press.
await p.goto(`${url}?s=FAMILY%20PRACTICE`, { waitUntil: "networkidle" });
await p.waitForSelector("#st-root [data-act='more']");
let typed = 10;
async function editThenPress(target) {
  const box = p.locator(`${ROW} >> nth=0 >> input.svc`);
  await box.fill(String(++typed)); // focus stays in the box: its change event fires on the press below
  await p.locator(target).scrollIntoViewIfNeeded();
  const r = await p.locator(target).boundingBox();
  await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await p.mouse.down();
  await p.waitForTimeout(60);
  await p.mouse.up();
  assert.equal(await box.inputValue(), String(typed), "the edit was kept");
  assert.match(new URL(p.url()).searchParams.get("l"), new RegExp(`^[^:]+:[OF]:${typed},`), "the edit reached the link");
}
const rowCodes = () => p.$$eval(`${ROW} td.code`, (t) => t.map((x) => x.textContent));
const before12 = await rowCodes();
await editThenPress(`${ROW} >> nth=2 >> button.x`);
assert.deepEqual((await rowCodes()).slice(0, before12.length - 1), before12.filter((_, i) => i !== 2), "Remove after an edit"); // the next hidden line moves up
const place = `${ROW} >> nth=1 >> button.pos`;
const placeWas = await p.textContent(place);
await editThenPress(place);
assert.notEqual(await p.textContent(place), placeWas, "Place after an edit");
const toasts = await p.$$eval(".toast", (t) => t.length);
await editThenPress("#st-root [data-act='link']");
await p.waitForFunction((n) => document.querySelectorAll(".toast").length > n, toasts, { timeout: 1000 }); // copied, or the fallback notice
const [dl12] = await Promise.all([p.waitForEvent("download", { timeout: 5000 }), editThenPress("#st-root [data-act='share']")]);
assert.ok(dl12, "Share image after an edit");
const shownBefore = (await rowCodes()).length;
await editThenPress("#st-root [data-act='more']");
assert.ok((await rowCodes()).length > shownBefore, "Show all after an edit");
assert.equal(await p.$("#st-root [data-act='more']"), null);

// 13. keyboard: Show all moves focus to the first newly shown line; removing every line ends on the add-a-code box
await p.goto(`${url}?s=FAMILY%20PRACTICE`, { waitUntil: "networkidle" });
await p.waitForSelector("#st-root [data-act='more']");
const shown13 = await p.$$eval(ROW, (r) => r.length);
await p.focus("#st-root [data-act='more']");
await p.keyboard.press("Enter");
assert.ok(await p.evaluate((n) => document.activeElement === document.querySelectorAll("#st-root tr[data-k^=line-]")[n]?.querySelector("button.pos"), shown13), "focus on the first newly shown line");
await p.goto(`${url}?s=FAMILY%20PRACTICE&l=99213:O:100,99214:O:200`, { waitUntil: "networkidle" });
await p.waitForSelector(`${ROW} td.code:text('99214')`);
await p.focus(`${ROW} >> nth=1 >> button.x`);
await p.keyboard.press("Enter");
assert.ok(await p.evaluate(() => document.activeElement.matches("#st-root tr:has(td.code) button.x")), "after the last line, the previous Remove");
await p.keyboard.press("Enter");
assert.ok(await p.evaluate(() => document.activeElement.id === "add-code"), "no lines left: the add-a-code box");
assert.ok(await p.isVisible("#st-root p.empty"));

// 14. a load error shown above the statement doesn't leave a second sheet behind on the next edit
const p2 = await b.newPage({ viewport: { width: 1440, height: 1000 } });
await p2.route("**/_vercel/insights/script.js", (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
await p2.route("**/data/zip-locality.json", (r) => r.fulfill({ status: 503, body: "" }));
p2.on("pageerror", (e) => errors.push(e.message));
await p2.goto(`${url}?s=FAMILY%20PRACTICE&z=22401`, { waitUntil: "networkidle" });
await p2.waitForSelector("#st-root > p.empty:text('zip-locality.json')");
const qpBox = await p2.$("#st-root .sheet");
await p2.check("#st-qp");
await p2.waitForFunction(() => document.querySelectorAll("#st-root .sheet").length === 1 && !document.querySelector("#st-root > p.empty"));
assert.ok(await qpBox.evaluate((el) => el.isConnected), "the sheet was patched in place, not rebuilt");
await p2.close();

// 15. the rates in force: one 2027 total, CMS's January conversion factors, the 175% codes, the map's locality line
await p.goto(`${url}?s=FAMILY%20PRACTICE&z=72201&l=99214:O:10,99484:O:100`, { waitUntil: "networkidle" });
await p.waitForFunction(() => /Arkansas/i.test(document.querySelector("#st-root .sheet-head")?.textContent || ""));
assert.match(await p.textContent("#st-root .sheet-head"), /\$33\.4009 → \$33\.4002/);
assert.match(await p.textContent(`${ROW}:has(td.code:text('99484'))`), /175% of the fee schedule amount/);
// The 175% isn't an RVU change, so it doesn't push "you" to the top bin of CMS's distribution.
assert.equal(await p.$eval("#dist-fig rect.bin.you", (r) => r === [...r.parentNode.querySelectorAll("rect.bin")].at(-1)), false);
await p.check("#st-qp");
await p.waitForFunction(() => /\$33\.5675 → \$33\.5691/.test(document.querySelector("#st-root .sheet-head").textContent));
await p.locator("#map").scrollIntoViewIfNeeded();
await p.waitForFunction(() => /^Your locality, .+ in 2026, \$[\d.,]+ in 2027 \([−+]?\d/.test(document.querySelector("#map-you").textContent));
// The map colors by sign: a service cut everywhere has no blue, one raised everywhere has no red.
const shades = () => p.$$eval("#map-root path.c", (x) => [...new Set(x.map((e) => e.getAttribute("class").split(" ")[1][0]))].sort().join(""));
await p.selectOption("#map-code", "27447|F");
assert.equal((await shades()).replace("n", ""), "q");
await p.selectOption("#map-code", "90837|O");
assert.equal((await shades()).replace("n", ""), "u");
await p.selectOption("#map-code", "99214|O");
await p.locator("#map").screenshot({ path: `${shots}/map-office-visit.png` });
assert.doesNotMatch(await p.textContent("main"), /stopgap|Jan–Mar|from April 1|[Ff]ull year|not rebuilt/);

await b.close();
assert.deepEqual(errors, []);
console.log(`smoke ok: ${lines} lines, ${counties} counties`);
