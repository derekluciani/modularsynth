// Run against Vite dev or production preview with Playwright Chromium, or pass `webkit` for layout and motion checks.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { serveOfflineAudioModule } from "./offline-audio-module.mjs";

const [playwright, url = "http://127.0.0.1:5173/", engine = "chromium"] = process.argv.slice(2);
assert(["chromium", "webkit"].includes(engine));
const engines = await import(playwright ?? "playwright");
const browser = await engines[engine].launch();
const viewport = { width: 1440, height: 900 };
const hintText =
  "To audition the envelope, connect Envelope → Envelope Out to Amp Envelope In, then hold this button.";
const hold = (page) => page.getByRole("button", { name: "Hold Gate", exact: true });
const hint = (page) => page.getByRole("tooltip").filter({ hasText: hintText });
const slider = (page, name) => page.getByRole("slider", { name, exact: true });
const value = (control) => control.getAttribute("aria-valuetext");
const settle = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );

const slot = (page, name) => page.locator(`[data-slot="${name}"]`);
const envelopeTitle = (page) => slot(page, "card-title").filter({ hasText: /^Envelope$/ });
const right = (box) => box.x + box.width;
const midY = (box) => box.y + box.height / 2;
const near = (actual, expected, message) =>
  assert(Math.abs(actual - expected) <= 1, `${message}: ${actual} vs ${expected}`);

async function tabToGate(page) {
  await slider(page, "Envelope Attack").focus();
  await page.keyboard.press("Shift+Tab");
  assert(
    await hold(page).evaluate(
      (el) => el === document.activeElement && el.matches(":focus-visible"),
    ),
    "Hold Gate should precede Attack in the tab order",
  );
}

async function checkHintGeometry(page) {
  const tooltip = hint(page);
  await tooltip.waitFor();
  await settle(page);
  const [tip, gate, title] = await Promise.all(
    [tooltip, hold(page), envelopeTitle(page)].map((el) => el.boundingBox()),
  );
  assert(tip && gate && title);
  near(tip.x, title.x, "Hint starts at the header content edge");
  near(right(tip), right(gate), "Hint ends at the gate's right edge");
  near(tip.y + tip.height, gate.y, "Hint touches the gate so pointer hover can transfer");
  assert(
    await tooltip.evaluate((el) => {
      const { top, right, bottom, left } = el.getBoundingClientRect();
      return (
        left >= 0 &&
        top >= 0 &&
        right <= document.documentElement.clientWidth &&
        bottom <= window.innerHeight &&
        el.scrollWidth === el.clientWidth &&
        el.scrollHeight === el.clientHeight
      );
    }),
    "The entire hint must fit and be readable",
  );
}

