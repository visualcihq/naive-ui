// Screenshots every demo on the docs site's component pages, in light and
// dark, one PNG per demo card, into visualci-out/<theme>/<component>/<demo>.png.
// Serves SITE_DIR (a built docs site) on port 6007, or uses BASE_URL.
// The clock is fixed and Math.random seeded so dates and generated data
// render the same on every run.
import {createServer} from "node:http";
import {readFileSync, writeFileSync, existsSync, mkdirSync, statSync} from "node:fs";
import {join, extname} from "node:path";
import {chromium} from "playwright-core";

const site = process.env.SITE_DIR;
const types = {".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ttf": "font/ttf"};
const server = site && createServer((req, res) => {
  let file = join(site, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  // A single-page app: unknown paths get index.html.
  if (!existsSync(file)) file = join(site, "index.html");
  res.writeHead(200, {"content-type": types[extname(file)] || "application/octet-stream"}).end(readFileSync(file));
}).listen(6007);
const base = process.env.BASE_URL || "http://localhost:6007";
const out = process.env.OUT_DIR || "visualci-out";

// The English component pages, from the docs site's routes.
const routes = readFileSync(process.env.ROUTES || "demo/routes/routes.js", "utf8");
let components = [...routes.matchAll(/path: '([a-z0-9-]+)',\s*component: \(\) =>\s*import\('\.\.\/\.\.\/src\/[a-z0-9-]+\/demos\/enUS\/index\.demo-entry\.md'\)/g)].map((m) => m[1]);
components = [...new Set(components)].sort();
if (process.env.ONLY) components = components.filter((c) => new RegExp(process.env.ONLY).test(c));
const themes = (process.env.THEMES || "light,dark").split(",");
console.log(`${components.length} component pages x ${themes.length} themes`);

// Flags for deterministic rendering (as used by screenshot-testing tools).
const browser = await chromium.launch({
  executablePath: process.env.CHROME || "/usr/bin/google-chrome",
  args: ["--disable-partial-raster", "--run-all-compositor-stages-before-draw", "--disable-checker-imaging", "--disable-threaded-animation", "--disable-threaded-scrolling", "--force-color-profile=srgb", "--font-render-hinting=none", "--disable-lcd-text"],
});
const context = await browser.newContext({viewport: {width: 1440, height: 900}, deviceScaleFactor: 1, reducedMotion: "reduce", locale: "en-US", timezoneId: "UTC"});
await context.addInitScript(() => {
  document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}";
    document.head.append(style);
  });
  let seed = 42;
  Math.random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
});
// Only the local site: the demos' remote images get one fixed local picture.
const placeholder = readFileSync(new URL("placeholder.png", import.meta.url));
await context.route("**/*", (route) => {
  const url = route.request().url();
  if (url.startsWith(base) || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
  if (route.request().resourceType() === "image") return route.fulfill({status: 200, contentType: "image/png", body: placeholder});
  return route.abort();
});
await context.clock.setFixedTime(new Date("2026-01-15T10:00:00Z"));

// Demos that differ on every run: a countdown driven by its own timer, and a
// virtual table of 1,000 x 1,000 cells whose scroll position isn't settled
// when the screenshot is taken. They are left out.
const live = new Set(["countdown/reset.vue", "data-table/virtual-x.vue"]);

const jobs = themes.flatMap((theme) => components.map((component) => ({theme, component})));
let shots = 0, failed = 0, unstable = 0;
const WORKERS = Number(process.env.WORKERS || 6);
async function worker(n) {
  // A fixed slice per worker, so every run renders the same sequence on each page.
  const queue = jobs.filter((_, i) => i % WORKERS === n);
  const page = await context.newPage();
  for (const {theme, component} of queue) {
    // One retry per page, from a fresh load.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await page.goto(`${base}/en-US/${theme}/components/${component}`, {waitUntil: "networkidle", timeout: 90000});
        await page.waitForSelector("h1", {timeout: 30000});
        // A few pages (Global Style) have no demos.
        if (!(await page.$(".demo-card"))) break;
        await page.evaluate(() => document.fonts.ready);
        // SVG (SMIL) animations ignore CSS: pause them half way through, where
        // the loading spinners show their arc (at 0 it is empty).
        await page.evaluate(() => document.querySelectorAll("svg").forEach((svg) => { svg.pauseAnimations?.(); svg.setCurrentTime?.(0.8); }));
        await page.waitForTimeout(500);
        const ids = (await page.$$eval(".demo-card", (cards) => cards.map((c) => c.id))).filter((id) => !live.has(`${component}/${id}`));
        for (const id of ids) {
          const card = page.locator(`[id="${id}"]`);
          const name = join(out, theme, component, `${id.replace(/\.vue$/, "").replace(/[^A-Za-z0-9_-]+/g, "-")}.png`);
          mkdirSync(join(name, ".."), {recursive: true});
          // A card taller than the window is captured while the page scrolls
          // under the sticky header, so the window grows to fit it first.
          const height = Math.ceil((await card.boundingBox()).height);
          const tall = height > 800;
          if (tall) await page.setViewportSize({width: 1440, height: height + 200});
          await card.scrollIntoViewIfNeeded();
          await page.waitForTimeout(tall ? 400 : 100);
          // Like Playwright's toHaveScreenshot: capture until two shots in a row match.
          const shot = () => card.screenshot({animations: "disabled", caret: "hide"});
          let previous = await shot();
          for (let tries = 0; tries < 5; tries++) {
            await page.waitForTimeout(150);
            const current = await shot();
            if (current.equals(previous)) break;
            previous = current;
            unstable++;
          }
          writeFileSync(name, previous);
          if (tall) await page.setViewportSize({width: 1440, height: 900});
          shots++;
        }
        break;
      } catch (error) {
        console.log(`${attempt === 2 ? "failed" : "retrying"} ${theme}/${component}: ${error.message.split("\n")[0]}`);
        if (attempt === 2) failed++;
      }
    }
  }
  await page.close();
}
await Promise.all(Array.from({length: WORKERS}, (_, n) => worker(n)));
await browser.close();
server?.close();
console.log(`${shots} screenshots, ${failed} pages failed, ${unstable} extra captures until two matched`);
