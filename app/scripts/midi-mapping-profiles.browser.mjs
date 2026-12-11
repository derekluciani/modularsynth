// With the app running and Playwright Chromium installed:
// node scripts/midi-mapping-profiles.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:5173/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();
const preferenceKey = "modular-synth.midi.last-input";
const legacyKey = (id) => `modular-synth.midi.v1:${id}`;
const profileKey = (id) => `modular-synth.midi.v2:${id}`;
const row = (cc, target = "osc-1/level") => ({ target, channel: 1, cc });
const level1 = "Oscillator 1 Level";
const level2 = "Oscillator 2 Level";
const sessionWarning =
  "Browser storage is unavailable for MIDI profiles. Changes will last for this session only.";
const button = (root, name) => root.getByRole("button", { name, exact: true });
const panel = (page) => page.locator("section").filter({ has: button(page, "Close MIDI Learn") });
const chooser = (page) => page.getByRole("combobox", { name: "Mapping profile", exact: true });
const remove = (page, target) => button(panel(page), `Remove assignment for ${target}`);
const slider = (page, name) => page.getByRole("slider", { name, exact: true });
const value = (page, name) => slider(page, name).getAttribute("aria-valuenow");
const focused = (page, loc) => loc.and(page.locator(":focus")).waitFor();
const status = (page, text) =>
  panel(page)
    .getByText(text, { exact: typeof text === "string" })
    .waitFor();
const read = (page, key) => page.evaluate((key) => localStorage.getItem(key), key);
const profiles = async (page, id) => JSON.parse(await read(page, profileKey(id)));
const selectedName = (page) => chooser(page).locator("option:checked").innerText();
const names = (page) => chooser(page).locator("option").allTextContents();
const setProfile = (page, label) => chooser(page).selectOption({ label });
const midi = (page, method, ...args) =>
  page.evaluate(([method, args]) => window.profileTestMidi[method](...args), [method, args]);
const send = (page, id, cc, value) => midi(page, "send", id, cc, value);

async function newPage({ seed = {}, denyStorage = false, reducedMotion = "no-preference" } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    reducedMotion,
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
    ({ denyStorage }) => {
      if (denyStorage)
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new DOMException("Storage denied", "SecurityError");
          },
        });
      const inputs = new Map();
      const access = Object.assign(new EventTarget(), { inputs });
      const ports = new Map();
      const notify = () => access.dispatchEvent(new Event("statechange"));
      let requests = 0;
      let resumes = 0;
      const NativeAudioContext = window.AudioContext;
      window.AudioContext = class extends NativeAudioContext {
        resume() {
          resumes++;
          return super.resume();
        }
      };
      navigator.requestMIDIAccess = async () => {
        requests++;
        return access;
      };
      window.profileTestMidi = {
        attach(id) {
          const port = {
            id,
            name: "Controller",
            state: "connected",
            onmidimessage: null,
            async open() {
              return this;
            },
            async close() {
              return this;
            },
          };
          ports.set(id, port);
          inputs.set(id, port);
          notify();
        },
        detach(id) {
          ports.get(id).state = "disconnected";
          inputs.delete(id);
          notify();
        },
        listening: (id) => Boolean(inputs.get(id)?.onmidimessage),
        async send(id, cc, value) {
          ports.get(id)?.onmidimessage?.({ data: Uint8Array.of(0xb0, cc, value) });
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        },
        audit: () => ({ requests, resumes }),
      };
      window.profileTestMidi.attach("a");
      window.profileTestMidi.attach("b");
    },
    { denyStorage },
  );
  await page.goto(url);
  return page;
}