async function checkLayout() {
  for (const width of [1440, 550, 320]) {
    const page = await browser.newPage({ viewport: { ...viewport, width } });
    try {
      await page.goto(url);
      await page.locator("main > header").getByText("v3.0", { exact: true }).waitFor();
      const gate = hold(page);
      const title = envelopeTitle(page);
      const header = slot(page, "card-header").filter({ has: title });
      const action = header.locator('[data-slot="card-action"]').getByRole("button");
      assert.equal(await action.and(gate).count(), 1);
      const speaker = slot(page, "card-header")
        .filter({ has: page.getByText("Speaker", { exact: true }) })
        .getByRole("button");
      const [gateBox, titleBox, speakerBox] = await Promise.all(
        [gate, title, speaker].map((el) => el.boundingBox()),
      );
      const headerRight = await header.evaluate(
        (el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight),
      );
      assert(gateBox && titleBox && speakerBox);
      assert(gateBox.x > right(titleBox), "Hold Gate is to the right of the title");
      near(midY(gateBox), midY(titleBox), "Hold Gate and title are centered in one row");
      near(right(gateBox), headerRight, "Hold Gate sits at the right edge of the header");
      near(gateBox.width, speakerBox.width, "Hold Gate matches the Speaker icon button width");
      near(gateBox.height, speakerBox.height, "Hold Gate matches the Speaker icon button height");

      const footer = page.locator("main > footer");
      const theme = footer.getByRole("combobox");
      const credit = footer.getByRole("link", { name: "Created by Derek Luciani", exact: true });
      const [themeBox, creditBox, footerBox] = await Promise.all(
        [theme, credit, footer].map((el) => el.boundingBox()),
      );
      const { bottom: lastCardBottom, gap: moduleGap } = await slot(page, "card")
        .filter({ has: speaker })
        .evaluate((el) => ({
          bottom: el.getBoundingClientRect().bottom,
          gap: parseFloat(getComputedStyle(el.parentElement).rowGap),
        }));
      const contentEdges = await page.locator("main").evaluate((el) => {
        const { left, right } = el.getBoundingClientRect();
        const { paddingLeft, paddingRight } = getComputedStyle(el);
        return { left: left + parseFloat(paddingLeft), right: right - parseFloat(paddingRight) };
      });
      assert(themeBox && creditBox && footerBox);
      near(footerBox.y - lastCardBottom, moduleGap, "Footer top gap matches the module card gap");
      const contentCenter = (contentEdges.left + contentEdges.right) / 2;
      near(themeBox.x + themeBox.width / 2, contentCenter, "Theme selector is centered");
      near(creditBox.x + creditBox.width / 2, contentCenter, "Credit is centered");
      near(
        creditBox.y - themeBox.y - themeBox.height,
        moduleGap,
        "Credit sits below the theme selector without overlap",
      );
      assert(await footer.evaluate((el) => el.scrollWidth === el.clientWidth));
      assert(
        await page.evaluate(() => {
          const root = document.documentElement;
          return root.scrollWidth === root.clientWidth;
        }),
        "The page must not overflow horizontally",
      );

      await gate.hover();
      await checkHintGeometry(page);
    } finally {
      await page.close();
    }
  }
  console.log(
    `PASS ${engine} v3.0, Envelope header and hint, and stacked footer at 1440px, 550px and 320px`,
  );
}

async function checkHover({ blockedStorage }) {
  const page = await browser.newPage({ viewport });
  try {
    if (blockedStorage)
      await page.addInitScript(() => {
        Object.defineProperty(window, "sessionStorage", {
          get() {
            throw new DOMException("Denied", "SecurityError");
          },
        });
      });
    await page.goto(url);
    assert(!(await hint(page).isVisible()));
    await hold(page).hover();
    await hint(page).waitFor();
    await hint(page).hover();
    assert(await hint(page).isVisible(), "Tooltip must stay open while hovered");
    await page.keyboard.press("Escape");
    await hint(page).waitFor({ state: "hidden" });
    await page.mouse.move(0, 0);
    await hold(page).hover();
    await settle(page);
    assert(!(await hint(page).isVisible()), "Hover must not reopen a tooltip already shown");
    await page.mouse.move(0, 0);
    await tabToGate(page);
    await settle(page);
    assert(!(await hint(page).isVisible()), "Hover and keyboard focus must share one allowance");
    await page.reload();
    await hold(page).hover();
    await settle(page);
    assert.equal(
      await hint(page).isVisible(),
      blockedStorage,
      "Only working sessionStorage survives reload",
    );
  } finally {
    await page.close();
  }
}

