// With the app running and Chromium installed by Playwright:
// node scripts/midi-input-restore.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:5173/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();
const preferenceKey = "modular-synth.midi.last-input";
const mappingKey = (id) => `modular-synth.midi.v1:${id}`;
const levelName = "Oscillator 1 Level";
const row = (cc, target = "osc-1/level") => ({ target, channel: 1, cc });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const panel = (page) => page.locator("section").filter({ has: button(page, "Close MIDI Learn") });
const status = (page, text) => panel(page).getByText(text, { exact: typeof text === "string" });
const level = (page) => page.getByRole("slider", { name: levelName, exact: true });
const levelValue = (page) => level(page).getAttribute("aria-valuenow");
const remove = (page, target) => button(panel(page), `Remove assignment for ${target}`);
const read = (page, key) => page.evaluate((key) => localStorage.getItem(key), key);
const readRows = async (page, id) => {
  const versioned = await read(page, `modular-synth.midi.v2:${id}`);
  return versioned === null
    ? JSON.parse(await read(page, mappingKey(id)))
    : JSON.parse(versioned).defaultAssignments;
};
const midi = (page, command, ...args) =>
  page.evaluate(([command, args]) => window.testMidi[command](...args), [command, args]);
const send = (page, id, cc, value) => midi(page, "send", id, cc, value);
const waitForLevel = (page, value) =>
  level(page)
    .and(page.locator(`[aria-valuenow="${value}"]`))
    .waitFor();
const opens = (page, id) => midi(page, "opens", id);

async function newPage({ initial = ["a"], seed = {}, ...options } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    reducedMotion: "reduce",
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(url).origin,
          localStorage: Object.entries(seed).map(([name, value]) => ({ name, value })),
        },
      ],
    },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.addInitScript(
    ({ initial, fail, denyPermission, denyStorage }) => {
      // Mock only browser boundaries. App state and persistent origin storage are real.
      if (denyStorage)
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new DOMException("Storage denied", "SecurityError");
          },
        });
      let resumes = 0;
      const NativeAudioContext = window.AudioContext;
      window.AudioContext = class extends NativeAudioContext {
        resume() {
          resumes++;
          return super.resume();
        }
      };
      const inputs = new Map();
      const access = Object.assign(new EventTarget(), { inputs });
      const ports = new Map();
      const attempts = new Map();
      const failNext = new Set(fail ?? []);
      const holdNext = new Set();
      const pending = new Map();
      const operationKey = (id, operation) => `${operation}:${id}`;
      const emit = (port) =>
        access.dispatchEvent(Object.assign(new Event("statechange"), { port }));
      const buildPort = (id) => ({
        id,
        name: "Studio Controller",
        state: "connected",
        connection: "closed",
        onmidimessage: null,
        async open() {
          attempts.set(id, (attempts.get(id) ?? 0) + 1);
          this.connection = "pending";
          emit(this);
          const key = operationKey(id, "open");
          if (holdNext.delete(key)) await new Promise((resolve) => pending.set(key, resolve));
          if (failNext.delete(id)) throw new DOMException("Mock open failure", "InvalidStateError");
          this.connection = "open";
          emit(this);
          return this;
        },
        async close() {
          const key = operationKey(id, "close");
          if (holdNext.delete(key)) await new Promise((resolve) => pending.set(key, resolve));
          this.connection = "closed";
          emit(this);
          return this;
        },
      });
      let requests = 0;
      navigator.requestMIDIAccess = async (options) => {
        if (options.sysex !== false) throw new Error("Unexpected sysex request");
        requests++;
        if (denyPermission) throw new DOMException("MIDI denied", "NotAllowedError");
        return access;
      };
      window.testMidi = {
        attach(id, replace = false) {
          const port = (!replace && ports.get(id)) || buildPort(id);
          ports.set(id, port);
          port.state = "connected";
          inputs.set(id, port);
          emit(port);
        },
        detach(id) {
          const port = ports.get(id);
          port.state = "disconnected";
          if (port.connection === "open") port.connection = "pending";
          inputs.delete(id);
          emit(port);
        },
        repeat(id) {
          for (let i = 0; i < 4; i++) emit(ports.get(id));
        },
        async send(id, cc, value) {
          ports.get(id)?.onmidimessage?.({ data: Uint8Array.of(0xb0, cc, value) });
          // Let React commit before also checking that ignored messages left the UI unchanged.
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        },
        listening: (id) => Boolean(ports.get(id)?.onmidimessage),
        connection: (id) => ports.get(id)?.connection,
        opens: (id) => attempts.get(id) ?? 0,
        audit: () => ({ requests, resumes }),
        fail: (id) => failNext.add(id),
        hold: (id, operation = "open") => holdNext.add(operationKey(id, operation)),
        finish(id, operation = "open") {
          const key = operationKey(id, operation);
          pending.get(key)();
          pending.delete(key);
        },
        allowPermission: () => {
          denyPermission = false;
        },
      };
      initial.forEach((id) => window.testMidi.attach(id));
    },
    { initial, ...options },
  );
  await page.goto(url);
  return page;
}

