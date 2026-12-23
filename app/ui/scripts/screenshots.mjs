// Loads the built app (dist/, mock backend) in Chromium at 1440x900, walks through every view
// and saves screenshots to screenshots/. Also checks that the app makes no network requests
// outside its own origin and measures canvas frame times while panning a 5,000-module map.
// Run after `npm run build`:  node scripts/screenshots.mjs
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const ui = resolve(here, "..");
const out = resolve(ui, "screenshots");
mkdirSync(out, { recursive: true });

const server = await preview({ root: ui, preview: { port: 4317, strictPort: true }, logLevel: "error" });
const base = "http://localhost:4317/";
const browser = await chromium.launch();
const problems = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Screenshots show a returning reader (the guide is done) unless `fresh`.
const SEEN = JSON.stringify({ guideSeen: true });

async function newPage(scheme, query = "", fresh = false) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
  if (!fresh) await ctx.addInitScript((v) => localStorage.setItem("isoline.prefs.v1", v), SEEN);
  const page = await ctx.newPage();
  page.on("request", (r) => {
    if (!r.url().startsWith(base) && !r.url().startsWith("data:") && !r.url().startsWith("blob:")) problems.push(`network request: ${r.url()}`);
  });
  page.on("pageerror", (e) => problems.push(`page error (${scheme}): ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console error (${scheme}): ${m.text()}`));
  await page.goto(base + query);
  return page;
}

const FN = "runAgentHarnessLifecycleAttempt";
const openRepo = async (page) => {
  await page.locator(".start-recent button").first().click();
  await page.locator("[data-box]").first().waitFor();
};

async function openLifecycle(page) {
  await openRepo(page);
  await page.keyboard.press("/");
  await page.keyboard.type("lifecycle.ts");
  await page.locator("#search-results li", { hasText: "lifecycle.ts" }).first().click();
  await page.locator(`.iso-card[data-card="${FN}"]`).waitFor();
  await page.locator(".nb-sec").first().waitFor();
  await wait(600);
}

/** Open a function in the list: its card, and what it calls and who calls it in the drawing. */
async function focusCard(page) {
  await page.locator(`.iso-card[data-card="${FN}"] .card-h`).click();
  await page.locator(".iso-card-sel").waitFor();
  await page.locator(".nb-inside").scrollIntoViewIfNeeded();
  await wait(600);
}

const back = (page) => page.locator("[data-guide=back] button").first().click();

for (const scheme of ["light", "dark"]) {
  const page = await newPage(scheme);
  await page.locator(".start-recent").waitFor();
  await page.screenshot({ path: `${out}/start-${scheme}.png` });
  await openRepo(page);
  await wait(3200); // simulated indexing finishes
  await page.screenshot({ path: `${out}/map-${scheme}.png` });

  // The three ways in, each one click away.
  await page.locator("[data-guide=flows]").click();
  await page.locator(".flow-cards button").first().waitFor();
  await page.screenshot({ path: `${out}/flows-${scheme}.png` });
  await page.locator("[data-guide=changes]").click();
  await page.locator(".cmp-ask").waitFor();
  await wait(1200);
  await page.screenshot({ path: `${out}/changes-${scheme}.png` });
  await page.locator(".repo-menu button").click();
  await page.getByRole("menuitem", { name: /About this repo/ }).click();
  await page.locator(".mmap-canvas").waitFor();
  await wait(600);
  await page.screenshot({ path: `${out}/about-${scheme}.png` });
  await page.close();

  const p2 = await newPage(scheme);
  await openLifecycle(p2);
  await p2.screenshot({ path: `${out}/file-${scheme}.png` });
  await focusCard(p2);
  if (!(await p2.locator(".inside-box.sel").count())) problems.push("the open function is not marked in the drawing");
  if (!(await p2.locator(".inside-edge.dep").count())) problems.push("the open function's calls are not marked in the drawing");
  await p2.screenshot({ path: `${out}/file-function-${scheme}.png` });
  // The whole file, at the open function.
  await p2.locator(".f-bar").getByRole("button", { name: "Code" }).click();
  await p2.locator(".whole-file .monaco-editor .mx-step-line").first().waitFor();
  await wait(700);
  await p2.screenshot({ path: `${out}/file-code-${scheme}.png` });
  await p2.close();
}

