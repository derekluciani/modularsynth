// Run against Vite dev or production preview with Playwright Chromium installed (see README).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { serveOfflineAudioModule } from "./offline-audio-module.mjs";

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
      id: "ring-test",
      name: "Ring Test Controller",
      state: "connected",
      onmidimessage: null,
      async open() {
        return this;
      },
      async close() {},
    };
    const access = Object.assign(new EventTarget(), { inputs: new Map([[port.id, port]]) });
    navigator.requestMIDIAccess = async () => access;
    const NativeAudioContext = window.AudioContext;
    let resumes = 0;
    let masterAnalyser;
    window.AudioContext = class extends NativeAudioContext {
      resume() {
        resumes++;
        return super.resume();
      }
      createAnalyser() {
        const analyser = super.createAnalyser();
        if (!masterAnalyser || masterAnalyser.context.state === "closed") masterAnalyser = analyser;
        return analyser;
      }
    };
    window.ringTest = {
      resumes: () => resumes,
      audioState: () => masterAnalyser?.context.state,
      signalPeak() {
        if (!masterAnalyser) return 0;
        const data = new Float32Array(masterAnalyser.fftSize);
        masterAnalyser.getFloatTimeDomainData(data);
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
  const slider = (name) => page.getByRole("slider", { name, exact: true });
  const frequency = slider("Ring Mod Frequency");
  const mix = slider("Ring Mod Mix");
  const text = (control) => control.getAttribute("aria-valuetext");
  const position = async (control) => Number(await control.getAttribute("aria-valuenow"));
  const ringCard = page.locator('[data-slot="card"]').filter({ has: frequency });
  const status = ringCard.getByText("Mod In controls the effect", { exact: true });
  const sliderRoot = (control) => page.locator('[data-slot="slider"]', { has: control });
  const frequencySlider = sliderRoot(frequency);
  const fill = (root) => root.locator('[data-slot="slider-range"]');
  const openDrawer = button("Connect modules");
  const closeDrawer = button("Close Connect modules");
  const option = (name) => page.getByRole("option", { name, exact: true });
  const field = (name) => page.getByRole("combobox", { name, exact: true });
  const cable = (from, to) => button(`Remove cable from ${from} to ${to}`);
  const send = (cc, value) =>
    page.evaluate(([cc, value]) => window.ringTest.send(cc, value), [cc, value]);
  const choose = async (name, value) => {
    await field(name).click();
    await option(value).click();
  };
  const add = async (source, destination) => {
    await choose("Source", source);
    await choose("Destination", destination);
    await button("Add Patch").click();
  };
  const learn = async (target, cc) => {
    await button("Learn MIDI assignment").click();
    await choose("Synth target", target);
    await send(cc, 100);
    await button(`Remove assignment for ${target}`).waitFor();
  };
  const load = async (preset) => {
    await button("Load").click();
    await page.getByRole("menuitem", { name: preset, exact: true }).click();
  };
  const exportPatch = async () => {
    const downloading = page.waitForEvent("download");
    await button("Export").click();
    return JSON.parse(await readFile(await (await downloading).path(), "utf8"));
  };
  const importPatch = (patch) =>
    page.locator('input[type="file"]').setInputFiles({
      name: "ring-mod.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(patch)),
    });
  const waitForCableCount = async (count) => {
    await page
      .getByRole("button", { name: /^Remove cable from / })
      .nth(count - 1)
      .waitFor();
    assert.equal(await page.getByRole("button", { name: /^Remove cable from / }).count(), count);
  };

  const expectSuspendedSilence = async (phase) => {
    const { state, peak } = await page.evaluate(async () => {
      // Give a Chromium auto-resume and the resulting audio time to reach the analyser.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { state: window.ringTest.audioState(), peak: window.ringTest.signalPeak() };
    });
    assert.deepEqual({ state, peak }, { state: "suspended", peak: 0 }, phase);
  };

  await frequency.waitFor();
  await openDrawer.click();
  await page.getByText(/^No active patches\./).waitFor();
  await expectSuspendedSilence("Initializing Ring Mod must not start audio");
  await add("osc-1", "filter-1");
  await add("filter-1", "speaker");
  await closeDrawer.click();
  await slider("Oscillator 1 Pitch").press("End");
  await slider("Oscillator 1 Level").press("ArrowRight");
  await slider("Filter 1 Cutoff").press("End");
  await expectSuspendedSilence("The unrelated speaker route must stay silent before Hold Gate");
  await openDrawer.click();
  await add("lfo-1", "ring mod in");
  await waitForCableCount(3);
  await expectSuspendedSilence("Adding Mod In must not wake the unrelated speaker route");
  await cable("lfo-1", "Ring Mod Mod In").click();
  await waitForCableCount(2);
  await expectSuspendedSilence("Removing Mod In must not wake the unrelated speaker route");
  await closeDrawer.click();
  await button("Hold Gate").press("Space");
  await openDrawer.click();
  await page.waitForFunction(
    () => window.ringTest.audioState() === "running" && window.ringTest.signalPeak() > 0.001,
  );
  await cable("filter-1", "speaker input").click();
  await page.waitForFunction(() => window.ringTest.signalPeak() === 0);
  await add("osc-1", "ring audio in");
  await add("ring", "speaker");
  await page.waitForFunction(() => window.ringTest.signalPeak() > 0.001);
  console.log(
    "PASS initialization and Mod In edits stay silent until Hold Gate; both routes play after resume",
  );

  await page.reload();
  await frequency.waitFor();
  const titles = await page.locator('[data-slot="card-title"]').allTextContents();
  const index = titles.indexOf("Ring Mod");
  assert.deepEqual(titles.slice(index - 1, index + 2), ["Envelope", "Ring Mod", "Amp"]);
  assert.equal(titles.filter((title) => title === "Ring Mod").length, 1);
  assert.equal(await text(frequency), "0.1 Hz");
  assert.equal(await text(mix), "0%");
  assert.equal(await position(frequency), 0);
  assert.equal(await position(mix), 0);
  await frequency.press("End");
  assert.equal(await text(frequency), "2000 Hz");
  const track = frequencySlider.locator('[data-slot="slider-track"]');
  await track.scrollIntoViewIfNeeded();
  const bounds = await track.boundingBox();
  assert(bounds);
  await track.click({ position: { x: bounds.width * 0.58, y: bounds.height / 2 } });
  const savedHz = await text(frequency);
  const savedPosition = await position(frequency);
  assert(savedPosition > 0.56 && savedPosition < 0.6);

  // Use nonzero values so both fills are visible rather than just styled.
  await mix.press("End");
  const theme = page.locator("footer").getByRole("combobox");
  const expectFillColor = async (expected) => {
    for (const root of [frequencySlider, sliderRoot(mix)]) {
      const { color, width } = await fill(root).evaluate((range) => ({
        color: getComputedStyle(range).backgroundColor,
        width: range.getBoundingClientRect().width,
      }));
      assert(width > 0, "Expected a visible Ring Mod fill");
      assert.equal(color, expected);
    }
  };
  await expectFillColor("oklch(0.645 0.246 16.439)"); // Stranger Things rose-500
  await theme.click();
  await option("Minimal").click();
  await expectFillColor("oklch(0.718 0.202 349.761)"); // Minimal pink-400
  assert.equal(
    await fill(sliderRoot(slider("Oscillator 1 Pitch"))).evaluate(
      (range) => getComputedStyle(range).backgroundColor,
    ),
    "oklch(0.696 0.17 162.48)",
    "Minimal must keep the Oscillator's own color",
  );
  await theme.click();
  await option("Stranger Things").click();
  await expectFillColor("oklch(0.645 0.246 16.439)");
  console.log("PASS Ring Mod starts at 0.1 Hz/0% and has rose and pink fills in its two themes");

  await openDrawer.click();
  await page.getByText(/^No active patches\./).waitFor();
  await choose("Source", "osc-1");
  await field("Destination").click();
  assert.deepEqual(await page.getByRole("option", { name: /^ring\b/i }).allTextContents(), [
    "ring audio in",
    "ring mod in",
  ]);
  await option("ring audio in").click();
  assert.equal(await field("Destination").textContent(), "ring audio in");
  await button("Add Patch").click();
  await add("ring", "speaker");
  await closeDrawer.click();

  await button("MIDI").click();
  await choose("MIDI input", "Ring Test Controller");
  await learn("Ring Mod Frequency", 20);
  await learn("Ring Mod Mix", 21);
  await button("Close MIDI Learn").click();
  assert.equal(
    await page.evaluate(() => window.ringTest.resumes()),
    0,
    "Ring Mod must not start audio",
  );

  await openDrawer.click();
  await add("lfo-1", "ring mod in");
  await add("osc-2", "ring mod in");
  await closeDrawer.click();
  await status.waitFor();
  assert(await frequency.isDisabled());
  assert.equal(await text(frequency), savedHz);
  assert.equal(await frequency.getAttribute("aria-describedby"), await status.getAttribute("id"));
  assert.equal(await frequencySlider.evaluate((el) => getComputedStyle(el).opacity), "0.5");
  assert(!(await fill(frequencySlider).isVisible()));
  assert.equal(await frequency.evaluate((el) => getComputedStyle(el).opacity), "0");
  await mix.focus();
  await page.keyboard.press("Shift+Tab");
  assert(!(await frequency.evaluate((el) => document.activeElement === el)));
  await track.click({ position: { x: bounds.width * 0.2, y: bounds.height / 2 } });
  await page.keyboard.press("End");
  await send(20, 0);
  await send(20, Math.round(savedPosition * 127));
  await send(20, 127);
  assert.equal(
    await position(frequency),
    savedPosition,
    "Locked pointer/keyboard/CC must not edit Frequency",
  );
  await send(21, 127);
  await send(21, 64);
  assert.equal(await text(mix), "50%", "Mix follows MIDI while Frequency is locked");
  await mix.press("ArrowRight");
  assert.equal(await text(mix), "51%", "Mix remains editable by keyboard");
  await button("MIDI").click();
  await button("Remove assignment for Ring Mod Frequency").waitFor();
  await button("Close MIDI Learn").click();

  await openDrawer.click();
  await cable("osc-2", "Ring Mod Mod In").click();
  assert(await frequency.isDisabled());
  await cable("lfo-1", "Ring Mod Mod In").click();
  await closeDrawer.click();
  assert(await frequency.isEnabled());
  assert.equal(await text(frequency), savedHz);
  await send(20, 127);
  assert.equal(await position(frequency), savedPosition, "Locked CCs must not have armed pickup");
  await send(20, 0);
  assert.equal(await text(frequency), "0.1 Hz", "Crossing the saved value resumes pickup");
  await send(20, 80);
  const persistedHz = await text(frequency);
  assert.notEqual(persistedHz, savedHz);

  await openDrawer.click();
  await add("lfo-1", "ring mod in");
  await closeDrawer.click();
  await button("Save").click();
  const dialog = page.getByRole("dialog", { name: "Save Patch" });
  await dialog.getByRole("textbox", { name: "Patch Name" }).fill("Ring Test Patch");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const exported = await exportPatch();
  const settings = exported.modules["ring-mod"];
  assert.deepEqual(Object.keys(settings).sort(), ["frequency", "mix"]);
  assert.equal(settings.mix, 0.51);
  assert.deepEqual(Object.keys(exported).sort(), ["connections", "modules", "name", "patchID"]);
  assert.deepEqual(exported.connections, [
    { sourceId: "osc-1", sourceNode: "output", destId: "ring-mod", destInput: "input" },
    { sourceId: "ring-mod", sourceNode: "output", destId: "speaker", destInput: "input" },
    { sourceId: "lfo-1", sourceNode: "output", destId: "ring-mod", destInput: "mod" },
  ]);
  await openDrawer.click();
  await cable("lfo-1", "Ring Mod Mod In").click();
  await closeDrawer.click();
  await frequency.press("Home");
  await mix.press("Home");
  await load("Ring Test Patch");
  await status.waitFor();
  assert.equal(await text(frequency), persistedHz);
  assert.equal(await text(mix), "51%");
  const loaded = await exportPatch();
  assert.deepEqual(loaded.modules["ring-mod"], settings);
  assert.deepEqual(loaded.connections, exported.connections);

  await importPatch({
    ...exported,
    modules: { ...exported.modules, "ring-mod": { ...settings, locked: true } },
    connections: exported.connections.filter((entry) => entry.destInput !== "mod"),
  });
  await openDrawer.click();
  await waitForCableCount(2);
  await closeDrawer.click();
  assert(
    await frequency.isEnabled(),
    "Saved UI state cannot lock Frequency without an actual cable",
  );
  await frequency.press("Home");
  await mix.press("End");
  await importPatch(exported);
  await status.waitFor();
  assert.equal(await text(frequency), persistedHz);
  assert.equal(await text(mix), "51%");
  const imported = await exportPatch();
  assert.deepEqual(imported.modules["ring-mod"], settings);
  assert.deepEqual(imported.connections, exported.connections);
  console.log(
    "PASS Ring Mod rack, patch ports, lock appearance and accessibility, MIDI Learn and pickup, Save/Load, Export/Import",
  );

  const factoryNames = [
    "Basic Patch",
    "Upside Down",
    "Mind Scan",
    "Drive",
    "On The Run",
    "Melody + Drone",
  ];
  await button("Load").click();
  assert.deepEqual((await page.getByRole("menuitem").allTextContents()).slice(0, -2), [
    factoryNames[0],
    "Basic Patch + ADSR",
    ...factoryNames.slice(1),
  ]);
  await page.keyboard.press("Escape");
  for (const name of [...factoryNames, "Drone"]) {
    const patch = JSON.parse(
      await readFile(new URL(`../src/data/presets/${name}.json`, import.meta.url), "utf8"),
    );
    if (name === "Drone") {
      // Older file, not offered as a factory preset. Edit the controls first to test a reset.
      await frequency.press("End");
      await mix.press("End");
      await importPatch(patch);
    } else await load(name);
    await openDrawer.click();
    await waitForCableCount(patch.connections.length);
    await closeDrawer.click();
    assert(await frequency.isEnabled(), `${name} left a Ring Mod cable active`);
    assert.equal(await text(frequency), "0.1 Hz", `${name} did not reset Frequency`);
    assert.equal(await text(mix), "0%", `${name} did not reset Mix`);
    assert.deepEqual(
      (await exportPatch()).connections,
      patch.connections,
      `${name} routing changed`,
    );
  }
  await page.waitForFunction(
    () => window.ringTest.audioState() === "running" && window.ringTest.signalPeak() > 0.01,
  );
  console.log(
    "PASS legacy loads reset Ring Mod, preset routing is unchanged, and legacy Drone import produces audio",
  );

  for (const [saved, expected] of [
    [{}, { frequency: 0.1, mix: 0 }],
    [{ frequency: 100 }, { frequency: 100, mix: 0 }],
    [{ mix: 0.37 }, { frequency: 0.1, mix: 0.37 }],
  ]) {
    await frequency.press("End");
    await mix.press("End");
    await importPatch({
      ...exported,
      modules: { ...exported.modules, "ring-mod": saved },
      connections: [],
    });
    await frequency.and(page.locator(`[aria-valuetext="${expected.frequency} Hz"]`)).waitFor();
    await mix.and(page.locator(`[aria-valuetext="${Math.round(expected.mix * 100)}%"]`)).waitFor();
    assert.deepEqual((await exportPatch()).modules["ring-mod"], expected);
    if (saved.frequency === 100) {
      assert(Math.abs((await position(frequency)) - 0.6975) < 0.001, "Frequency is logarithmic");
    }
  }
  console.log("PASS partial Ring Mod settings use defaults only for missing values");

  const offlineModule = await serveOfflineAudioModule(page, "ringMod.browser");
  const { cases, maxJump } = await page.evaluate(async (offlineModule) => {
    const { runRingModRegression } = await import(offlineModule);
    return runRingModRegression();
  }, offlineModule);
  assert.deepEqual(errors, [], "Unexpected browser errors");
  console.log(
    `PASS OfflineAudioContext: ${cases.join(", ")}; max transition sample jump ${maxJump.toFixed(5)}`,
  );
} finally {
  await browser.close();
}
