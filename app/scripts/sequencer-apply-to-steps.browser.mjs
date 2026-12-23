// Run against a dev server or production preview with Playwright Chromium or WebKit (see README).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [playwright, url = "http://127.0.0.1:4173/", engine = "chromium"] = process.argv.slice(2);
assert(engine === "chromium" || engine === "webkit", "Choose chromium or webkit");
const { [engine]: browserType } = await import(playwright ?? "playwright");
const browser = await browserType.launch();

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    // Observe the real speaker signal without replacing any audio processing.
    const Context = window.AudioContext;
    let speaker;
    window.AudioContext = class extends Context {
      createAnalyser() {
        const analyser = super.createAnalyser();
        if (!speaker || speaker.context.state === "closed") speaker = analyser;
        return analyser;
      }
    };
    window.stepAudio = () => {
      if (!speaker || speaker.context.state !== "running") return null;
      const samples = new Float32Array(speaker.fftSize);
      speaker.getFloatTimeDomainData(samples);
      let peak = 0;
      let crossings = 0;
      for (let index = 1; index < samples.length; index++) {
        peak = Math.max(peak, Math.abs(samples[index]));
        if (samples[index - 1] <= 0 && samples[index] > 0) crossings++;
      }
      return { peak, pitch: (crossings * speaker.context.sampleRate) / samples.length };
    };
  });

  // The fixture has notes and rests, data outside the loop, and a second track that's not audible.
  const fixture = JSON.parse(
    await readFile(new URL("../src/data/presets/Melody + Drone.json", import.meta.url), "utf8"),
  );
  fixture.connections = fixture.connections.filter(({ sourceId }) => sourceId !== "osc-2");
  fixture.connections.push({
    sourceId: "sequencer",
    sourceNode: "gate",
    destId: "osc-2",
    destInput: "gate",
  });
  const pattern = fixture.modules.sequencer;
  pattern.bpm = 120;
  pattern.tracks["osc-1"].rate = "whole";
  pattern.tracks["osc-1"].steps[8] = { kind: "note", pitch: 72 };
  pattern.tracks["osc-1"].steps[15] = { kind: "note", pitch: 74 };
  pattern.tracks["osc-2"] = structuredClone(pattern.tracks["osc-1"]);
  const expected = structuredClone(pattern);

  const button = (within, name) => within.getByRole("button", { name, exact: true });
  const sequencer = page.getByRole("region", { name: "Sequencer" });
  const track = (number) => sequencer.getByRole("region", { name: `Oscillator ${number}` });
  const first = track(1);
  const step = (within, number) =>
    within.getByRole("button", { name: new RegExp(`^Step ${number}:`) });
  const dialog = page.getByRole("dialog", { name: /^Oscillator 1, Step / });
  const dialogElement = page.locator("dialog.sequencer-step-dialog");
  const apply = dialog.getByRole("group", { name: "Apply to steps", exact: true });
  const octave = dialog.getByRole("group", { name: "Select octave", exact: true });
  const destination = (number) =>
    apply.getByRole("checkbox", { name: `Step ${number}`, exact: true });
  const face = (number) => apply.locator("label").nth(number - 1);
  const save = button(dialog, "Save");
  const play = button(sequencer, "Play");
  const stop = button(sequencer, "Stop");
  const head = first.locator('[aria-current="step"]');
  const expectFocus = async (control) =>
    assert(await control.evaluate((element) => element === document.activeElement));
  const importPatch = (patch) =>
    page.locator('input[type="file"]').setInputFiles({
      name: "apply-to-steps.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(patch)),
    });
  const exportPatch = async () => {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      button(page, "Export").click(),
    ]);
    return JSON.parse(await readFile(await download.path(), "utf8"));
  };
  const expectDestinations = async ({ selected, locked, loopLength = 8 }) => {
    assert.equal(await apply.getByRole("checkbox").count(), 16);
    for (let number = 1; number <= 16; number++) {
      assert.equal(
        await destination(number).isChecked(),
        selected.includes(number),
        `checked ${number}`,
      );
      assert.equal(
        await destination(number).isDisabled(),
        number === locked || number > loopLength,
        `disabled ${number}`,
      );
    }
  };
  const expectGrid = async (within, labels) =>
    assert.deepEqual(
      await within
        .getByRole("group", { name: / steps$/ })
        .getByRole("button")
        .evaluateAll((buttons) =>
          buttons.map((element) => element.getAttribute("aria-label").split(": ")[1]),
        ),
      labels,
    );
  const outside = Array(8).fill("Outside loop");
  const initial = ["C4", "G4", "D♯4", "Rest", "A♯4", "G4", "D♯4", "Rest", ...outside];

  await page.goto(url);
  await importPatch(fixture);
  await step(first, 2).waitFor();
  await expectGrid(first, initial);
  await expectGrid(track(2), initial);

  // Single-step Save and native focus order. Space toggles without submitting; locked is skipped.
  await step(first, 2).press("Enter");
  await expectDestinations({ selected: [2], locked: 2 });
  assert.match(await destination(2).getAttribute("aria-description"), /always included/);
  await face(2).click({ force: true });
  assert(await destination(2).isChecked());
  await dialog.getByRole("radio", { name: "4", exact: true }).focus();
  // Option+Tab opts into the full tab sequence with WebKit's default macOS settings.
  const tab = engine === "webkit" ? "Alt+Tab" : "Tab";
  await page.keyboard.press(tab);
  await expectFocus(destination(1));
  await page.keyboard.press(tab);
  await expectFocus(destination(3));
  const outline = await face(3)
    .locator("input + span")
    .evaluate((element) => {
      const { outlineStyle, outlineWidth } = getComputedStyle(element);
      return [outlineStyle, outlineWidth];
    });
  assert.deepEqual(outline, ["solid", "2px"]);
  await page.keyboard.press("Space");
  assert(await destination(3).isChecked());
  assert(await dialog.isVisible());
  const faceStyle = (number) =>
    face(number)
      .locator("input + span")
      .evaluate((element) => {
        const { backgroundColor, borderColor, color, cursor, opacity, textDecorationLine } =
          getComputedStyle(element);
        return { backgroundColor, borderColor, color, cursor, opacity, textDecorationLine };
      });
  const lockedStyle = await faceStyle(2);
  const checkedStyle = await faceStyle(3);
  const noteColors = await dialog.getByRole("button", { pressed: true }).evaluate((element) => {
    const { backgroundColor, color } = getComputedStyle(element);
    return { backgroundColor, color };
  });
  for (const style of [lockedStyle, checkedStyle]) {
    assert.deepEqual(
      { backgroundColor: style.backgroundColor, color: style.color },
      noteColors,
      "selected destinations match the selected note colors",
    );
    assert.equal(style.opacity, "1");
    assert.equal(style.textDecorationLine, "none", "selected step numbers are not underlined");
  }
  assert.equal(lockedStyle.borderColor, checkedStyle.borderColor);
  assert.equal(lockedStyle.cursor, "not-allowed");
  assert.equal(checkedStyle.cursor, "pointer");
  assert(await face(2).locator("svg").isVisible(), "the locked step retains its lock icon");
  const outsideStyle = await faceStyle(9);
  assert.equal(outsideStyle.cursor, "not-allowed");
  assert(Number(outsideStyle.opacity) < 1, "outside-loop steps remain muted");
  await page.keyboard.press("Space");
  assert(!(await destination(3).isChecked()));
  await button(dialog, "D").click();
  await save.click();
  await dialogElement.waitFor({ state: "detached" });
  expected.tracks["osc-1"].steps[1] = { kind: "note", pitch: 62 };
  const singleEdit = ["C4", "D4", ...initial.slice(2)];
  await expectGrid(first, singleEdit);

  await step(first, 2).click();
  const geometry = () =>
    apply.locator("label").evaluateAll((labels) =>
      labels.map((label) => {
        const { x, y, width, height } = label.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
  const wide = await geometry();
  assert(wide.every(({ y, width, height }) => y === wide[0].y && width === 35 && height === 32));
  assert.equal(wide.at(-1).x + wide.at(-1).width - wide[0].x, 680);
  await face(8).click();
  await face(9).click({ force: true });
  await button(dialog, "F").click();
  await octave.locator("label").nth(4).click();
  assert(await save.isEnabled(), "Enter must be tested with a valid draft");
  await destination(5).focus();
  await page.keyboard.press("Space");
  assert(await destination(5).isChecked(), "Space toggles the focused destination");
  await page.keyboard.press("Enter");
  assert(await dialog.isVisible(), "Enter on a destination must not submit a valid draft");
  await expectFocus(destination(5));
  await expectDestinations({ selected: [2, 5, 8], locked: 2 });
  await expectGrid(first, singleEdit);
  await expectGrid(track(2), initial);
  await save.press("Enter");
  await dialogElement.waitFor({ state: "detached" });
  for (const number of [2, 5, 8])
    expected.tracks["osc-1"].steps[number - 1] = { kind: "note", pitch: 77 };
  const edited = ["C4", "F5", "D♯4", "Rest", "F5", "G4", "D♯4", "F5", ...outside];
  await expectGrid(first, edited);
  await expectGrid(track(2), initial);
  const setLoop = async (length) => {
    await first.getByRole("combobox", { name: "Steps", exact: true }).click();
    await page.getByRole("option", { name: String(length), exact: true }).click();
  };
  await setLoop(16);
  await expectGrid(first, [...edited.slice(0, 8), "C5", ...Array(6).fill("Rest"), "D5"]);
  await setLoop(8);

  // At 320px, only the existing note scroller may overflow; destinations wrap in order.
  await page.setViewportSize({ width: 320, height: 640 });
  await step(first, 4).press("Enter");
  await expectFocus(button(dialog, "REST"));
  await expectDestinations({ selected: [4], locked: 4 });
  await face(5).click();
  await button(dialog, "A").click();
  assert(await save.isDisabled(), "a note without octave must not save");
  await destination(5).focus();
  await page.keyboard.press("Enter");
  assert(await dialog.isVisible());
  assert(await destination(5).isChecked());
  const narrow = await geometry();
  assert(narrow.at(-1).y > narrow[0].y && narrow[1].x > narrow[0].x);
  assert(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth));
  await octave.locator("label").nth(3).click();
  assert(await save.isEnabled());
  await page.keyboard.press("Escape");
  await dialogElement.waitFor({ state: "detached" });
  await expectFocus(step(first, 4));
  await expectGrid(first, edited);

  await step(first, 5).click();
  await expectDestinations({ selected: [5], locked: 5 });
  await face(8).click();
  await button(dialog, "REST").click();
  await page.mouse.click(4, 4);
  await dialogElement.waitFor({ state: "detached" });
  await expectFocus(step(first, 5));
  await expectGrid(first, edited);

  // Save REST while step 2 sounds. Its old pitch continues until step 3, which now plays silence.
  await page.setViewportSize({ width: 1280, height: 900 });
  await play.click();
  await step(first, 2).click();
  await expectDestinations({ selected: [2], locked: 2 });
  for (const number of [3, 5, 8]) await face(number).click();
  await button(dialog, "REST").click();
  assert.equal(await octave.count(), 0);
  assert(await save.isEnabled());
  await expectDestinations({ selected: [2, 3, 5, 8], locked: 2 });
  const oldPitch = () =>
    page.waitForFunction(() => {
      const audio = window.stepAudio();
      return audio?.peak > 0.003 && Math.abs(audio.pitch - 698) < 35;
    });
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-current="step"]')?.getAttribute("aria-label") === "Step 2: F5",
  );
  await oldPitch();
  await save.click();
  await dialogElement.waitFor({ state: "detached" });
  assert.equal(await head.getAttribute("aria-label"), "Step 2: Rest", "no restart after Save");
  await oldPitch();
  await page.waitForFunction(() => {
    const head = document.querySelector('[aria-current="step"]');
    return head?.getAttribute("aria-label") === "Step 3: Rest" && window.stepAudio()?.peak < 0.0001;
  });
  await stop.click();
  for (const number of [2, 3, 5, 8]) expected.tracks["osc-1"].steps[number - 1] = { kind: "rest" };
  const final = ["C4", "Rest", "Rest", "Rest", "Rest", "G4", "D♯4", "Rest", ...outside];
  await expectGrid(first, final);
  await expectGrid(track(2), initial);

  const exported = await exportPatch();
  assert.deepEqual(exported.modules.sequencer, expected);
  await page.reload();
  await importPatch(exported);
  await step(first, 2).waitFor();
  assert(await play.isVisible(), "import restores the pattern, not playback");
  await expectGrid(first, final);
  await expectGrid(track(2), initial);
  await step(first, 2).click();
  await expectDestinations({ selected: [2], locked: 2 });
  console.log(
    `PASS ${engine}: destinations, selected styles, isolation, note/REST, dismissal, focus, layout, live audio, export/import`,
  );
} finally {
  await browser.close();
}