// Peek, ⌘-hold, and Back, which gives a place back as it was left.
{
  const page = await newPage("light");
  await openLifecycle(page);
  await focusCard(page);
  const card = page.locator(`.iso-card[data-card="${FN}"]`);
  const sigType = card.locator(".iso-sig button.ty", { hasText: /^AgentHarness$/ }).first();
  await sigType.hover();
  await page.locator(".iso-peek").waitFor();
  await page.locator(".iso-peek .peek-code .row").first().waitFor();
  await wait(300);
  await page.screenshot({ path: `${out}/peek-light.png` });
  await page.mouse.move(400, 600);
  await page.keyboard.down("Meta");
  await wait(200);
  await page.screenshot({ path: `${out}/cmd-hold-light.png` });
  await page.keyboard.up("Meta");
  await sigType.click();
  await page.locator(".crumbs h1", { hasText: "types.ts" }).waitFor();
  await wait(500);
  await page.screenshot({ path: `${out}/goto-definition-light.png` });
  await page.keyboard.press("Meta+BracketLeft");
  await page.locator(".crumbs h1", { hasText: "lifecycle.ts" }).waitFor();
  await wait(800);
  if ((await page.locator(".iso-card-sel").getAttribute("data-card")) !== FN) problems.push("Back did not restore the open function");
  await page.close();

  // The map: details of a box without going in, then in, then back to the same box.
  const map = await newPage("light");
  await openRepo(map);
  const box = map.locator("[data-box]").first();
  const id = await box.getAttribute("data-box");
  await box.hover();
  await map.locator(".sinfo").click();
  await map.locator(".side-sec .iso-btn.primary").click();
  await wait(900);
  await back(map);
  await wait(500);
  if ((await map.locator(".sbox.sel").getAttribute("data-box", { timeout: 2000 }).catch(() => null)) !== id) problems.push("Back did not restore the box that was selected on the map");
  await map.close();

  // The guide: shown once, ended by the reader, and not again.
  const fresh = await newPage("light", "", true);
  await openRepo(fresh);
  await fresh.locator(".guide").waitFor();
  await wait(400);
  await fresh.screenshot({ path: `${out}/guide-light.png` });
  await fresh.getByRole("button", { name: "End the guide" }).click();
  await fresh.reload();
  await openRepo(fresh);
  await wait(600);
  if (await fresh.locator(".guide").count()) problems.push("the guide came back after it was ended");
  await fresh.close();
}

// Outline tier (Go) and text tier (Markdown).
{
  const page = await newPage("light", "?open=tools/relay/main.go");
  await page.locator(".outline button").first().waitFor();
  await page.locator(".monaco-editor").first().waitFor();
  await page.locator(".outline button", { hasText: "post" }).click();
  await wait(700);
  await page.screenshot({ path: `${out}/outline-tier-light.png` });
  await page.goto(base + "?open=README.md");
  await page.locator(".monaco-editor").first().waitFor();
  await wait(700);
  await page.screenshot({ path: `${out}/text-tier-light.png` });
  await page.close();
}

// Scale: 12,000 files in the tree, 5,000 modules on the canvas map.
{
  const page = await newPage("light", "?files=12000&modules=5000&index=0");
  await openRepo(page);
  await page.keyboard.press("Meta+b");
  await page.locator(".tree .row").first().waitFor();
  await page.locator(".repo-menu button").click();
  await page.getByRole("menuitem", { name: /About this repo/ }).click();
  await page.locator(".mmap-canvas").waitFor();
  await wait(800);
  const rows = await page.locator(".tree .row").count();
  if (rows > 200) problems.push(`sidebar renders ${rows} rows; it should be virtualized`);
  const canvas = page.locator(".mmap-canvas");
  const box = await canvas.boundingBox();
  // Fitted: the zoomed-out level of detail (one block per depth column, counts, bundles).
  await page.screenshot({ path: `${out}/scale-5000-modules-light.png` });
  // Zoom in on the middle until names show, then pan for a while and read the frame times.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 9; i++) {
    await page.mouse.wheel(0, -240);
    await wait(30);
  }
  await wait(200);
  await page.screenshot({ path: `${out}/scale-5000-modules-zoomed-light.png` });
  await page.mouse.down();
  const t0 = Date.now();
  for (let i = 0; i < 60; i++) await page.mouse.move(box.x + box.width / 2 - i * 4, box.y + box.height / 2 - i * 2);
  await page.mouse.up();
  const dt = Date.now() - t0;
  const stats = await page.evaluate(() => window.__isolineMapStats?.() ?? null);
  console.log(`scale: pan of 60 moves took ${dt} ms; canvas frame stats ${JSON.stringify(stats)}`);
  // Pan frames move the cached base bitmap; a frame that draws the base again (after a zoom, or
  // a pan past its margin) also rasterizes every visible edge, so it gets a looser bound.
  if (stats && stats.worstBlitMs > 16) problems.push(`slowest module-map pan frame took ${stats.worstBlitMs} ms`);
  if (stats && stats.worstMs > 120) problems.push(`slowest module-map frame took ${stats.worstMs} ms`);
  await page.close();
}

await browser.close();
await new Promise((r) => server.httpServer.close(r));
if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else console.log(`screenshots saved to ${out}; no network requests outside the app`);
