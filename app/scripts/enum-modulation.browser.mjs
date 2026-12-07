// Run against the app with Playwright's Chromium installed:
// node scripts/enum-modulation.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [playwright, url = "http://localhost:41753/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch({ args: ["--mute-audio"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem("holdRandomRegistration") === "yes") {
      // Delay registration on reload without substituting a processor or an audio signal.
      const ready = new Promise((resolve) => {
        window.releaseEnumTestRandom = resolve;
      });
      const addModule = Reflect.get(AudioWorklet.prototype, "addModule");
      AudioWorklet.prototype.addModule = async function (moduleURL, ...args) {
        if (moduleURL.endsWith("/random-processor.js")) await ready;
        return addModule.call(this, moduleURL, ...args);
      };
    }
    // Keep real node references so the regression checks audio settings as well as rendered text.
    const graphs = new WeakMap();
    for (const [method, kind] of [
      ["createOscillator", "osc"],
      ["createBiquadFilter", "filter"],
      ["createAnalyser", "analyser"],
    ]) {
      const create = BaseAudioContext.prototype[method];
      BaseAudioContext.prototype[method] = function (...args) {
        const node = create.apply(this, args);
        let graph = graphs.get(this);
        if (!graph) {
          graph = { context: this, osc: [], filter: [], analyser: [] };
          graphs.set(this, graph);
        }
        graph[kind].push(node);
        if (kind === "osc") window.enumTestGraph = graph;
        return node;
      };
    }
  });
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("tooltip").getByText("Start by loading a preset").click();

  const field = (name) => page.getByRole("combobox", { name, exact: true });
  const oscillator = field("Oscillator 1 Shape");
  const lfo = field("LFO 2 Shape");
  const filter = field("Filter 1 Type");
  const source = field("Source");
  const destination = field("Destination");
  const drawer = page.getByRole("button", { name: "Connect modules", exact: true });
  const add = page.getByRole("button", { name: "Add Patch", exact: true });
  const alert = page.getByRole("alertdialog", { name: "Patch not added" });
  const option = (name) => page.getByRole("option", { name, exact: true });
  const cable = (from, to) =>
    page.getByRole("button", { name: `Remove cable from ${from} to ${to}`, exact: true });
  const cableCount = () => page.getByRole("button", { name: /^Remove cable from / }).count();
  const setPatch = async (patch) =>
    page.locator('input[type="file"]').setInputFiles({
      name: "enum.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(patch)),
    });
  const route = (sourceId, destId, destInput) => ({
    sourceId,
    sourceNode: "output",
    destId,
    destInput,
  });
  const audioRoute = route("osc-2", "filter-2", "input");
  const fixture = {
    name: "Enum Fixture",
    patchID: 53,
    modules: {
      "osc-1": { type: "sine" },
      "osc-2": { freq: 220, level: 0.2, type: "square" },
      "filter-1": { type: "highpass" },
      "lfo-1": { freq: 0.8, amount: 1, type: "sine" },
      "lfo-2": { type: "triangle" },
      random: { level: 0, rate: 12 },
    },
    connections: [audioRoute],
  };
  const fields = [
    { name: "Oscillator 1 Shape", kind: "osc", index: 0 },
    { name: "LFO 2 Shape", kind: "osc", index: 5 },
    { name: "Filter 1 Type", kind: "filter", index: 0 },
  ];
  const checkType = ({ name, kind, index }, expected) =>
    page.waitForFunction(
      ({ name, kind, index, expected }) => {
        const el = document.querySelector(`button[aria-label="${name}"]`);
        const type = window.enumTestGraph?.[kind][index]?.type;
        return el?.innerText.toLowerCase() === type && expected.includes(type);
      },
      { name, kind, index, expected: Array.isArray(expected) ? expected : [expected] },
      { timeout: 8000 },
    );
  async function withBay(action) {
    await drawer.click();
    await action();
    await page.keyboard.press("Escape");
    await source.waitFor({ state: "hidden" });
  }
  async function draft(from, to) {
    await source.click();
    await option(from).click();
    await destination.click();
    assert.equal(await page.getByRole("option", { name: /oversample/i }).count(), 0);
    await option(to).click();
  }
  async function wire(from, to, port) {
    await withBay(async () => {
      await draft(from, to);
      await add.click();
      await cable(from, port).waitFor();
    });
  }
  async function reject(from, to, reason) {
    await withBay(async () => {
      const before = await cableCount();
      await draft(from, to);
      assert.equal(
        await page.getByRole("alertdialog").count(),
        0,
        "selection does not show an alert",
      );
      await add.press("Enter");
      await alert.waitFor();
      assert((await alert.ariaSnapshot()).includes(reason), "reason is in the accessibility tree");
      assert.equal(
        await alert
          .getByRole("button")
          .allTextContents()
          .then((texts) => texts.join()),
        "OK",
      );
      const dismiss = alert.getByRole("button", { name: "OK", exact: true });
      assert(await dismiss.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Tab");
      assert(await dismiss.evaluate((el) => el === document.activeElement), "modal contains focus");
      await dismiss.press("Enter");
      await alert.waitFor({ state: "hidden" });
      assert(
        await add.evaluate((el) => el === document.activeElement),
        "focus returns to Add Patch",
      );
      assert.equal(await cableCount(), before);
      assert.equal(await source.innerText(), from);
      assert.equal(await destination.innerText(), to);
      await cable("osc-2", "filter-2 input").waitFor();
    });
  }
  const widths = () =>
    page.evaluate(
      (names) =>
        names.map(({ name }) => {
          const button = document.querySelector(`button[aria-label="${name}"]`);
          return [
            button.getBoundingClientRect().width,
            button.closest('[data-slot="card"]').getBoundingClientRect().width,
          ];
        }),
      fields,
    );
  const waitForVolume = (audible) =>
    page.waitForFunction(
      ({ audible }) => {
        // The in-page analyser is connected to the native AudioDestinationNode.
        const samples = new Float32Array(256);
        const analyser = window.enumTestGraph.analyser[0];
        analyser.getFloatTimeDomainData(samples);
        return samples.some((value) => Math.abs(value) > 0.0001) === audible;
      },
      { audible },
    );

  const load = async (name) => {
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const size = (width) => page.setViewportSize({ width, height: 900 });
  await setPatch(fixture);
  await checkType(fields[2], "highpass");
  await page.getByRole("button", { name: "Start Audio", exact: true }).click();
  await page.waitForFunction(() => window.enumTestGraph.context.state === "running");
  const originalWidths = new Map();
  for (const width of [1280, 375]) {
    await size(width);
    originalWidths.set(width, await widths());
  }
  const unsupported = "Shape and Type can only be modulated by LFO or Random outputs.";
  await reject("osc-2", "osc-1 Shape", unsupported);
  await reject("Sequencer → Pitch", "filter-1 Type", unsupported);
  await withBay(async () => {
    await draft("osc-2", "amp");
    await add.click();
    const warning = page.getByRole("alertdialog", { name: "Warning" });
    await warning.getByRole("button", { name: "Add Patch", exact: true }).waitFor();
    await warning.getByRole("button", { name: "Cancel", exact: true }).click();
    await warning.waitFor({ state: "hidden" });
    assert.equal(
      await cableCount(),
      1,
      "the pre-existing audio warning still permits cancellation",
    );
  });

  // Explicit suspension gives a window where the cable is active but no real sample exists.
  await page.evaluate(() => window.enumTestGraph.context.suspend());
  await wire("lfo-1", "osc-1 Shape", "osc-1 shape");
  await checkType(fields[0], "sine");
  assert(await oscillator.isDisabled());
  await page.evaluate(() => window.enumTestGraph.context.resume());
  await size(1280);
  await wire("lfo-1", "lfo-2 Shape", "lfo-2 shape");
  await wire("random", "filter-1 Type", "filter-1 type");
  await reject("random", "osc-1 Shape", "Remove the existing cable from this destination first.");
  await reject("lfo-2", "lfo-1 Shape", "LFO Shape modulation cannot form a loop.");
  await reject("lfo-1", "lfo-1 Shape", "LFO Shape modulation cannot form a loop.");
  for (const control of [oscillator, lfo, filter]) {
    assert(await control.isDisabled());
    assert.equal((await control.getAttribute("aria-describedby")) !== null, true);
    assert.equal(await control.evaluate((el) => getComputedStyle(el).opacity), "0.5");
  }
  assert.equal(
    await page.getByText("Modulated", { exact: true }).filter({ visible: true }).count(),
    3,
  );
  await oscillator.scrollIntoViewIfNeeded();
  const box = await oscillator.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  assert.equal(await oscillator.getAttribute("aria-expanded"), "false");
  const oscLevel = page.getByRole("slider", { name: "Oscillator 1 Level", exact: true });
  await oscLevel.focus();
  await page.keyboard.press("Tab");
  assert(!(await oscillator.evaluate((el) => el === document.activeElement)));
  assert.equal(await oscillator.getAttribute("aria-expanded"), "false");
  for (const width of [1280, 375]) {
    await size(width);
    for (const shape of ["sine", "square", "sawtooth", "triangle"]) {
      await checkType(fields[0], shape);
      assert.deepEqual(await widths(), originalWidths.get(width));
    }
  }
  await checkType(fields[1], ["sine", "square", "sawtooth"]);
  await checkType(fields[2], "bandpass"); // Zero from the running Random signal is not missing.
  await waitForVolume(false);
  console.log(
    "PASS enum alert gating, focus, locks, stable widths, native LFO node settings and silent taps",
  );

  const randomLevel = page.getByRole("slider", { name: "Random Level", exact: true });
  await randomLevel.scrollIntoViewIfNeeded();
  await randomLevel.focus();
  assert(await randomLevel.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("End");
  assert.equal(await randomLevel.getAttribute("aria-valuenow"), "1");
  await checkType(fields[2], ["lowpass", "highpass"]);
  assert.deepEqual(await widths(), originalWidths.get(375));
  await randomLevel.press("Home");
  await checkType(fields[2], "bandpass");
  await checkType(fields[0], "triangle");
  await page.evaluate(() => window.enumTestGraph.context.suspend());
  const held = await oscillator.innerText();
  await withBay(async () => {
    await cable("lfo-1", "lfo-2 shape").click();
    await cable("lfo-1", "osc-1 shape").waitFor();
  });
  assert.equal(await oscillator.innerText(), held);
  await checkType(fields[0], held.toLowerCase());
  await checkType(fields[1], "triangle");
  assert(await lfo.isEnabled());
  await page.evaluate(() => window.enumTestGraph.context.resume());
  await withBay(() => cable("lfo-1", "osc-1 shape").click());
  await checkType(fields[0], "sine");
  await oscillator.press("Enter");
  await option("Square").click();
  await checkType(fields[0], "square");
  await wire("lfo-1", "osc-1 Shape", "osc-1 shape");
  await checkType(fields[0], ["sine", "sawtooth", "triangle"]);
  console.log(
    "PASS real Random worklet changes filter type; suspend holds, removal restores and re-enables",
  );

  await page.getByRole("button", { name: "Save", exact: true }).click();
  const save = page.getByRole("dialog", { name: "Save Patch" });
  await save.getByLabel("Patch Name").fill("Enum Round Trip");
  await save.getByRole("button", { name: "Save", exact: true }).click();
  await save.waitFor({ state: "hidden" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export", exact: true }).click(),
  ]);
  const exported = JSON.parse(await readFile(await download.path(), "utf8"));
  const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem("synth_presets")));
  for (const patch of [saved, exported]) {
    assert.equal(patch.modules["osc-1"].type, "square");
    assert.equal(patch.modules["filter-1"].type, "highpass");
    assert.deepEqual(patch.connections, [
      audioRoute,
      route("random", "filter-1", "type"),
      route("lfo-1", "osc-1", "shape"),
    ]);
  }
  await page.evaluate(() => sessionStorage.setItem("holdRandomRegistration", "yes"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await load("Enum Round Trip");
  await page.getByText(/Waiting to load .Enum Round Trip/).waitFor();
  assert(await filter.isEnabled());
  await page.evaluate(() => window.releaseEnumTestRandom());
  await page.getByRole("button", { name: "Start Audio", exact: true }).click();
  await checkType(fields[2], "bandpass");
  assert(await filter.isDisabled());
  await checkType(fields[0], ["sine", "sawtooth", "triangle"]);
  await withBay(async () => {
    await cable("osc-2", "filter-2 input").waitFor();
    await cable("random", "filter-1 type").click();
    await cable("lfo-1", "osc-1 shape").waitFor();
  });
  await checkType(fields[2], "highpass");

  const validShape = route("lfo-1", "lfo-2", "shape");
  await setPatch({
    ...exported,
    connections: [
      ...exported.connections,
      validShape,
      route("lfo-2", "lfo-1", "shape"),
      route("random", "lfo-2", "shape"),
      route("osc-2", "osc-3", "shape"),
    ],
  });
  await checkType(fields[2], "bandpass");
  await withBay(async () => {
    await cable("lfo-1", "lfo-2 shape").waitFor();
    assert.equal(await cableCount(), 4);
  });
  assert(await field("LFO 1 Shape").isEnabled());
  assert(await field("Oscillator 3 Shape").isEnabled());
  await load("Drive");
  await checkType(fields[0], "sawtooth");
  await checkType(fields[2], "lowpass");
  assert(await oscillator.isEnabled());
  assert(await filter.isEnabled());
  await waitForVolume(true);
  await wire("lfo-1", "osc-1 Shape", "osc-1 shape");
  await wire("random", "filter-1 Type", "filter-1 type");
  await checkType(fields[2], "bandpass");
  await waitForVolume(true);
  await withBay(async () => {
    await cable("lfo-1", "osc-1 shape").click();
    await cable("random", "filter-1 type").click();
    await cable("lfo-1", "filter-1 cutoff").waitFor();
    await cable("random", "lfo-3 frequency").waitFor();
  });
  await checkType(fields[0], "sawtooth");
  await checkType(fields[2], "lowpass");
  await waitForVolume(true);
  assert.deepEqual(errors, []);
  console.log(
    "PASS save/export manual fallback, delayed Random restore, invalid import filtering, and legacy preset audio",
  );
} finally {
  await browser.close();
}