async function choose(page, field, option) {
  await page.getByRole("combobox", { name: field, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await page.getByRole("listbox").waitFor({ state: "hidden" });
}
const chooseInput = (page, label) => choose(page, "MIDI input", label);
const openMidi = (page) => button(page, "MIDI").click();
const closeMidi = (page) => button(page, "Close MIDI Learn").click();

async function learn(page, target, { id = "a", cc, replacing = false } = {}) {
  await button(page, "Learn MIDI assignment").click();
  await choose(page, "Synth target", target);
  await send(page, id, cc, 100);
  if (replacing)
    await button(
      page.getByRole("alertdialog", { name: "Replace MIDI assignments?" }),
      "Replace",
    ).click();
  await remove(page, target).waitFor();
}

async function nameProfile(page, action, title, name, submit) {
  await button(panel(page), action).click();
  const dialog = page.getByRole("dialog", { name: title });
  const textbox = dialog.getByRole("textbox", { name: "Profile name (required)" });
  await focused(page, textbox);
  await textbox.fill(name);
  await button(dialog, submit).click();
  await dialog.waitFor({ state: "hidden" });
}

async function editFeedback(page, activeName, message, warning = "") {
  await focused(page, chooser(page));
  await status(page, message);
  assert.equal(await selectedName(page), activeName);
  // Verify what Chromium exposes to AT on the actual focus target after the modal is gone.
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: 'select[name="mappingProfile"]',
    });
    const {
      nodes: [node],
    } = await cdp.send("Accessibility.getPartialAXTree", {
      nodeId,
      fetchRelatives: false,
    });
    assert.equal(node.ignored, false);
    assert.equal(node.role.value, "combobox");
    assert.equal(node.name.value, "Mapping profile");
    assert.equal(node.value.value, activeName);
    assert.equal(node.description.value, [message, warning].filter(Boolean).join(" "));
    assert.equal(node.properties.find(({ name }) => name === "focused")?.value.value, true);
  } finally {
    await cdp.detach();
  }
}

