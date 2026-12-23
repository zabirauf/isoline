// Screenshots of the UI driven by the real engine through `iso-cli serve` (no mock data).
//
//   iso-cli serve --port 7777 &
//   node scripts/screenshots-real.mjs --repo <abs path> --file <repo-relative path> \
//        [--fn <function name>] [--name prefix] [--port 7777] [--scheme light|dark|both]
//
// Fails on page errors, console errors and any request outside 127.0.0.1:<port>.
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const repo = opt("repo");
const file = opt("file");
const fn = opt("fn");
const name = opt("name", "real");
const port = opt("port", "7777");
const schemes = opt("scheme", "both") === "both" ? ["light", "dark"] : [opt("scheme")];
if (!repo || !file) {
  console.error("usage: --repo <path> --file <rel path> [--fn name]");
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, "..", "screenshots");
mkdirSync(out, { recursive: true });
const base = `http://127.0.0.1:${port}/`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
const browser = await chromium.launch();

for (const scheme of schemes) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
  // A returning reader: first-run hint dismissed.
  await ctx.addInitScript(() => localStorage.setItem("isoline.prefs.v1", JSON.stringify({ detail: "read", hintSeen: true, aiNoticeHidden: false })));
  const page = await ctx.newPage();
  page.on("request", (r) => {
    const u = r.url();
    if (!u.startsWith(base) && !u.startsWith("data:") && !u.startsWith("blob:")) problems.push(`network request: ${u}`);
  });
  page.on("pageerror", (e) => problems.push(`page error (${scheme}): ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console error (${scheme}): ${m.text()}`));
  const t0 = Date.now();
  await page.goto(`${base}?backend=http&repo=${encodeURIComponent(repo)}&open=${encodeURIComponent(file)}`);
  await page.locator(".workbench").first().waitFor({ timeout: 120000 });
  await page.locator(".iso-card, .workbench.plain, .nb-sec").first().waitFor({ timeout: 120000 }).catch(() => {});
  await wait(1200);
  console.log(`${scheme}: file view ready in ${Date.now() - t0} ms`);
  await page.screenshot({ path: `${out}/${name}-file-${scheme}.png` });
  if (fn && scheme === schemes[0]) {
    // Hover peek over a type in the signature, the ⌘-hold state, and the list level.
    const card = page.locator(`.iso-card[data-card="${fn}"]`);
    const ty = card.locator(".iso-sig button.ty").first();
    if (await ty.count()) {
      await ty.hover();
      await page.locator(".iso-peek").waitFor({ timeout: 5000 });
      await page.locator(".iso-peek .peek-code .row, .iso-peek .muted").first().waitFor({ timeout: 10000 });
      await wait(400);
      await page.screenshot({ path: `${out}/${name}-peek-${scheme}.png` });
    } else problems.push(`no typed signature on ${fn}`);
    await page.mouse.move(420, 640);
    await wait(500);
    await page.keyboard.down(process.platform === "darwin" ? "Meta" : "Control");
    await wait(250);
    await page.screenshot({ path: `${out}/${name}-cmd-hold-${scheme}.png` });
    await page.keyboard.up(process.platform === "darwin" ? "Meta" : "Control");
    await page.locator(".pane-left").click({ position: { x: 4, y: 4 } });
    await page.keyboard.press("1");
    await wait(500);
    await page.screenshot({ path: `${out}/${name}-list-${scheme}.png` });
    await page.keyboard.press("2");
    await wait(400);
  }
  if (fn) {
    // Focus the function, then open its story: the one drawing of what it calls.
    const head = page.locator(`.card-h[aria-label="Focus ${fn}"]`);
    if (await head.count()) {
      await head.first().click();
      await page.locator(".iso-card-sel").waitFor({ timeout: 30000 });
      await wait(700);
      await page.screenshot({ path: `${out}/${name}-focus-${scheme}.png` });
      const story = page.locator(`.iso-card[data-card="${fn}"] .story-link`);
      if (await story.count()) {
        await story.click();
        await page.locator(".story svg").first().waitFor({ timeout: 30000 });
        await wait(900);
        await page.screenshot({ path: `${out}/${name}-story-${scheme}.png` });
      }
    } else {
      problems.push(`no card for ${fn}`);
    }
  }
  await ctx.close();
}
await browser.close();
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`saved ${name}-*.png in ${out}`);
