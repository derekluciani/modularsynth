// With the app running and Chromium installed by Playwright:
// node scripts/patch-cable-restore.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41738/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();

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
        modules: { sequencer: { bpm: 97 } },
        connections: [
          { sourceId: "sequencer", sourceNode: "gate", destId: "osc-1", destInput: "gate" },
        ],
      }),
    );
    await waitForBpm(page, "97");
    assert.equal(await gate(page).count(), 0, "hold wiring after the patch's parameters change");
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
const bpm = (page) => page.getByRole("spinbutton", { name: "BPM" });
const waitForBpm = (page, value) =>
  page.waitForFunction((value) => document.querySelector("#sequencer-bpm")?.value === value, value);
const releaseRestores = (page) => page.evaluate(() => window.releaseRestores());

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
      console.log(
        `PASS accepted Gate restore survives a ${finishReadFirst ? "rejected" : "pending"} import`,
      );
    });
  }

  await withHeldRestore(async (page) => {
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await page.getByRole("menuitem", { name: "Basic Patch", exact: true }).click();
    await waitForBpm(page, "120");
    await releaseRestores(page);
    await page
      .getByRole("button", { name: "Remove cable from amp to speaker input", exact: true })
      .waitFor();
    assert.equal(await gate(page).count(), 0);
    console.log("PASS a newer accepted preset replaces the pending cable restore");
  });

  await withHeldRestore(async (page) => {
    await importFile(
      page,
      "empty.json",
      JSON.stringify({ name: "Empty legacy patch", modules: {}, connections: [] }),
    );
    await waitForBpm(page, "120");
    await releaseRestores(page);
    // Give React time to paint if a stale restore incorrectly added a cable.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await page.getByRole("button", { name: /^Remove cable from / }).count(), 0);
    console.log(
      "PASS an empty legacy load supersedes the pending cable restore and resets the pattern",
    );
  });
} finally {
  await browser.close();
}
