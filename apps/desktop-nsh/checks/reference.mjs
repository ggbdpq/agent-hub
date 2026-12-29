import { chromium } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { plan, sizes, regions } from "./cases.mjs";

const [file, root, scale] = process.argv.slice(2);
const dpi = Number(scale),
  hash = (v) => createHash("sha256").update(v).digest("hex");
const fixed = Date.parse("2026-12-01T14:32:00+08:00");
const source = () => hash(readFileSync(file));
const lock = {
  source: resolve(file),
  sha256: source(),
  dpi,
  seed: 793,
  zoom: 1,
  time: fixed,
  masks: [],
};
const dir = resolve(root, "html-" + dpi);
mkdirSync(dir, { recursive: true });
const meta = dir + "/lock.json";
if (existsSync(meta)) {
  if (JSON.stringify(lock) !== readFileSync(meta, "utf8"))
    throw Error("HTML 或环境变化，请使用新验收目录");
} else writeFileSync(meta, JSON.stringify(lock), { flag: "wx" });
const browser = await chromium.launch({
  executablePath: process.env.AH_CHROMIUM,
  args: ["--js-flags=--random-seed=793"],
});
try {
  for (const [width, height] of sizes) {
    const folder = dir + "/" + width;
    mkdirSync(folder, { recursive: true });
    for (const approve of [true, false]) {
      const scenes = plan(width, height, approve).cases;
      if (scenes.every((c) => existsSync(folder + "/" + c.name + ".json"))) continue;
      const page = await browser.newPage({
        viewport: { width, height },
        deviceScaleFactor: dpi / 96,
        reducedMotion: "reduce",
        locale: "zh-CN",
        timezoneId: "Asia/Shanghai",
      });
      page.setDefaultTimeout(4500);
      try {
        await page.route(/^https?:/, (r) => r.abort());
        await page.clock.install({ time: fixed - 10000 });
        await page.clock.pauseAt(fixed);
        await page.goto(pathToFileURL(file).href);
        await page.evaluate(() => document.fonts.ready);
        for (const c of scenes) {
          console.log(width, c.name);
          for (const step of c.html) {
            if (step === "!escape") await page.keyboard.press("Escape");
            else if (step === "!hover") await page.locator(".plot").hover();
            else if (step === "!result" || step === "!toast") await page.clock.runFor(3500);
            else if (step.startsWith("text:"))
              await page.getByText(step.slice(5), { exact: true }).click();
            else await page.locator(step).first().click();
          }
          if (c.name !== "hover") await page.mouse.move(0, 0);
          const location = folder + "/" + c.name;
          if (existsSync(location + ".json")) continue;
          await page.clock.runFor(70);
          const state = await page.evaluate(
            ({ regions, areas }) => {
              const pick = {
                ...regions,
                body: ".flow",
                heading: "h1",
                speaker: ".speaker",
                bubble: ".userbubble",
                conclusion: ".flow>p",
                traceLink: ".traceLink",
                button: ".review button:last-child",
                confirmText: "dialog[open] p",
                axis: ".xaxis",
                temperature: ".temperature",
                details: ".statusSummary",
                sources: ".sources",
                task: ".shoprow",
                threshold: ".thresh",
                active: ".nav.active",
                steps: ".activity",
                intro: ".checkout h1",
                caret: "#draft",
              };
              const boxes = {};
              for (const [key, css] of Object.entries(pick)) {
                const el = document.querySelector(css);
                if (!el || !el.offsetWidth) continue;
                const { x, y, width: w, height: h } = el.getBoundingClientRect(),
                  style = getComputedStyle(el);
                const lines = [];
                const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                for (let t = walker.nextNode(); t; t = walker.nextNode()) {
                  if (!t.data.trim()) continue;
                  const range = document.createRange();
                  range.selectNodeContents(t);
                  const rects = [...range.getClientRects()].map(({ x, y, width, height }) => [
                    x,
                    y,
                    width,
                    height,
                  ]);
                  if (rects.length) lines.push({ text: t.data, rects });
                }
                boxes[key] = {
                  x,
                  y,
                  w,
                  h,
                  style: Object.fromEntries(
                    "padding margin gap fontFamily fontWeight fontSize lineHeight color backgroundColor borderRadius boxShadow borderColor textAlign"
                      .split(" ")
                      .map((prop) => [prop, style[prop]]),
                  ),
                  scroll: [el.scrollTop, el.scrollLeft, el.scrollHeight, el.scrollWidth],
                  lines,
                };
              }
              return {
                boxes,
                focus: document.activeElement.id,
                dpr: devicePixelRatio,
                zoom: visualViewport.scale,
                dark: document.documentElement.classList.contains("dark"),
                text: document.body.innerText,
                selected: document.querySelector(".sensor .chosen")?.textContent,
                tip: document.querySelector(".tip:not([hidden])")?.innerText,
                missing: areas.filter((k) => !boxes[k]),
              };
            },
            { regions, areas: c.areas },
          );
          const missing = c.expect.filter((t) => !state.text.includes(t));
          if (
            state.dpr !== dpi / 96 ||
            state.zoom !== 1 ||
            state.missing.length ||
            missing.length ||
            state.dark !== c.name.startsWith("dark")
          )
            throw Error("原型状态不符 " + [...state.missing, ...missing]);
          let previous;
          for (let i = 0; i < 15; i++) {
            const img = await page.screenshot({
              type: "png",
              animations: "disabled",
              caret: "hide",
              scale: "device",
            });
            if (img.equals(previous ?? Buffer.alloc(0))) {
              const w = img.readUInt32BE(16),
                h = img.readUInt32BE(20);
              if (Math.round((width * dpi) / 96) !== w || Math.round((height * dpi) / 96) !== h)
                throw Error("基准尺寸不匹配");
              if (existsSync(location + ".png") && !img.equals(readFileSync(location + ".png")))
                throw Error("已锁定基准图");
              if (!existsSync(location + ".png"))
                writeFileSync(location + ".png", img, { flag: "wx" });
              writeFileSync(
                location + ".json",
                JSON.stringify({
                  ...state,
                  browser: browser.version(),
                  png: hash(img),
                  width,
                  height,
                  steps: c.html,
                }),
                { flag: "wx" },
              );
              break;
            }
            previous = img;
            await page.waitForTimeout(65);
          }
          if (!existsSync(location + ".json")) throw Error("原型帧未稳定");
        }
      } finally {
        await page.close();
      }
    }
  }
  if (source() !== lock.sha256) throw Error("原型已变更");
} finally {
  await browser.close();
}