async function checkDrawerOcclusion() {
  // With the current rack packing, Envelope falls behind the nonmodal drawer at 1024px.
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 } });
  try {
    await page.goto(url);
    const gate = hold(page);
    await page.getByRole("button", { name: "Connect modules", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Connect modules" });
    await drawer.waitFor();
    await drawer.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished));
    });
    await tabToGate(page);
    assert(
      await gate.evaluate((el) => {
        const { left, right, top } = el.getBoundingClientRect();
        return Boolean(
          document
            .elementFromPoint((left + right) / 2, top - 10)
            ?.closest('[data-slot="drawer-content"]'),
        );
      }),
      "The drawer must cover the tooltip placement while Hold Gate is focused",
    );
    await settle(page);
    assert(!(await hint(page).isVisible()));
    const seen = () =>
      page.evaluate(() => sessionStorage.getItem("synth_adsr_hold_gate_hint_seen"));
    assert.equal(await seen(), null, "Occlusion must not spend the hint");
    await page.getByRole("button", { name: "Close Connect modules" }).click();
    await drawer.waitFor({ state: "detached" });
    await gate.hover();
    await hint(page).waitFor();
    await settle(page);
    assert.equal(await seen(), "true");
    assert(
      await gate.evaluate((el) => {
        const tip = document.getElementById(el.getAttribute("aria-describedby"));
        const { x, y, width, height } = tip.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2) === tip;
      }),
    );
    await page.keyboard.press("Escape");
    await hint(page).waitFor({ state: "hidden" });
    await page.reload();
    await gate.hover();
    await settle(page);
    assert(!(await hint(page).isVisible()));
  } finally {
    await page.close();
  }
}

