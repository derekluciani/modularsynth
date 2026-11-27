// Start the app, then run with a Playwright install that has Chromium available:
// node scripts/sequencer-startup.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41738/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    // Hold the provider's 100ms startup restore so the inputs can run first, even on slow CI.
    const set = window.setTimeout.bind(window);
    const clear = window.clearTimeout.bind(window);
    const held = new Map();
    let holding = true;
    window.setTimeout = (callback, delay, ...args) => {
      if (!holding || delay !== 100) return set(callback, delay, ...args);
      const id = set(() => {}, 60_000);
      held.set(id, () => callback(...args));
      return id;
    };
    window.clearTimeout = (id) => {
      held.delete(id);
      clear(id);
    };
    window.releaseStartupTimers = () => {
      holding = false;
      if (!held.size) throw new Error("Expected a pending startup timer");
      for (const [id, callback] of held) {
        clear(id);
        callback();
      }
      held.clear();
    };
  });

  const sequencer = page.getByRole("region", { name: "Sequencer" });
  const play = sequencer.getByRole("button", { name: "Play", exact: true });
  const stop = sequencer.getByRole("button", { name: "Stop", exact: true });
  const loop = sequencer.getByLabel("Loop Length");
  const note = sequencer.getByLabel("Note", { exact: true });
  const currentStep = sequencer.locator('[aria-current="step"]');
  const load = async (name) => {
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };

  await page.goto(url);
  await loop.selectOption("2");
  await note.selectOption("F♯");
  await play.click();
  await currentStep.waitFor();
  await page.evaluate(() => window.releaseStartupTimers());
  assert.equal(await loop.inputValue(), "2", "startup restore must preserve the edited loop");
  assert.equal(await note.inputValue(), "F♯", "startup restore must preserve the edited note");
  assert(await stop.isVisible(), "startup restore must not stop playback");
  assert.match((await currentStep.getAttribute("aria-label")) ?? "", /^Step [12]:/);

  await load("Basic Patch");
  await play.waitFor();
  assert.equal(await loop.inputValue(), "16");
  assert.equal(await note.inputValue(), "rest");
  assert.equal(await currentStep.count(), 0);

  await page.reload();
  await load("Melody + Drone");
  const gateCable = page.getByRole("button", { name: /Remove cable from Sequencer → Gate/ });
  await gateCable.waitFor();
  await page.evaluate(() => window.releaseStartupTimers());
  assert.equal(await loop.inputValue(), "8");
  assert.equal(await sequencer.getByRole("spinbutton", { name: "BPM" }).inputValue(), "108");
  assert(await gateCable.isVisible(), "startup restore must not overwrite an explicit load");
  assert(await play.isVisible(), "a preset must load stopped");
  console.log("PASS early edits and Play survive startup; explicit loads win and reset transport");
} finally {
  await browser.close();
}
