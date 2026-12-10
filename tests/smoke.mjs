// Browser smoke test: open every page and dataset tool, load a small dataset, and fail on any
// JavaScript error. Run by GitHub Actions; locally: start LoRA Studio with --browser, then
//   SMOKE_URL=http://127.0.0.1:8765 SMOKE_DATASET=/path/to/images node tests/smoke.mjs
import { chromium } from "playwright";

const url = process.env.SMOKE_URL || "http://127.0.0.1:8765";
const dataset = process.env.SMOKE_DATASET;
const errors = [];
let where = "start";

const browser = await chromium.launch(process.env.SMOKE_CHANNEL ? { channel: process.env.SMOKE_CHANNEL } : {});   // SMOKE_CHANNEL=chrome uses the installed Chrome
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("pageerror", (e) => errors.push(`[${where}] ${e.message}`));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(`[${where}] ${m.text()}`); });

const go = async (name, js, wait = 900) => { where = name; await page.evaluate(js); await page.waitForTimeout(wait); };
await page.goto(url);
await page.waitForTimeout(1500);

for (const p of ["home", "train", "queue", "runs", "swarm", "sdscripts"]) await go(p, `ctx.go(${JSON.stringify(p)})`);
for (const s of ["appearance", "training", "paths", "about"]) await go(`settings/${s}`, `ctx.go("settings", { section: ${JSON.stringify(s)} })`);

// a theme's --corner-shape reaches the app's corners, and circles stay round, pseudo-element ones too (#52)
await go("settings/training", `ctx.go("settings", { section: "training" })`);
const shapes = await page.evaluate(() => {
  if (!CSS.supports("corner-shape", "bevel")) return null;
  const style = document.head.appendChild(Object.assign(document.createElement("style"), { textContent: "html { --corner-shape: bevel; }" }));
  const read = [[".input"], [".main", "::-webkit-scrollbar-thumb"], [".switch .track", "::after"]].map(([q, ps]) => getComputedStyle(document.querySelector(q), ps).getPropertyValue("corner-top-left-shape"));
  style.remove();
  return read;
});
// Chrome reports bevel as superellipse(0) and round as superellipse(1)
if (!shapes) console.log("[corners] skipped: this browser has no corner-shape");
else if (shapes.join() !== "superellipse(0),superellipse(0),superellipse(1)") errors.push(`[corners] The theme's corner shape didn't apply, or a circle lost its shape: ${JSON.stringify(shapes)}`);
// tiles that update on a timer keep their elements, so a theme's entrance animation doesn't replay (#66)
const kept = await page.evaluate(async () => {
  const { liveRun } = await import("/js/liverun.js");
  const live = liveRun("smoke", { live: false });
  const first = live.stats.firstChild;
  live.update({ step: 3, total: 10 });
  live.stop();
  return live.stats.firstChild === first && live.stats.textContent.includes("3 / 10");
});
if (!kept) errors.push("[tiles] Updating stat tiles replaced the tile elements.");
for (const t of ["new", "viewer", "health", "dupes", "resize", "rename"]) await go(`dataset/${t}`, `ctx.go("dataset", { tool: ${JSON.stringify(t)} })`);

if (dataset) {
  where = "viewer with images";
  await page.evaluate(`ctx.go("dataset", { tool: "viewer" })`);
  await page.waitForTimeout(500);
  const input = await page.$("#main input.input.mono");
  await input.fill(dataset);
  await input.dispatchEvent("change");
  await page.click('#main button:has-text("Load")');
  await page.waitForTimeout(1500);
  const tiles = await page.$$(".vtile");
  if (!tiles.length) errors.push("[viewer with images] no images were shown");
  else { await tiles[0].click(); await page.waitForTimeout(400); }
  // removing ticked tags in the Tag overview leaves the overview open, with those tags gone from its list (#68)
  await page.click('#main button[title="Tag overview"]');
  const overview = page.locator('.modal:has(h3:has-text("Tag overview"))');
  const tagCount = async () => Number((await overview.locator("h3").textContent()).match(/(\d+) tags/)[1]);
  const done = (method) => page.waitForResponse((r) => r.url().endsWith(`/api/${method}`));
  const before = await tagCount();
  if (before < 2) await overview.locator('button:text-is("Close")').click();
  else {
    for (const i of [0, 1]) await overview.locator(".bar-row input[type=checkbox]").nth(i).check();
    await overview.locator('button:text-is("Remove 2 selected")').click();
    const [bulk] = await Promise.all([done("ds_bulk"), done("ds_list"), page.click('.modal button:text-is("Remove")')]);
    const removed = !(await bulk.json()).error;
    try {
      await page.waitForTimeout(500);
      if (!removed) errors.push("[tag overview] removing the ticked tags failed");
      else if (!(await overview.count())) errors.push("[tag overview] it closed after removing tags");
      else {
        if ((await tagCount()) !== before - 2) errors.push("[tag overview] the removed tags are still counted");
        await overview.locator('button:text-is("Close")').click();
      }
    } finally {
      // put the dataset's captions back
      if (removed) await Promise.all([done("ds_undo"), page.click('#main button[title="Undo last bulk edit"]')]);
    }
  }
  for (const t of ["health", "dupes", "resize", "rename"]) await go(`dataset/${t} with folder`, `ctx.go("dataset", { tool: ${JSON.stringify(t)} })`);
}

// The rail's Themes menu switches between a pack's themes, and a light-only theme shows light and
// hides the Light/Dark button
where = "theme packs";
const call = async (method, ...args) => {
  const r = await fetch(`${url}/api/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ args }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error}`);
  return j.result;
};
await call("add_css_theme", "Blue.css", ":root { --accent: #5B6CFF; }", "Smoke Pack");
await call("add_css_theme", "Pastel.css", ":root { --theme-modes: light; --accent: #FF9BB5; }", "Smoke Pack");
const lookNow = (await call("bootstrap")).settings.theme;
await call("save_settings", { theme: { ...lookNow, base: "dark", css: "Smoke Pack/Blue" } });
await page.goto(url);
await page.waitForTimeout(1200);
const modeButton = () => page.$('.rail-btn[aria-label="Light mode"], .rail-btn[aria-label="Dark mode"]');
if (!(await modeButton())) errors.push("[theme packs] the Light/Dark button is missing with a theme that has both looks");
await page.click('.rail-btn[aria-label="CSS themes"]');
await page.getByRole("menuitemradio", { name: "Pastel" }).click();
await page.waitForTimeout(800);
if ((await call("bootstrap")).settings.theme.css !== "Smoke Pack/Pastel") errors.push("[theme packs] the Themes menu didn't switch the theme");
if (await modeButton()) errors.push("[theme packs] a light-only theme still shows the Light/Dark button");
if (await page.evaluate(() => document.documentElement.dataset.base) !== "light") errors.push("[theme packs] a light-only theme didn't show light");
await page.keyboard.press("Escape");
await go("settings/appearance with packs", `ctx.go("settings", { section: "appearance" })`);
if (!(await page.$(".css-pack"))) errors.push("[theme packs] Settings doesn't list the pack as a group");
await call("delete_css_pack", "Smoke Pack");
await call("save_settings", { theme: lookNow });

await browser.close();
if (errors.length) {
  console.error("Smoke test found problems:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("Smoke test passed: every page opened without errors.");