async function sampleDoor(path, reduced) {
  const gate = path.closest("button");
  const doorX = () => path.getPointAtLength(0).x;
  const nextFrame = () => new Promise(requestAnimationFrame);
  const until = async (condition) => {
    for (let i = 0; i < 60; i++) {
      await nextFrame();
      const x = doorX();
      if (condition(x)) return x;
    }
    throw new Error(`Expected another door position, still at ${doorX()}`);
  };
  const key = (type) =>
    gate.dispatchEvent(new KeyboardEvent(type, { key: "Enter", bubbles: true, cancelable: true }));
  const onCommit = (type) =>
    new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        clearTimeout(timeout);
        observer.disconnect();
        resolve(doorX());
      });
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Gate did not commit ${type}`));
      }, 1000);
      observer.observe(gate, { attributeFilter: ["data-held"] });
      key(type);
    });
  if (reduced) {
    const samples = [];
    for (const type of ["keydown", "keyup"]) {
      const atCommit = await onCommit(type);
      await nextFrame();
      await nextFrame();
      samples.push([atCommit, doorX()]);
    }
    return samples;
  }
  const moving = (x) => 6 < x && x < 11;
  const closed = doorX();
  key("keydown");
  const opening = await until(moving);
  const open = await until((x) => x === 11);
  key("keyup");
  const closing = await until(moving);
  await until((x) => x === 6);
  key("keydown");
  // Reverse inside the frame loop, not after a round trip through Playwright.
  const beforeReverse = await until((x) => 7.5 < x && x < 10);
  const atReverse = await onCommit("keyup");
  const returning = await until((x) => 6 < x && x < beforeReverse);
  const shut = await until((x) => x === 6);
  return { closed, opening, open, closing, beforeReverse, atReverse, returning, shut };
}

async function checkDoorMotion(page) {
  const panel = hold(page).locator("[data-panel]");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const geometry = await panel.evaluate(sampleDoor, false);
  assert.equal(geometry.closed, 6);
  assert.equal(geometry.open, 11);
  assert.equal(geometry.shut, 6);
  assert.equal(geometry.atReverse, geometry.beforeReverse, "Reversal must not jump at commit");
  assert(geometry.returning < geometry.atReverse && geometry.returning > 6);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await panel.evaluate(sampleDoor, true);
  assert.deepEqual(reduced, [
    [11, 11],
    [6, 6],
  ]);
  console.log(
    `PASS ${engine} door geometry ${JSON.stringify(geometry)}; reduced motion ${JSON.stringify(reduced)}`,
  );
}

async function checkTouch() {
  const page = await browser.newPage({ viewport, hasTouch: true, reducedMotion: "reduce" });
  try {
    await page.goto(url);
    const button = hold(page);
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    assert(box);
    const touch = await page.context().newCDPSession(page);
    const start = () =>
      touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
      });
    await start();
    await button.and(page.locator('[data-held="true"]')).waitFor();
    await touch.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await button.and(page.locator('[data-held="false"]')).waitFor();
    await start();
    await button.and(page.locator('[data-held="true"]')).waitFor();
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await button.and(page.locator('[data-held="false"]')).waitFor();
  } finally {
    await page.close();
  }
}

async function checkAdsr() {
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const port = {
      id: "adsr-test",
      name: "ADSR Test Controller",
      state: "connected",
      onmidimessage: null,
      async open() {},
      async close() {},
    };
    navigator.requestMIDIAccess = async () =>
      Object.assign(new EventTarget(), { inputs: new Map([[port.id, port]]) });
    const NativeAudioContext = window.AudioContext;
    let master;
    window.AudioContext = class extends NativeAudioContext {
      createAnalyser() {
        const analyser = super.createAnalyser();
        if (!master || master.context.state === "closed") master = analyser;
        return analyser;
      }
    };
    window.adsrTest = {
      send(value) {
        port.onmidimessage?.({ data: Uint8Array.of(0xb0, 42, value) });
      },
      peak() {
        const data = new Float32Array(master.fftSize);
        master.getFloatTimeDomainData(data);
        return Math.max(...data.map(Math.abs));
      },
    };
  });
  await page.goto(url);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const gate = hold(page);
  const gatePanel = gate.locator("[data-panel]");
  const isHeld = async (expected) =>
    assert.equal(await gate.getAttribute("data-held"), String(expected));
  const doorX = () => gatePanel.evaluate((path) => path.getPointAtLength(0).x);
  const attack = slider(page, "Envelope Attack");
  const decay = slider(page, "Envelope Decay");
  const sustain = slider(page, "Envelope Sustain");
  const release = slider(page, "Envelope Release");
  const controls = [attack, decay, sustain, release];
  const readouts = () => Promise.all(controls.map(value));
  const waitForReadouts = (expected) =>
    Promise.all(
      controls.map((control, index) =>
        control.and(page.locator(`[aria-valuetext="${expected[index]}"]`)).waitFor(),
      ),
    );
  const baselineReadouts = ["1 ms", "1 ms", "0%", "1 ms"];
  const baselineSettings = { attack: 0.001, decay: 0.001, sustain: 0, release: 0.001 };
  const showcaseReadouts = ["10 ms", "100 ms", "70%", "200 ms"];
  const showcaseSettings = { attack: 0.01, decay: 0.1, sustain: 0.7, release: 0.2 };
  await gate.waitFor();
  const titles = await page.locator('[data-slot="card-title"]').allTextContents();
  assert.equal(titles.filter((title) => title === "Envelope").length, 1);
  const index = titles.indexOf("Envelope");
  assert.deepEqual(titles.slice(index - 1, index + 3), ["LFO 3", "Envelope", "Ring Mod", "Amp"]);
  const card = page.locator('[data-slot="card"]').filter({ has: gate });
  assert.deepEqual(
    await card
      .getByRole("slider")
      .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label"))),
    ["Envelope Attack", "Envelope Decay", "Envelope Sustain", "Envelope Release"],
  );
  assert.deepEqual(await readouts(), baselineReadouts);
  const minimumTimeReadouts = card.getByText("1 ms", { exact: true });
  assert.equal(await minimumTimeReadouts.count(), 3);
  for (const time of await minimumTimeReadouts.all()) assert(await time.isVisible());
  assert(await card.getByText("0%", { exact: true }).isVisible());
  for (const [control, max] of [
    [attack, "5 s"],
    [decay, "5 s"],
    [release, "10 s"],
    [sustain, "100%"],
  ]) {
    await control.press("Home");
    assert.equal(await value(control), control === sustain ? "0%" : "1 ms");
    await control.press("End");
    assert.equal(await value(control), max);
  }
  await tabToGate(page);
  await checkHintGeometry(page);
  assert(
    await gate.evaluate(
      (el) =>
        el === document.activeElement &&
        el.matches(":focus-visible") &&
        getComputedStyle(el).boxShadow !== "none",
    ),
  );
  assert.equal(await gate.textContent(), "", "Hold Gate is icon-only");
  assert.equal(await gate.locator("svg").getAttribute("aria-hidden"), "true");
  assert.equal(await gate.getAttribute("aria-describedby"), await hint(page).getAttribute("id"));
  await page.keyboard.press("Escape");
  await hint(page).waitFor({ state: "hidden" });
  await checkDoorMotion(page);
  await page.keyboard.down("Enter");
  await isHeld(true);
  assert.equal(await doorX(), 11);
  await page.keyboard.press("Tab");
  await isHeld(false);
  assert.equal(await doorX(), 6);
  await page.keyboard.up("Enter");
  await gate.hover();
  await page.mouse.down();
  await isHeld(true);
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await isHeld(false);
  await gate.evaluate((el) =>
    el.addEventListener(
      "pointerdown",
      (event) => {
        el.dataset.pointer = event.pointerId;
      },
      { once: true },
    ),
  );
  await gate.hover();
  await page.mouse.down();
  await isHeld(true);
  const gateBounds = await gate.boundingBox();
  assert(gateBounds);
  // Capture becomes active on the first pointer event after pointerdown.
  await page.mouse.move(gateBounds.x + 1, gateBounds.y + 1);
  await gate.evaluate((el) => el.releasePointerCapture(Number(el.dataset.pointer)));
  await page.mouse.move(2, 2);
  await gate.and(page.locator('[data-held="false"]')).waitFor();
  await page.mouse.up();
  await gate.focus();
  await page.keyboard.down("Space");
  await isHeld(true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await isHeld(false);
  await page.keyboard.up("Space");
  await page.reload();
  await gate.hover();
  await settle(page);
  assert(!(await hint(page).isVisible()));
  console.log(
    "PASS rack, all slider ranges/readouts, focus-first hint, both door transitions/reversal, reduced motion and input cancellation",
  );

  const load = async (preset) => {
    await button("Load").click();
    await page.getByRole("menuitem", { name: preset, exact: true }).click();
  };
  const choose = async (field, option) => {
    await page.getByRole("combobox", { name: field, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  const openDrawer = () => button("Connect modules").click();
  const closeDrawer = () => button("Close Connect modules").click();
  const currentCables = page.getByRole("button", { name: /^Remove cable from / });
  const cable = (from, to) => button(`Remove cable from ${from} to ${to}`);
  const silence = () => page.waitForFunction(() => window.adsrTest.peak() < 0.0001);
  const audible = () => page.waitForFunction(() => window.adsrTest.peak() > 0.003);
  const peak = () => page.evaluate(() => window.adsrTest.peak());
  const exportPatch = async (keepFocus = false) => {
    const download = page.waitForEvent("download");
    if (keepFocus) await button("Export").dispatchEvent("click");
    else await button("Export").click();
    return JSON.parse(await readFile(await (await download).path(), "utf8"));
  };
  const envelopeCable = {
    sourceId: "adsr",
    sourceNode: "envelopeOut",
    destId: "amp",
    destInput: "envelopeIn",
  };
  const importPatch = (patch) =>
    page.locator('input[type="file"]').setInputFiles({
      name: "adsr.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(patch)),
    });
  const waitForAmpCable = () => cable("amp", "speaker input").waitFor();
  await load("Basic Patch");
  await openDrawer();
  await waitForAmpCable();
  assert.equal(await currentCables.count(), 3);
  await closeDrawer();
  await audible();
  const basic = await exportPatch();
  assert.deepEqual(await readouts(), baselineReadouts);
  assert.deepEqual(basic.modules.adsr, baselineSettings);
  // Use the showcase's explicit sustain and release for the audio and MIDI pickup checks.
  await load("Basic Patch + ADSR");
  await openDrawer();
  await cable("Envelope → Envelope Out", "Amp Envelope In").waitFor();
  assert.equal(await currentCables.count(), 4);
  await closeDrawer();
  await silence();
  const factory = await exportPatch();
  assert.deepEqual(await readouts(), showcaseReadouts);
  for (const text of showcaseReadouts)
    assert(await card.getByText(text, { exact: true }).isVisible());
  assert.deepEqual(factory.modules, { ...basic.modules, adsr: showcaseSettings });
  assert.deepEqual(factory.connections, [...basic.connections, envelopeCable]);
  assert.equal(await button("Play").count(), 0);
  await gate.focus();
  await page.keyboard.down("Space");
  await audible();
  const basePeak = await peak();
  const outputGain = slider(page, "Amp Output Gain");
  await outputGain.focus(); // Cancels the manual gate, but the patch still works afterward.
  await page.keyboard.up("Space");
  await outputGain.press("End");
  await gate.focus();
  await page.keyboard.down("Enter");
  await page.waitForFunction((base) => window.adsrTest.peak() > base * 1.5, basePeak);
  await page.keyboard.up("Enter");
  await silence();

  await openDrawer();
  await cable("Envelope → Envelope Out", "Amp Envelope In").click();
  await audible();
  await choose("Source", "envelope → envelope out");
  await page.getByRole("combobox", { name: "Destination", exact: true }).click();
  assert.deepEqual(await page.getByRole("option").allTextContents(), ["amp envelope in"]);
  await page.getByRole("option", { name: "amp envelope in", exact: true }).click();
  await button("Add Patch").click();
  for (const track of [1, 2]) {
    await choose("Source", `sequencer → oscillator ${track} gate`);
    await choose("Destination", "envelope gate in");
    await button("Add Patch").click();
    await cable(`Sequencer → Oscillator ${track} Gate`, "Envelope Gate In").waitFor();
  }
  await closeDrawer();
  await silence();
  const setFirstNote = async (track, note, octave) => {
    const group = page.getByRole("group", { name: `Oscillator ${track} steps`, exact: true });
    await group.getByRole("button", { name: "Step 1: Rest", exact: true }).click();
    const edit = page.getByRole("dialog", { name: `Oscillator ${track}, Step 1`, exact: true });
    await edit.getByRole("button", { name: note, exact: true }).click();
    await edit.getByText(octave, { exact: true }).click();
    await edit.getByRole("button", { name: "Save", exact: true }).click();
    await group.getByRole("button", { name: `Step 1: ${note}${octave}`, exact: true }).waitFor();
  };
  // Oscillator 1 Gate alone must trigger the envelope; no direct oscillator gate is patched.
  await setFirstNote(1, "A", "4");
  await button("Play").click();
  await audible();
  await isHeld(false); // Sequencer activity must not open the door icon.
  await button("Stop").click();
  await silence();
  await setFirstNote(2, "C", "3");

  await button("MIDI").click();
  await choose("MIDI input", "ADSR Test Controller");
  await button("Learn MIDI assignment").click();
  await choose("Synth target", "Envelope Sustain");
  const send = async (cc) => {
    await page.evaluate((value) => window.adsrTest.send(value), cc);
    await settle(page);
  };
  await send(0);
  await button("Remove assignment for Envelope Sustain").waitFor();
  await button("Close MIDI Learn").click();
  await send(20);
  assert.equal(await value(sustain), "70%", "MIDI must pick up the current value first");
  await send(127);
  await send(64);
  assert.equal(await value(sustain), "50%");
  await attack.press("ArrowRight");
  await decay.press("ArrowLeft");
  await release.press("ArrowRight");
  const editedReadouts = await readouts();
  editedReadouts.forEach((text, index) => assert.notEqual(text, showcaseReadouts[index]));
  await button("Play").click();
  await gate.focus();
  await page.keyboard.down("Space");
  await isHeld(true);
  const exported = await exportPatch(true);
  assert.deepEqual(Object.keys(exported.modules.adsr).sort(), [
    "attack",
    "decay",
    "release",
    "sustain",
  ]);
  assert.deepEqual(Object.keys(exported.modules.sequencer).sort(), ["bpm", "tracks", "version"]);
  assert.deepEqual(exported.connections.slice(-3), [
    envelopeCable,
    ...[1, 2].map((track) => ({
      sourceId: "sequencer",
      sourceNode: `gate-osc-${track}`,
      destId: "adsr",
      destInput: "gateIn",
    })),
  ]);
  await page.keyboard.up("Space");
  await button("Save").click();
  const dialog = page.getByRole("dialog", { name: "Save Patch" });
  await dialog.getByRole("textbox", { name: "Patch Name" }).fill("ADSR test round trip");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  const checkRoundTrip = async () => {
    await button("Play").waitFor();
    await isHeld(false);
    await silence();
    assert.deepEqual(await readouts(), editedReadouts);
    const result = await exportPatch();
    assert.deepEqual(result.modules.adsr, exported.modules.adsr);
    assert.deepEqual(result.modules.sequencer, exported.modules.sequencer);
    assert.deepEqual(result.connections, exported.connections);
  };
  await load("Basic Patch");
  await waitForReadouts(baselineReadouts);
  await audible();
  await load("ADSR test round trip");
  await checkRoundTrip();
  await load("Basic Patch");
  await waitForReadouts(baselineReadouts);
  await audible();
  await importPatch(exported);
  await checkRoundTrip();

  const partialSettings = { attack: 0.06, sustain: 0 };
  await importPatch({ ...basic, modules: { ...basic.modules, adsr: partialSettings } });
  await waitForReadouts(["60 ms", "1 ms", "0%", "1 ms"]);
  assert.deepEqual((await exportPatch()).modules.adsr, { ...baselineSettings, ...partialSettings });
  assert.deepEqual(errors, []);
  console.log(
    "PASS baseline, showcase and partial patch settings, Hold Gate audio and gain, per-track drawer patching, MIDI pickup, Save/Load and Export/Import",
  );

  await checkHover({ blockedStorage: false });
  await checkHover({ blockedStorage: true });
  await checkDrawerOcclusion();
  await checkTouch();
  console.log(
    "PASS hover-first hint, 1024px nonmodal drawer occlusion, reload and denied-storage fallback, touch release and cancellation",
  );
  const adsrModule = await serveOfflineAudioModule(page, "adsr.browser");
  const sequencerModule = await serveOfflineAudioModule(page, "sequencer.browser");
  await page.evaluate(
    async ({ adsrModule, sequencerModule }) => {
      await (await import(adsrModule)).runAdsrAudioRegression();
      await (await import(sequencerModule)).runSequencerRegression();
    },
    { adsrModule, sequencerModule },
  );
  console.log("PASS ADSR and existing Sequencer OfflineAudioContext regressions");
  await page.evaluate(async (adsrModule) => {
    // Exercise the fallback for engines that don't implement cancelAndHoldAtTime.
    delete AudioParam.prototype.cancelAndHoldAtTime;
    await (await import(adsrModule)).runAdsrAudioRegression();
  }, adsrModule);
  console.log("PASS ADSR OfflineAudioContext with cancel-and-hold unavailable");
}

try {
  await checkLayout();
  if (engine === "webkit") {
    const page = await browser.newPage({ viewport });
    await page.goto(url);
    await hold(page).focus();
    await checkDoorMotion(page);
  } else {
    await checkAdsr();
  }
} finally {
  await browser.close();
}
