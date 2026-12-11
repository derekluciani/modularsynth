// Run against the Vite dev server with Playwright Chromium installed (see README).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [playwright, url = "http://127.0.0.1:5173/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const port = {
      id: "reverb-test",
      name: "Reverb Test Controller",
      state: "connected",
      onmidimessage: null,
      async open() {
        return this;
      },
      async close() {},
    };
    const access = Object.assign(new EventTarget(), { inputs: new Map([[port.id, port]]) });
    navigator.requestMIDIAccess = async () => access;
    const Context = window.AudioContext;
    let master;
    let resumes = 0;
    const convolvers = new WeakMap();
    window.AudioContext = class extends Context {
      resume() {
        resumes++;
        return super.resume();
      }
      createConvolver() {
        const node = super.createConvolver();
        const nodes = convolvers.get(this) ?? [];
        nodes.push(node);
        convolvers.set(this, nodes);
        return node;
      }
      createAnalyser() {
        const node = super.createAnalyser();
        if (!master || master.context.state === "closed") master = node;
        return node;
      }
    };
    window.reverbTest = {
      state: () => master.context.state,
      resumes: () => resumes,
      time: () => master.context.currentTime,
      responses: () => convolvers.get(master.context).map((node) => node.buffer?.duration ?? 0),
      peak() {
        const data = new Float32Array(master.fftSize);
        master.getFloatTimeDomainData(data);
        return Math.max(...data.map(Math.abs));
      },
      async send(cc, value) {
        port.onmidimessage?.({ data: Uint8Array.of(0xb0, cc, value) });
        await new Promise((resolve) => requestAnimationFrame(resolve));
      },
    };
  });
  await page.goto(url);

  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByRole("combobox", { name, exact: true });
  const option = (name) => page.getByRole("option", { name, exact: true });
  const card = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText("Reverb", { exact: true }) });
  const style = field("Reverb Style");
  const labels = ["Decay", "Mix", "Pre-delay", "Tone"];
  const sliders = labels.map((label) =>
    card.getByRole("slider", { name: `Reverb ${label}`, exact: true }),
  );
  const values = () => Promise.all(sliders.map((slider) => slider.getAttribute("aria-valuetext")));
  const choose = async (name, value) => {
    await field(name).click();
    await option(value).click();
  };
  const load = async (name) => {
    await button("Load").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const add = async (from, to) => {
    await choose("Source", from);
    await choose("Destination", to);
    await button("Add Patch").click();
  };
  const cable = (from, to) => button(`Remove cable from ${from} to ${to}`);
  const openDrawer = () => button("Connect modules").click();
  const closeDrawer = () => button("Close Connect modules").click();
  const send = (cc, value) =>
    page.evaluate(([cc, value]) => window.reverbTest.send(cc, value), [cc, value]);
  const exportPatch = async () => {
    const downloading = page.waitForEvent("download");
    await button("Export").click();
    return JSON.parse(await readFile(await (await downloading).path(), "utf8"));
  };
  const importPatch = (patch) =>
    page.locator('input[type="file"]').setInputFiles({
      name: "reverb.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(patch)),
    });
  const waitForRoute = async () => {
    await openDrawer();
    await cable("amp", "Reverb Audio In").waitFor();
    await cable("Reverb → Audio Out", "speaker input").waitFor();
    await closeDrawer();
  };

  await style.waitFor();
  const defaults = ["0.1 s", "0%", "0 ms", "0%"];
  const defaultSettings = { style: "Room", decay: 0.1, mix: 0, preDelay: 0, tone: 0 };
  assert.equal(await style.innerText(), "Room");
  assert.deepEqual(await values(), defaults);
  for (const width of [1440, 850, 375]) {
    await page.setViewportSize({ width, height: 900 });
    const ordered = await page.locator('[data-slot="card-title"]').evaluateAll((titles) =>
      titles
        .filter((title) => ["Delay", "Reverb", "Random"].includes(title.textContent))
        .map((title) => {
          const { top, left } = title.closest('[data-slot="card"]').getBoundingClientRect();
          return { name: title.textContent, top, left };
        }),
    );
    assert.deepEqual(
      ordered.map(({ name }) => name),
      ["Delay", "Reverb", "Random"],
    );
    assert.deepEqual(
      [...ordered].sort((a, b) => a.top - b.top || a.left - b.left),
      ordered,
    );
    if (width === 375)
      assert(ordered[1].top > ordered[0].top, "375px should wrap Reverb below Delay");
    for (const label of ["Style", ...labels])
      assert(await card.getByText(label, { exact: true }).isVisible());
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await style.press("ArrowDown");
  await option("Room").and(page.locator(":focus")).waitFor();
  await page.keyboard.press("ArrowDown");
  await option("Hall").and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  await style.filter({ hasText: "Hall" }).and(page.locator(":focus")).waitFor();
  assert(
    await style.evaluate(
      (node) => node.matches(":focus-visible") && getComputedStyle(node).boxShadow !== "none",
    ),
  );
  const maxText = ["8.0 s", "100%", "200 ms", "100%"];
  for (const [index, slider] of sliders.entries()) {
    await page.keyboard.press("Tab");
    assert(
      await slider.evaluate(
        (node) => node.matches(":focus-visible") && getComputedStyle(node).outlineStyle === "solid",
      ),
    );
    await page.keyboard.press("Home");
    assert.equal(await slider.getAttribute("aria-valuetext"), defaults[index]);
    await page.keyboard.press("End");
    assert.equal(await slider.getAttribute("aria-valuetext"), maxText[index]);
    await page.keyboard.press("ArrowLeft");
  }
  const audition = await values();
  await choose("Reverb Style", "Plate");
  assert.deepEqual(await values(), audition);
  await choose("Reverb Style", "Room");
  assert.deepEqual(await values(), audition);
  console.log(
    "PASS rack order at desktop and wrapped widths, visible labels/focus, keyboard ranges and units, style preserves sliders",
  );

  await openDrawer();
  await page.getByText(/^No active patches/).waitFor();
  await closeDrawer();
  assert.deepEqual(
    await page.evaluate(() => [
      window.reverbTest.state(),
      window.reverbTest.resumes(),
      window.reverbTest.peak(),
    ]),
    ["suspended", 0, 0],
    "Reverb settings edits must not enable audio",
  );
  assert(await button("Start Audio").isEnabled());
  await load("Basic Patch + ADSR");
  await button("Start Audio").waitFor({ state: "detached" });
  assert.equal(await page.getByText("Audio running", { exact: true }).count(), 0);
  await openDrawer();
  await cable("amp", "speaker input").click();
  assert.deepEqual(await values(), defaults);
  assert.equal(await style.innerText(), "Room");
  await choose("Source", "amp");
  await field("Destination").click();
  assert.deepEqual(await page.getByRole("option", { name: /^reverb\b/i }).allTextContents(), [
    "reverb audio in",
  ]);
  await option("reverb audio in").click();
  assert.equal(await field("Destination").textContent(), "reverb audio in");
  await button("Add Patch").click();
  await add("reverb", "speaker");
  await closeDrawer();

  await button("MIDI").click();
  await choose("MIDI input", "Reverb Test Controller");
  const chooseTarget = async () => {
    await button("Learn MIDI assignment").click();
    await field("Synth target").click();
  };
  await chooseTarget();
  assert.deepEqual(
    await page.getByRole("option", { name: /^Reverb / }).allTextContents(),
    labels.map((label) => `Reverb ${label}`),
  );
  for (const [index, label] of labels.entries()) {
    if (index > 0) await chooseTarget();
    await option(`Reverb ${label}`).click();
    await send(20 + index, 100);
    await button(`Remove assignment for Reverb ${label}`).waitFor();
  }
  await button("Close MIDI Learn").click();
  assert.deepEqual(await values(), defaults, "Learning a CC must not apply its value");
  for (const [index, slider] of sliders.entries()) {
    await send(20 + index, 127);
    assert.equal(await slider.getAttribute("aria-valuetext"), defaults[index]);
    await send(20 + index, 0);
    assert.equal(await slider.getAttribute("aria-valuetext"), defaults[index]);
    await send(20 + index, 64);
  }
  const pickedUp = ["4.1 s", "50%", "101 ms", "50%"];
  assert.deepEqual(await values(), pickedUp);
  await button("MIDI").click();
  await button("New profile").click();
  const profile = page.getByRole("dialog", { name: "Create MIDI profile" });
  await profile.getByRole("textbox", { name: "Profile name (required)" }).fill("Empty");
  await profile.getByRole("button", { name: "Create profile", exact: true }).click();
  await profile.waitFor({ state: "hidden" });
  await button("Close MIDI Learn").click();
  await send(21, 127);
  assert.deepEqual(await values(), pickedUp);
  await button("MIDI").click();
  await field("Mapping profile").selectOption({ label: "Default" });
  await button("Close MIDI Learn").click();
  await send(21, 127);
  assert.equal((await values())[1], "50%", "Returning to profile must rearm pickup");
  await send(21, 0);
  await send(21, 64);
  await sliders[1].press("ArrowRight");
  await send(21, 127);
  assert.equal((await values())[1], "51%", "Screen edit must rearm pickup");
  await choose("Reverb Style", "Plate");
  console.log(
    "PASS exactly four continuous MIDI targets; learn capture, pickup and profile/screen changes",
  );

  await button("Save").click();
  const save = page.getByRole("dialog", { name: "Save Patch" });
  await save.getByRole("textbox", { name: "Patch Name" }).fill("Reverb Test Patch");
  await save.getByRole("button", { name: "Save", exact: true }).click();
  await save.waitFor({ state: "hidden" });
  const exported = await exportPatch();
  const savedSettings = { style: "Plate", decay: 4.1, mix: 0.51, preDelay: 101, tone: 0.5 };
  assert.deepEqual(exported.modules.reverb, savedSettings);
  assert.deepEqual(
    exported.connections.filter(
      (cable) => cable.sourceId === "reverb" || cable.destId === "reverb",
    ),
    [
      { sourceId: "amp", sourceNode: "output", destId: "reverb", destInput: "input" },
      { sourceId: "reverb", sourceNode: "output", destId: "speaker", destInput: "input" },
    ],
  );
  assert.deepEqual(Object.keys(exported).sort(), ["connections", "modules", "name", "patchID"]);
  const checkExport = async (expected) => {
    const patch = await exportPatch();
    assert.deepEqual(patch.modules.reverb, expected);
    assert.deepEqual(patch.connections, exported.connections);
  };
  await load("Basic Patch");
  await openDrawer();
  await cable("amp", "speaker input").waitFor();
  await closeDrawer();
  const readPreset = async (name) =>
    JSON.parse(
      await readFile(new URL(`../src/data/presets/${name}.json`, import.meta.url), "utf8"),
    );
  const basic = await readPreset("Basic Patch");
  assert.deepEqual((await exportPatch()).connections, basic.connections);
  assert.deepEqual(await values(), defaults);
  await load("Reverb Test Patch");
  await waitForRoute();
  await checkExport(savedSettings);
  await send(21, 127);
  assert.equal((await values())[1], "51%", "Loading a patch must rearm pickup");

  const patchWith = (settings) => ({
    ...exported,
    modules: { ...exported.modules, reverb: settings },
  });
  // JSON cannot represent Infinity, but JSON.parse accepts an overflowing exponent.
  await page.locator('input[type="file"]').setInputFiles({
    name: "invalid-settings.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify(
        patchWith({ style: "Wrong", decay: 99, mix: "0.3", preDelay: -1, tone: "OVERFLOW" }),
      ).replace('"OVERFLOW"', "1e400"),
    ),
  });
  await sliders[0].and(page.locator('[aria-valuetext="8.0 s"]')).waitFor();
  await waitForRoute();
  await checkExport({ ...defaultSettings, decay: 8 });
  await importPatch(patchWith({ tone: 0.3 }));
  await sliders[3].and(page.locator('[aria-valuetext="30%"]')).waitFor();
  await waitForRoute();
  await checkExport({ ...defaultSettings, tone: 0.3 });
  await importPatch(exported);
  await style.filter({ hasText: "Plate" }).waitFor();
  await waitForRoute();
  await checkExport(savedSettings);
  await page.waitForFunction(
    () => window.reverbTest.state() === "running" && window.reverbTest.peak() === 0,
  );
  assert.equal(await page.evaluate(() => window.reverbTest.resumes()), 1);
  console.log(
    "PASS cable/settings round-trips, legacy/invalid/partial settings, unchanged Basic Patch, and silence behind the closed envelope",
  );

  await page.getByRole("slider", { name: "Audio Out Master Volume", exact: true }).press("Home");
  const gate = button("Hold Gate");
  await gate.focus();
  await page.keyboard.down("Space");
  await page.waitForFunction(() => window.reverbTest.peak() > 1e-5);
  await page.keyboard.up("Space");
  const releaseTime = await page.evaluate(() => window.reverbTest.time());
  await page.waitForFunction((time) => window.reverbTest.time() - time > 0.35, releaseTime);
  assert(
    await page.evaluate(() => window.reverbTest.peak() > 2e-7),
    "Tail must outlast the 200 ms envelope release",
  );
  await openDrawer();
  await cable("Reverb → Audio Out", "speaker input").click();
  await page.waitForFunction(() => window.reverbTest.peak() === 0);
  console.log(
    "PASS envelope-controlled route plays on Hold Gate, tail outlasts release, and removing Reverb output silences it",
  );
  await closeDrawer();

  // Exercise the actual live scheduler: many Decay requests and a final Hall
  // setting should settle to one IR without allocating more convolution nodes.
  await choose("Reverb Style", "Hall");
  for (let i = 0; i < 20; i++) await sliders[0].press("ArrowLeft");
  await sliders[0].press("Home");
  await page.waitForFunction(() => {
    const [silent, active] = window.reverbTest.responses().sort((a, b) => a - b);
    return silent === 0 && Math.abs(active - 0.177) < 0.001; // Hall onset + bloom + 0.1 s decay
  });
  assert.equal(await page.evaluate(() => window.reverbTest.responses().length), 2);
  console.log(
    "PASS rapid live edits settle to the latest Style/Decay using two reusable convolvers",
  );

  await importPatch(basic);
  await style.filter({ hasText: "Room" }).waitFor();
  assert.deepEqual(await values(), defaults, "Legacy import must reset all Reverb settings");
  assert.deepEqual((await exportPatch()).connections, basic.connections);

  const factoryPresets = await page.evaluate(async () => {
    const { defaultPresets } = await import("/src/data/presets/index.ts");
    return defaultPresets.map(({ name, modules }) => [name, modules.reverb]);
  });
  await button("Load").click();
  assert.deepEqual(
    (await page.getByRole("menuitem").allTextContents()).slice(0, -2),
    factoryPresets.map(([name]) => name),
  );
  await page.keyboard.press("Escape");
  for (const [name, catalogSettings] of factoryPresets) {
    assert.deepEqual(catalogSettings, defaultSettings, `${name}: explicit catalog settings`);
    const routes =
      name === "Basic Patch + ADSR"
        ? [
            ...basic.connections,
            { sourceId: "adsr", sourceNode: "envelopeOut", destId: "amp", destInput: "envelopeIn" },
          ]
        : (await readPreset(name)).connections;
    await choose("Reverb Style", "Hall");
    for (const slider of sliders) await slider.press("End");
    await load(name);
    await style.filter({ hasText: "Room" }).waitFor();
    await openDrawer();
    await page.waitForFunction(
      (count) =>
        document.querySelectorAll('button[aria-label^="Remove cable from "]').length === count,
      routes.length,
    );
    await closeDrawer();
    assert.deepEqual(await values(), defaults, `${name}: loaded slider minima`);
    const patch = await exportPatch();
    assert.deepEqual(patch.modules.reverb, defaultSettings, `${name}: loaded Reverb settings`);
    assert.deepEqual(patch.connections, routes, `${name}: existing routes`);
  }
  console.log(
    `PASS all ${factoryPresets.length} factory presets specify and load Reverb minima with unchanged routes`,
  );

  const { maxJump } = await page.evaluate(async () =>
    (await import("/src/audio/reverb.browser.ts")).runReverbRegression(),
  );
  assert.deepEqual(errors, [], "Unexpected browser errors");
  console.log(
    `PASS OfflineAudioContext: dry/wet/blend, tail, styles, Decay, Pre-delay, Tone, transitions, disposal; max transition residual ${maxJump.toExponential(2)}`,
  );
} finally {
  await browser.close();
}