async function choose(page, label, option) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await page.getByRole("listbox").waitFor({ state: "hidden" });
}
const chooseInput = (page, name = "Studio Controller") => choose(page, "MIDI input", name);
const openMidi = (page) => button(page, "MIDI").click();
const closeMidi = (page) => button(page, "Close MIDI Learn").click();
const listening = (page, name = /^Listening to Studio Controller/) => status(page, name).waitFor();
const unavailable = (page) => status(page, /^Saved MIDI input is unavailable/).waitFor();

async function learn(page, target, cc, replace = false) {
  await button(panel(page), "Learn MIDI assignment").click();
  await choose(page, "Synth target", target);
  await send(page, "a", cc, 100);
  if (replace) await button(page.getByRole("alertdialog"), "Replace").click();
  await remove(page, target).waitFor();
}

async function assertIdle(page) {
  await level(page).waitFor();
  assert.deepEqual(await midi(page, "audit"), { requests: 0, resumes: 0 });
  assert.equal(await opens(page, "a"), 0);
  assert.equal(await opens(page, "b"), 0);
}

const seed = {
  [preferenceKey]: "a",
  [mappingKey("a")]: JSON.stringify([row(17)]),
};

try {
  const page = await newPage();
  await assertIdle(page);
  await openMidi(page);
  await status(page, "Select a MIDI input to start.").waitFor();
  assert.equal(await opens(page, "a"), 0);
  await chooseInput(page);
  await listening(page);
  assert.equal(await read(page, preferenceKey), "a");
  await learn(page, levelName, 17);
  assert.deepEqual(await readRows(page, "a"), [row(17)]);
  await learn(page, "Sequencer Play", 41);
  await learn(page, "Sequencer Stop", 42);
  assert.deepEqual(await readRows(page, "a"), [
    row(17),
    row(41, "sequencer/play"),
    row(42, "sequencer/stop"),
  ]);

  await page.reload();
  await assertIdle(page);
  // Patch a gate without a preset load (loading a preset can explicitly resume audio).
  const drawer = page.getByRole("dialog", { name: "Connect modules" });
  await button(page, "Connect modules").click();
  await choose(page, "Source", "Sequencer → Gate");
  await choose(page, "Destination", "osc-1 Gate");
  await button(drawer, "Add Patch").click();
  await button(drawer, "Close Connect modules").click();
  const sequencer = page.getByRole("region", { name: "Sequencer" });
  await button(sequencer, "Play").waitFor();
  await openMidi(page);
  await listening(page);
  await remove(page, levelName).waitFor();
  await remove(page, "Sequencer Play").waitFor();
  await remove(page, "Sequencer Stop").waitFor();
  assert.deepEqual(await midi(page, "audit"), { requests: 1, resumes: 0 });
  assert(await button(sequencer, "Play").isVisible());
  assert.equal(await sequencer.getByText("Select Play on screen to enable audio.").count(), 0);
  await send(page, "a", 17, 80);
  assert.equal(await levelValue(page), "0", "off-position CC must wait for pickup");
  await send(page, "a", 17, 0);
  await send(page, "a", 17, 100);
  await waitForLevel(page, "0.79");
  await button(sequencer, "Play").click();
  await button(sequencer, "Stop").click();
  await send(page, "a", 41, 63);
  assert(await button(sequencer, "Play").isVisible());
  await send(page, "a", 41, 64);
  await button(sequencer, "Stop").waitFor();
  await send(page, "a", 42, 64);
  await button(sequencer, "Play").waitFor();
  await button(page, "Load").click();
  await page.getByRole("menuitem", { name: "Melody + Drone", exact: true }).click();
  await remove(page, levelName).waitFor(); // Presets share this input’s assignments.

  await learn(page, levelName, 18, true);
  const rebound = [row(41, "sequencer/play"), row(42, "sequencer/stop"), row(18)];
  assert.deepEqual(await readRows(page, "a"), rebound);
  await page.reload();
  await assertIdle(page);
  await openMidi(page);
  await listening(page);
  const levelAssignment = panel(page)
    .getByRole("listitem")
    .filter({ has: button(page, `Remove assignment for ${levelName}`) });
  await levelAssignment.getByText("Channel 1, CC 18", { exact: true }).waitFor();
  assert.deepEqual(await readRows(page, "a"), rebound);
  await remove(page, levelName).click();
  assert.deepEqual(await readRows(page, "a"), rebound.slice(0, 2));
  await page.reload();
  await assertIdle(page);
  await openMidi(page);
  await listening(page);
  await remove(page, "Sequencer Play").waitFor();
  assert.equal(await remove(page, levelName).count(), 0);
  await page.context().close();
  console.log("PASS learn, lazy exact-ID restore, pickup, transport, presets, rebind and removal");

  const devices = await newPage({
    initial: ["b"],
    seed: { ...seed, [mappingKey("b")]: JSON.stringify([row(29)]) },
  });
  await openMidi(devices);
  await unavailable(devices);
  assert.equal(await opens(devices, "b"), 0, "a same-name input must not auto-connect");
  await midi(devices, "fail", "b");
  await chooseInput(devices);
  const openError = "Could not open Studio Controller. Select an input to try again.";
  const savedUnavailable =
    "Saved MIDI input is unavailable. It will reconnect when it’s available.";
  await status(devices, `${openError} ${savedUnavailable}`).waitFor();
  await devices
    .getByRole("status")
    .filter({ hasText: openError })
    .filter({ hasText: savedUnavailable })
    .waitFor();
  const input = devices.getByRole("combobox", { name: "MIDI input", exact: true });
  assert(await input.isEnabled(), "chooser remains usable after an unsuccessful manual open");
  await midi(devices, "repeat", "b");
  assert.equal(await opens(devices, "b"), 1, "unsaved input must not auto-retry");
  assert.equal(await read(devices, preferenceKey), "a", "failed manual open must not save B");
  await midi(devices, "attach", "a");
  await listening(devices, "Listening to Studio Controller (2).");
  await remove(devices, levelName).waitFor();
  await closeMidi(devices);
  await send(devices, "a", 17, 0);
  await send(devices, "a", 17, 64);
  await waitForLevel(devices, "0.5");
  await midi(devices, "detach", "a");
  await send(devices, "a", 17, 120);
  await send(devices, "b", 17, 120);
  assert.equal(
    await levelValue(devices),
    "0.5",
    "unplugged and unselected inputs cannot control the synth",
  );
  await midi(devices, "attach", "a"); // Same MIDIInput object as before unplug.
  await devices.waitForFunction(() => window.testMidi.listening("a"));
  await send(devices, "a", 17, 100);
  assert.equal(await levelValue(devices), "0.5", "reconnect must re-arm pickup");
  await send(devices, "a", 17, 64);
  await send(devices, "a", 17, 32);
  await waitForLevel(devices, "0.25"); // Reconnected mappings work while the panel is closed.
  assert.deepEqual(await midi(devices, "audit"), { requests: 1, resumes: 0 });

  await midi(devices, "detach", "a");
  await midi(devices, "hold", "a");
  await midi(devices, "attach", "a", true); // A new object can also represent the same input ID.
  await openMidi(devices);
  await status(devices, /^Opening Studio Controller/).waitFor();
  await midi(devices, "hold", "b");
  await chooseInput(devices, "Studio Controller (1)");
  assert.equal(await read(devices, preferenceKey), "a", "pending manual open must not save B yet");
  await midi(devices, "finish", "b");
  await listening(devices, "Listening to Studio Controller (1).");
  await midi(devices, "finish", "a");
  assert.equal(await read(devices, preferenceKey), "b");
  assert.equal(await midi(devices, "listening", "a"), false, "stale restore cannot take over B");
  await panel(devices).getByText("Channel 1, CC 29", { exact: true }).waitFor();
  assert.equal(await panel(devices).getByText("Channel 1, CC 17", { exact: true }).count(), 0);
  assert.deepEqual(await readRows(devices, "a"), [row(17)]);
  assert.deepEqual(await readRows(devices, "b"), [row(29)]);
  await devices.reload();
  await assertIdle(devices);
  await openMidi(devices);
  await listening(devices, "Listening to Studio Controller.");
  await panel(devices).getByText("Channel 1, CC 29", { exact: true }).waitFor();
  await midi(devices, "attach", "a");
  assert.equal(await opens(devices, "a"), 0);
  await devices.context().close();
  console.log(
    "PASS absent input, exact-ID hotplug with hidden panel, isolation and manual-selection race",
  );

  const unplugged = await newPage({ initial: ["b"], seed });
  await openMidi(unplugged);
  await unavailable(unplugged);
  assert.equal(await opens(unplugged, "b"), 0, "a same-name input must not auto-connect");
  await midi(unplugged, "hold", "b");
  const chooser = unplugged.getByRole("combobox", { name: "MIDI input", exact: true });
  await chooser.press("Enter");
  await unplugged.getByRole("option", { name: "Studio Controller", exact: true }).press("Enter");
  await chooser.and(unplugged.locator(":focus")).waitFor();
  const assertAlternateStatus = async (outcome) => {
    const combined = `${outcome} ${savedUnavailable}`;
    await status(unplugged, combined).waitFor();
    const live = unplugged.getByRole("status").filter({ hasText: outcome });
    assert.equal((await live.innerText()).trim(), combined);
  };
  await assertAlternateStatus("Opening Studio Controller…");
  assert.equal(await midi(unplugged, "connection", "b"), "pending");
  assert.equal(await read(unplugged, preferenceKey), "a");
  await midi(unplugged, "detach", "b");
  await assertAlternateStatus(
    "Studio Controller disconnected. Assignments are kept. Select an input to continue. No MIDI inputs are connected.",
  );
  assert.equal(await read(unplugged, preferenceKey), "a");
  await button(unplugged, "MIDI").and(unplugged.locator(":focus")).waitFor();
  assert(await chooser.isDisabled());

  await midi(unplugged, "attach", "a");
  await listening(unplugged, "Listening to Studio Controller.");
  assert(await chooser.isEnabled());
  await midi(unplugged, "finish", "b");
  await unplugged.waitForFunction(() => window.testMidi.connection("b") === "closed");
  assert.equal(await midi(unplugged, "listening", "b"), false);
  assert.equal(await midi(unplugged, "listening", "a"), true);
  assert.equal(await opens(unplugged, "a"), 1);
  assert.equal(await read(unplugged, preferenceKey), "a");
  await panel(unplugged).getByText("Channel 1, CC 17", { exact: true }).waitFor();
  assert.equal(await status(unplugged, /Saved MIDI input is unavailable/).count(), 0);
  await unplugged.context().close();
  console.log("PASS saved input stays announced when an alternate unplugs during its pending open");

  const interrupted = await newPage({ initial: ["a", "b"], seed });
  await openMidi(interrupted);
  await listening(interrupted, "Listening to Studio Controller (1).");
  await midi(interrupted, "hold", "a", "close");
  await midi(interrupted, "detach", "a");
  await unavailable(interrupted);
  await midi(interrupted, "attach", "a");
  await status(interrupted, "Opening Studio Controller (2)…").waitFor();
  assert.equal(await opens(interrupted, "a"), 1, "restore must wait for the old close");

  await midi(interrupted, "hold", "b");
  await midi(interrupted, "fail", "b");
  await chooseInput(interrupted, "Studio Controller (1)");
  await midi(interrupted, "repeat", "a");
  await status(interrupted, "Opening Studio Controller (1)…").waitFor();
  assert.equal(await midi(interrupted, "listening", "a"), false);
  assert.equal(await read(interrupted, preferenceKey), "a");
  await midi(interrupted, "finish", "b");
  await midi(interrupted, "finish", "a", "close");
  await listening(interrupted, "Listening to Studio Controller (2).");
  assert.equal(await opens(interrupted, "a"), 2, "canceled restore did not use A’s attempt");
  assert.equal(await opens(interrupted, "b"), 1, "B must not retry automatically");
  assert.equal(await midi(interrupted, "listening", "a"), true);
  assert.equal(await midi(interrupted, "listening", "b"), false);
  assert.equal(await read(interrupted, preferenceKey), "a");
  await panel(interrupted).getByText("Channel 1, CC 17", { exact: true }).waitFor();
  await interrupted.context().close();
  console.log("PASS queued restore resumes after an unsuccessful manual switch");

  const failures = await newPage({ initial: ["a", "b"], seed, fail: ["a"] });
  await openMidi(failures);
  await status(failures, /^Could not open Studio Controller/).waitFor();
  await midi(failures, "repeat", "a");
  assert.equal(await opens(failures, "a"), 1);
  assert.equal(await opens(failures, "b"), 0, "open failure must not fall back to another input");
  assert.equal(await read(failures, preferenceKey), "a");
  assert.deepEqual(await readRows(failures, "a"), [row(17)]);
  await chooseInput(failures, "Studio Controller (1)");
  await listening(failures);
  await remove(failures, levelName).focus();
  assert.equal(await opens(failures, "a"), 2);
  await midi(failures, "detach", "a");
  await unavailable(failures);
  await failures
    .getByRole("combobox", { name: "MIDI input" })
    .and(failures.locator(":focus"))
    .waitFor();
  await midi(failures, "fail", "a");
  await midi(failures, "attach", "a");
  await status(failures, /^Could not open Studio Controller/).waitFor();
  await midi(failures, "repeat", "a");
  assert.equal(await opens(failures, "a"), 3);
  await midi(failures, "detach", "a");
  await midi(failures, "attach", "a");
  await listening(failures);
  await remove(failures, levelName).waitFor();
  assert.equal(await opens(failures, "a"), 4);
  assert.deepEqual(await readRows(failures, "a"), [row(17)]);
  await failures.context().close();
  console.log("PASS one automatic attempt per attachment, manual and hotplug retry, legacy data");

  const blocked = await newPage({ seed, denyPermission: true });
  await openMidi(blocked);
  await status(blocked, /^MIDI access was blocked/).waitFor();
  assert.equal(await opens(blocked, "a"), 0);
  await midi(blocked, "allowPermission");
  await openMidi(blocked);
  await listening(blocked);
  await remove(blocked, levelName).waitFor();
  await blocked.context().close();

  const noStorage = await newPage({ denyStorage: true });
  await openMidi(noStorage);
  await status(noStorage, /won’t be remembered after reload/).waitFor();
  await chooseInput(noStorage);
  await learn(noStorage, levelName, 17);
  await status(noStorage, /Changes will last for this session only/).waitFor();
  await midi(noStorage, "detach", "a");
  await midi(noStorage, "attach", "a");
  await listening(noStorage);
  await remove(noStorage, levelName).waitFor();
  await noStorage.reload();
  await openMidi(noStorage);
  await status(noStorage, "Select a MIDI input to start.").waitFor();
  assert.equal(await opens(noStorage, "a"), 0);
  await chooseInput(noStorage);
  await status(noStorage, "No assignments for this profile yet.").waitFor();
  await noStorage.context().close();
  console.log("PASS denied permission and denied storage with session-only reconnect");
} finally {
  await browser.close();
}