try {
  const legacy = JSON.stringify([row(17), row(41, "sequencer/play")]);
  const page = await newPage({ seed: { [preferenceKey]: "a", [legacyKey("a")]: legacy } });
  await slider(page, level1).waitFor();
  assert.deepEqual(await midi(page, "audit"), { requests: 0, resumes: 0 });
  await openMidi(page);
  await status(page, "Listening to Controller (1).");
  await remove(page, level1).waitFor();
  assert.equal(await selectedName(page), "Default");
  assert.deepEqual(await names(page), ["Default"]);
  assert(await button(panel(page), "Rename profile").isDisabled());
  assert(await button(panel(page), "Delete profile").isDisabled());
  assert.equal(await read(page, profileKey("a")), null, "opening Default must not write storage");

  const create = button(panel(page), "New profile");
  await create.press("Enter");
  const createDialog = page.getByRole("dialog", { name: "Create MIDI profile" });
  const name = createDialog.getByRole("textbox", { name: "Profile name (required)" });
  await focused(page, name);
  await page.keyboard.press("Tab");
  await focused(page, button(createDialog, "Cancel"));
  await page.keyboard.press("Shift+Tab");
  await focused(page, name);
  await page.keyboard.press("Enter");
  await createDialog.getByText("Enter a profile name.").waitFor();
  assert.equal(await name.getAttribute("aria-invalid"), "true");
  await name.fill("   ");
  await name.press("Enter");
  await createDialog.getByText("Enter a profile name.").waitFor();
  await name.fill(" dEfAuLt ");
  await name.press("Enter");
  await createDialog
    .getByText("A profile with that name already exists. Enter a different name.")
    .waitFor();
  assert.equal(
    await name.getAttribute("aria-describedby"),
    await createDialog.locator("[aria-live]").getAttribute("id"),
  );
  await focused(page, name);
  await name.press("Escape");
  await focused(page, create);
  assert.deepEqual(await names(page), ["Default"]);
  assert.equal(await read(page, profileKey("a")), null);

  await nameProfile(page, "New profile", "Create MIDI profile", " Live ", "Create profile");
  await editFeedback(page, "Live", "Profile created. Active profile: “Live”.");
  await status(page, "No assignments for this profile yet.");
  assert.equal(await read(page, legacyKey("a")), legacy);
  const created = await profiles(page, "a");
  assert.equal(created.activeId, created.customProfiles[0].id);
  assert.deepEqual(created.defaultAssignments, JSON.parse(legacy));
  assert.deepEqual(created.customProfiles[0].assignments, []);
  assert.equal(await read(page, preferenceKey), "a");
  assert.equal(await read(page, "synth_presets"), null);

  await learn(page, level2, { cc: 17 });
  assert.deepEqual((await profiles(page, "a")).customProfiles[0].assignments, [
    row(17, "osc-2/level"),
  ]);
  await nameProfile(
    page,
    "Duplicate profile",
    "Duplicate MIDI profile",
    "Backup",
    "Duplicate profile",
  );
  await editFeedback(page, "Backup", "Profile duplicated. Active profile: “Backup”.");
  let data = await profiles(page, "a");
  assert.deepEqual(data.customProfiles[1].assignments, data.customProfiles[0].assignments);
  await learn(page, level2, { cc: 18, replacing: true });
  data = await profiles(page, "a");
  assert.deepEqual(data.customProfiles[0].assignments, [row(17, "osc-2/level")]);
  assert.deepEqual(data.customProfiles[1].assignments, [row(18, "osc-2/level")]);
  await nameProfile(page, "Rename profile", "Rename MIDI profile", "  Stage  ", "Rename profile");
  await editFeedback(page, "Stage", "Profile renamed. Active profile: “Stage”.");
  assert.deepEqual((await profiles(page, "a")).customProfiles[1], {
    ...data.customProfiles[1],
    name: "Stage",
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    await nameProfile(page, "Rename profile", "Rename MIDI profile", "Stage", "Rename profile");
    await editFeedback(page, "Stage", "Profile name unchanged. Active profile: “Stage”.");
  }
  await remove(page, level2).click();
  assert.deepEqual((await profiles(page, "a")).customProfiles[1].assignments, []);

  const deleteButton = button(panel(page), "Delete profile");
  const deleteDialog = page.getByRole("alertdialog", { name: "Delete MIDI profile?" });
  await deleteButton.press("Enter");
  await focused(page, button(deleteDialog, "Cancel"));
  await button(deleteDialog, "Cancel").click();
  await focused(page, deleteButton);
  assert.equal(await selectedName(page), "Stage");
  await deleteButton.press("Enter");
  await focused(page, button(deleteDialog, "Cancel"));
  await page.keyboard.press("Escape");
  await focused(page, deleteButton);
  assert.equal(await selectedName(page), "Stage");
  await deleteButton.press("Space");
  await focused(page, button(deleteDialog, "Cancel"));
  await page.keyboard.press("Tab");
  await focused(page, button(deleteDialog, "Delete profile"));
  await page.keyboard.press("Enter");
  await editFeedback(page, "Default", "Deleted profile “Stage”. Active profile: “Default”.");
  assert.deepEqual(await names(page), ["Default", "Live"]);
  assert.deepEqual((await profiles(page, "a")).defaultAssignments, JSON.parse(legacy));
  console.log(
    "PASS lazy migration, keyboard create/validate/cancel, independent duplicate, rebind/rename/remove, safe delete, and focused accessibility feedback for all edits",
  );

  // A transport target is mapped in Default. Switching into/out of it must not resume audio or start transport.
  await button(page, "Connect modules").click();
  const drawer = page.getByRole("dialog", { name: "Connect modules" });
  await create.press("Enter");
  await focused(page, name);
  await page.keyboard.press("Escape");
  await focused(page, create);
  assert(await drawer.isVisible(), "the profile dialog must handle Escape before the drawer");
  assert(await panel(page).isVisible(), "Escape must leave MIDI Learn open");
  await choose(page, "Source", "sequencer → gate");
  await choose(page, "Destination", "osc-1 gate");
  await button(drawer, "Add Patch").click();
  await button(drawer, "Close Connect modules").click();
  const sequencer = page.getByRole("region", { name: "Sequencer" });
  await button(sequencer, "Play").waitFor();
  await send(page, "a", 17, 0);
  await send(page, "a", 17, 64);
  assert.equal(await value(page, level1), "0.5");
  assert.equal(await value(page, level2), "0");
  await button(page, "Learn MIDI assignment").click();
  await choose(page, "Synth target", level1);
  await chooser(page).press("l"); // Native select typeahead works without opening the platform menu.
  await focused(page, chooser(page));
  assert.equal(await selectedName(page), "Live");
  assert.equal(await chooser(page).getAttribute("aria-describedby"), null);
  assert.equal(await page.getByRole("combobox", { name: "Synth target" }).count(), 0);
  await send(page, "a", 41, 127);
  assert(await button(sequencer, "Play").isVisible());
  await send(page, "a", 17, 100);
  assert.equal(await value(page, level2), "0", "custom profile must wait for pickup");
  await send(page, "a", 17, 0);
  await send(page, "a", 17, 32);
  assert.equal(await value(page, level2), "0.25");
  assert.equal(await value(page, level1), "0.5", "only the active mapping responds");
  await setProfile(page, "Default");
  assert.equal(await value(page, level1), "0.5", "switch must not apply stored or stale values");
  await send(page, "a", 17, 100);
  assert.equal(await value(page, level1), "0.5", "returning to Default must re-arm pickup");
  await send(page, "a", 17, 64);
  await send(page, "a", 17, 112);
  assert.equal(await value(page, level1), "0.88");
  assert.equal(await value(page, level2), "0.25");
  assert.deepEqual(await midi(page, "audit"), { requests: 1, resumes: 0 });
  await setProfile(page, "Live");
  await button(page, "Load").click();
  await page.getByRole("menuitem", { name: "Melody + Drone", exact: true }).click();
  await remove(page, level2).waitFor();
  assert.equal(await selectedName(page), "Live", "preset changes share the active profile");
  console.log(
    "PASS switch clears Learn and pickup, routes only active mappings, does not resume audio or start transport, persists across presets",
  );

  // The same name is legal on a separate exact input ID, and carries its own mappings.
  await chooseInput(page, "Controller (2)");
  await status(page, "Listening to Controller (2).");
  assert.deepEqual(await names(page), ["Default"]);
  await nameProfile(page, "New profile", "Create MIDI profile", "Live", "Create profile");
  await learn(page, level1, { id: "b", cc: 23 });
  await chooseInput(page, "Controller (1)");
  await status(page, "Listening to Controller (1).");
  assert.equal(await selectedName(page), "Live");
  await remove(page, level2).waitFor();
  await page.reload();
  await slider(page, level1).waitFor();
  assert.deepEqual(await midi(page, "audit"), { requests: 0, resumes: 0 });
  await openMidi(page);
  await status(page, "Listening to Controller (1).");
  assert.equal(await selectedName(page), "Live");
  await remove(page, level2).waitFor();

  await deleteButton.click();
  await deleteDialog.waitFor();
  await midi(page, "detach", "a");
  await deleteDialog.waitFor({ state: "hidden" });
  await focused(page, page.getByRole("combobox", { name: "MIDI input" }));
  await chooseInput(page, "Controller");
  await remove(page, level1).waitFor();
  assert.equal(await selectedName(page), "Live");
  await button(panel(page), "Rename profile").click();
  const renameDialog = page.getByRole("dialog", { name: "Rename MIDI profile" });
  await renameDialog.getByRole("textbox").fill("Stale rename");
  await midi(page, "detach", "b");
  await renameDialog.waitFor({ state: "hidden" });
  await focused(page, button(page, "MIDI"));
  await midi(page, "attach", "b");
  await status(page, "Listening to Controller.");
  assert.equal(await selectedName(page), "Live");
  await midi(page, "attach", "a");
  await chooseInput(page, "Controller (2)");
  await status(page, "Listening to Controller (2).");
  assert.equal(await selectedName(page), "Live");
  await remove(page, level2).waitFor();
  assert.deepEqual(
    (await profiles(page, "a")).customProfiles.map(({ name }) => name),
    ["Live"],
  );
  assert.deepEqual(
    (await profiles(page, "b")).customProfiles.map(({ name }) => name),
    ["Live"],
  );

  await closeMidi(page);
  await midi(page, "detach", "a");
  await midi(page, "attach", "a");
  await page.waitForFunction(() => window.profileTestMidi.listening("a"));
  await send(page, "a", 17, 0);
  await send(page, "a", 17, 127);
  assert.equal(
    await value(page, level2),
    "1",
    "last-used custom mapping is live after hidden-panel reconnect",
  );
  assert.equal(await value(page, level1), "0");
  await openMidi(page);
  assert.equal(await selectedName(page), "Live");
  await page.context().close();
  console.log(
    "PASS exact-ID isolation, reload/reconnect, stale delete and rename cancellation with focus recovery",
  );

  const key = profileKey("a");
  const current = JSON.stringify({
    version: 2,
    defaultAssignments: [row(17)],
    customProfiles: [],
    activeId: "default",
  });
  const alreadyOpen = await newPage({
    seed: { [preferenceKey]: "a", [key]: current },
    reducedMotion: "reduce",
  });
  await openMidi(alreadyOpen);
  await remove(alreadyOpen, level1).waitFor();
  const otherTab = await alreadyOpen.context().newPage();
  await otherTab.goto(url);
  const future = JSON.stringify({ version: 3, payload: ["do not overwrite"] });
  await otherTab.evaluate(([key, value]) => localStorage.setItem(key, value), [key, future]);
  await otherTab.close();
  await nameProfile(
    alreadyOpen,
    "Duplicate profile",
    "Duplicate MIDI profile",
    "Session copy",
    "Duplicate profile",
  );
  await editFeedback(
    alreadyOpen,
    "Session copy",
    "Profile duplicated. Active profile: “Session copy”.",
    sessionWarning,
  );
  await status(alreadyOpen, sessionWarning);
  assert.equal(await read(alreadyOpen, key), future);
  await remove(alreadyOpen, level1).click();
  await status(alreadyOpen, "No assignments for this profile yet.");
  await midi(alreadyOpen, "detach", "a");
  await midi(alreadyOpen, "attach", "a");
  await alreadyOpen.waitForFunction(() => window.profileTestMidi.listening("a"));
  await status(alreadyOpen, "No assignments for this profile yet.");
  await status(alreadyOpen, sessionWarning);
  assert.equal(await selectedName(alreadyOpen), "Session copy");
  assert.equal(await read(alreadyOpen, key), future);
  await alreadyOpen.context().close();
  console.log(
    "PASS another tab’s unsupported payload is preserved; warning is accessible and session edits survive reconnect",
  );

  const denied = await newPage({ denyStorage: true });
  await openMidi(denied);
  await chooseInput(denied, "Controller (1)");
  await status(denied, /Changes will last for this session only/);
  await nameProfile(denied, "New profile", "Create MIDI profile", "Session", "Create profile");
  await learn(denied, level2, { cc: 17 });
  await midi(denied, "detach", "a");
  await midi(denied, "attach", "a");
  await remove(denied, level2).waitFor();
  assert.equal(await selectedName(denied), "Session");
  await denied.reload();
  await openMidi(denied);
  await chooseInput(denied, "Controller (1)");
  await status(denied, "No assignments for this profile yet.");
  assert.deepEqual(await names(denied), ["Default"]);
  await denied.context().close();
  console.log(
    "PASS denied storage warns and retains profiles/mappings only for the current session",
  );
} finally {
  await browser.close();
}
