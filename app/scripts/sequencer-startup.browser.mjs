// Start the app, then run with a Playwright install that has Chromium available:
// node scripts/sequencer-startup.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41738/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    // Hold any legacy 100ms startup restore so the inputs can run first, even on slow CI.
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
  const oscLevel = page.getByRole("slider", { name: "Oscillator 1 Level", exact: true });
  const cables = page.getByRole("button", { name: /^Remove cable from / });
  const openPatchBay = () =>
    page.getByRole("button", { name: "Connect modules", exact: true }).click();
  const gateCable = page.getByRole("button", {
    name: "Remove cable from Sequencer → Gate to osc-1 gate",
    exact: true,
  });
  const addGateCable = async () => {
    await page.getByRole("combobox", { name: "Source", exact: true }).click();
    await page.getByRole("option", { name: "Sequencer → Gate", exact: true }).click();
    await page.getByRole("combobox", { name: "Destination", exact: true }).click();
    await page.getByRole("option", { name: "osc-1 Gate", exact: true }).click();
    await page.getByRole("button", { name: "Add Patch", exact: true }).click();
    await gateCable.waitFor();
  };
  const releaseStartupTimers = () =>
    page.evaluate(async () => {
      window.releaseStartupTimers();
      // Give React time to paint any updates triggered by the held callback.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  const load = async (name) => {
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };

  await page.goto(url);
  await openPatchBay();
  assert.equal(await cables.count(), 0, "the default graph starts without cables");
  await addGateCable();
  await oscLevel.press("ArrowRight");
  const editedLevel = await oscLevel.getAttribute("aria-valuenow");
  assert.equal(editedLevel, "0.01");
  await loop.selectOption("2");
  await note.selectOption("F♯");
  await play.click();
  await currentStep.waitFor();
  await releaseStartupTimers();
  assert(await gateCable.isVisible(), "startup must preserve the accepted Gate cable");
  assert.equal(
    await oscLevel.getAttribute("aria-valuenow"),
    editedLevel,
    "startup must preserve the edited oscillator level",
  );
  assert.equal(await loop.inputValue(), "2", "startup restore must preserve the edited loop");
  assert.equal(await note.inputValue(), "F♯", "startup restore must preserve the edited note");
  assert(await stop.isVisible(), "startup restore must not stop playback");
  assert.match((await currentStep.getAttribute("aria-label")) ?? "", /^Step [12]:/);

  await load("Basic Patch");
  await play.waitFor();
  await page
    .getByRole("button", { name: "Remove cable from amp to speaker input", exact: true })
    .waitFor();
  assert.equal(await cables.count(), 3, "the preset must replace the live cables");
  assert.equal(await gateCable.count(), 0, "the legacy preset must remove the early Gate cable");
  assert.equal(await loop.inputValue(), "16");
  assert.equal(await note.inputValue(), "rest");
  assert.equal(await currentStep.count(), 0);

  await page.reload();
  await load("Melody + Drone");
  await openPatchBay();
  await gateCable.waitFor();
  await releaseStartupTimers();
  assert.equal(await loop.inputValue(), "8");
  assert.equal(await sequencer.getByRole("spinbutton", { name: "BPM" }).inputValue(), "108");
  assert(await gateCable.isVisible(), "startup restore must not overwrite an explicit load");
  assert(await play.isVisible(), "a preset must load stopped");

  await play.click();
  await currentStep.waitFor();
  await page.locator('input[type="file"]').setInputFiles({
    name: "empty-legacy-patch.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ name: "Empty legacy patch", modules: {}, connections: [] }),
    ),
  });
  await play.waitFor();
  assert.equal(await cables.count(), 0, "an empty import must remove all previous cables");
  assert.equal(await loop.inputValue(), "16");
  assert.equal(await note.inputValue(), "rest");
  assert.equal(await currentStep.count(), 0);
  console.log(
    "PASS early Gate cable, edits and Play survive startup; preset and import replace cables and reset transport",
  );
} finally {
  await browser.close();
}
