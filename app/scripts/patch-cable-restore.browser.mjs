// With the app running and Chromium or WebKit installed by Playwright:
// node scripts/patch-cable-restore.browser.mjs /path/to/playwright/index.mjs [app-url] [engine]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41738/", engine = "chromium"] = process.argv.slice(2);
assert(["chromium", "webkit"].includes(engine));
const engines = await import(playwright ?? "playwright");
const browser = await engines[engine].launch();

async function withHeldRestore(test) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 900 } });
  page.setDefaultTimeout(5000);
  try {
    await page.addInitScript(() => {
      const set = window.setTimeout.bind(window);
      const clear = window.clearTimeout.bind(window);
      const held = new Map();
      window.setTimeout = (callback, delay, ...args) => {
        if (delay !== 50) return set(callback, delay, ...args);
        const id = set(() => {}, 60_000);
        held.set(id, () => callback(...args));
        return id;
      };
      window.clearTimeout = (id) => {
        held.delete(id);
        clear(id);
      };
      window.releaseRestores = () => {
        for (const [id, callback] of held) {
          clear(id);
          callback();
        }
        held.clear();
      };

      const read = Reflect.get(File.prototype, "text");
      const { promise: heldRead, resolve: releaseRead } = Promise.withResolvers();
      File.prototype.text = async function () {
        if (this.name === "malformed.json") await heldRead;
        return await read.call(this);
      };
      window.releaseMalformedRead = releaseRead;
    });
    await page.goto(url);
    await page.getByRole("button", { name: "Connect modules", exact: true }).click();
    await importFile(
      page,
      "gate.json",
      JSON.stringify({
        name: "Accepted with Gate",
        modules: {
          reverb: { style: "Plate" },
          sequencer: {
            version: 2,
            bpm: 97,
            tracks: { "osc-1": { loopLength: 4, steps: [{ kind: "note", pitch: 60 }] } },
          },
        },
        connections: [
          { sourceId: "sequencer", sourceNode: "gate", destId: "osc-1", destInput: "gate" },
        ],
      }),
    );
    // Module settings apply now; BPM and the track only appear after the cable restore.
    await reverbStyle(page, "Plate").waitFor();
    assert.equal(await gate(page).count(), 0, "hold wiring after the patch's parameters change");
    assert.equal(await sequencer(page).count(), 0);
    await test(page);
  } finally {
    await page.close();
  }
}

const gate = (page) =>
  page.getByRole("button", {
    name: "Remove cable from Sequencer → Gate to osc-1 gate",
    exact: true,
  });
const status = (page, text) => page.getByRole("status").filter({ hasText: text });
const reverbStyle = (page, style) =>
  page.getByRole("combobox", { name: "Reverb Style", exact: true }).filter({ hasText: style });
const sequencer = (page) => page.getByRole("region", { name: "Sequencer", exact: true });
const bpm = (page) => sequencer(page).getByRole("spinbutton", { name: "BPM", exact: true });
const releaseRestores = (page) => page.evaluate(() => window.releaseRestores());

async function assertDefaultTempo(page) {
  assert.equal(await sequencer(page).count(), 0, "no track without a Sequencer cable");
  // A fresh cable reveals the tempo without loading another patch that could reset it.
  await page.getByRole("combobox", { name: "Source", exact: true }).click();
  await page.getByRole("option", { name: "sequencer → gate", exact: true }).click();
  await page.getByRole("combobox", { name: "Destination", exact: true }).click();
  await page.getByRole("option", { name: "osc-1 gate", exact: true }).click();
  await page.getByRole("button", { name: "Add Patch", exact: true }).click();
  assert.equal(await bpm(page).inputValue(), "120");
}

async function importFile(page, name, text) {
  await page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(text),
  });
}

try {
  for (const finishReadFirst of [true, false]) {
    await withHeldRestore(async (page) => {
      await importFile(page, "malformed.json", "{incomplete");
      await status(page, "Reading patch file").waitFor();
      const rejectFile = async () => {
        await page.evaluate(() => window.releaseMalformedRead());
        await status(page, "Could not import the patch file").waitFor();
      };
      if (finishReadFirst) await rejectFile();
      await releaseRestores(page);
      await gate(page).waitFor();
      if (!finishReadFirst) await rejectFile();
      assert(await gate(page).isVisible());
      assert.equal(await bpm(page).inputValue(), "97");
      const track = sequencer(page).getByRole("region", { name: "Oscillator 1", exact: true });
      assert.equal(
        await track.getByRole("combobox", { name: "Steps", exact: true }).textContent(),
        "4",
      );
      assert(await track.getByRole("button", { name: "Step 1: C4", exact: true }).isVisible());
      assert(await sequencer(page).getByRole("button", { name: "Play", exact: true }).isVisible());
      console.log(
        `PASS accepted Gate restore survives a ${finishReadFirst ? "rejected" : "pending"} import`,
      );
    });
  }

  await withHeldRestore(async (page) => {
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await page.getByRole("menuitem", { name: "Basic Patch", exact: true }).click();
    await reverbStyle(page, "Room").waitFor();
    await releaseRestores(page);
    await page
      .getByRole("button", { name: "Remove cable from amp to speaker input", exact: true })
      .waitFor();
    assert.equal(await gate(page).count(), 0);
    await assertDefaultTempo(page);
    console.log("PASS a newer accepted preset replaces the pending cable restore");
  });

  await withHeldRestore(async (page) => {
    await importFile(
      page,
      "empty.json",
      JSON.stringify({ name: "Empty legacy patch", modules: {}, connections: [] }),
    );
    await reverbStyle(page, "Room").waitFor();
    await releaseRestores(page);
    // Give React time to paint if a stale restore incorrectly added a cable.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await page.getByRole("button", { name: /^Remove cable from / }).count(), 0);
    await assertDefaultTempo(page);
    console.log("PASS an empty legacy load supersedes the pending cable and pattern restore");
  });
} finally {
  await browser.close();
}
