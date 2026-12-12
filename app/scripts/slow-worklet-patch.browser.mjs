// With the app running and Chromium installed by Playwright:
// node scripts/slow-worklet-patch.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41738/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch({
  args: ["--autoplay-policy=document-user-activation-required"],
});

async function withHeldWorklet(test, failure) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 900 } });
  page.setDefaultTimeout(5000);
  try {
    await page.addInitScript((failure) => {
      const addModule = Reflect.get(AudioWorklet.prototype, "addModule");
      const { promise: held, resolve: release } = Promise.withResolvers();
      AudioWorklet.prototype.addModule = async function (url, options) {
        if (url === "/processors/random-processor.js") {
          await held;
          if (failure === "script") throw new DOMException("Injected script failure", "AbortError");
          if (failure === "processor") {
            const source = await (await fetch(url)).text();
            const setup = "this.sampleHoldValue = 0;";
            if (!source.includes(setup)) throw new Error("Could not inject a constructor failure");
            // Keep the constructor in flight long enough for a premature ready state to commit.
            // The browser still delivers the real processorerror from the audio thread.
            const brokenSource = source.replace(
              setup,
              `
              const deadline = Date.now() + 350;
              while (Date.now() < deadline) {}
              throw new Error("Injected processor constructor failure");
            `,
            );
            const brokenUrl = URL.createObjectURL(
              new Blob([brokenSource], { type: "text/javascript" }),
            );
            try {
              return await addModule.call(this, brokenUrl, options);
            } finally {
              URL.revokeObjectURL(brokenUrl);
            }
          }
        }
        return await addModule.call(this, url, options);
      };
      window.releaseRandomWorklet = release;
      if (failure === "node") {
        window.AudioWorkletNode = class extends window.AudioWorkletNode {
          constructor(context, name, options) {
            if (name === "random-processor") throw new Error("Injected node construction failure");
            super(context, name, options);
          }
        };
      } else if (failure === "processor") {
        window.randomProcessorErrors = 0;
        window.AudioWorkletNode = class extends window.AudioWorkletNode {
          constructor(context, name, options) {
            super(context, name, options);
            if (name === "random-processor") {
              this.addEventListener("processorerror", () => window.randomProcessorErrors++);
            }
          }
        };
      }
    }, failure);
    await test(page, () => page.evaluate(() => window.releaseRandomWorklet()));
  } finally {
    await page.close();
  }
}

const cable = (page, route) =>
  page.getByRole("button", { name: `Remove cable from ${route}`, exact: true });
const randomPitch = (page) => cable(page, "random to osc-1 pitch");
const sequenceGate = (page) => cable(page, "Sequencer → Gate to osc-1 gate");
const sequencer = (page) => page.getByRole("region", { name: "Sequencer", exact: true });
const play = (page) => sequencer(page).getByRole("button", { name: "Play", exact: true });
const stop = (page) => sequencer(page).getByRole("button", { name: "Stop", exact: true });
const steps = (page) =>
  sequencer(page)
    .getByRole("region", { name: "Oscillator 1", exact: true })
    .getByRole("combobox", { name: "Steps", exact: true });
const playhead = (page) => sequencer(page).locator('[aria-current="step"]');
const waiting = (page) =>
  page.getByRole("status").filter({ hasText: "Waiting to load “On The Run”" });
const randomCard = (page) => page.locator('[data-slot="card"]').filter({ hasText: /^Random/ });
const randomValue = (page, value) => randomCard(page).getByText(value, { exact: true });

async function load(page, name) {
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function importPatch(page, patch, filename = "test-patch.json") {
  await page.locator('input[type="file"]').setInputFiles({
    name: filename,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(patch)),
  });
}

const openPatchBay = (page) =>
  page.getByRole("button", { name: "Connect modules", exact: true }).click();

async function assertStoppedWithoutTracks(page) {
  assert.equal(await sequencer(page).count(), 0, "the legacy preset has no Sequencer tracks");
  // Reattach a track to inspect the transport and defaults without loading another patch.
  await page.getByRole("combobox", { name: "Source", exact: true }).click();
  await page.getByRole("option", { name: "sequencer → gate", exact: true }).click();
  await page.getByRole("combobox", { name: "Destination", exact: true }).click();
  await page.getByRole("option", { name: "osc-1 gate", exact: true }).click();
  await page.getByRole("button", { name: "Add Patch", exact: true }).click();
  await sequenceGate(page).waitFor();
  assert.equal(await steps(page).textContent(), "16");
  assert(await play(page).isVisible());
  assert.equal(await playhead(page).count(), 0);
}

async function waitForRandomRegistration(page) {
  await page.getByRole("combobox", { name: "Source", exact: true }).click();
  await page.getByRole("option", { name: "random", exact: true }).waitFor();
  await page.keyboard.press("Escape");
}

try {
  const startup = await browser.newPage();
  startup.setDefaultTimeout(5000);
  await startup.addInitScript(() => {
    const create = Reflect.get(AudioContext.prototype, "createAnalyser");
    AudioContext.prototype.createAnalyser = function () {
      window.startupContext = this;
      return create.call(this);
    };
  });
  await startup.goto(url);
  await randomValue(startup, "0.10 Hz").waitFor();
  await randomCard(startup)
    .getByText("Processor loading…", { exact: true })
    .waitFor({ state: "hidden" });
  assert.equal(await startup.evaluate(() => window.startupContext.state), "suspended");
  await openPatchBay(startup);
  await waitForRandomRegistration(startup);
  await startup.close();
  console.log("PASS normal startup registers Random without requiring audio playback");

  await withHeldWorklet(async (page, release) => {
    await page.goto(url);
    await randomCard(page).getByText("Processor loading…", { exact: true }).waitFor();
    await load(page, "Melody + Drone");
    await openPatchBay(page);
    await sequenceGate(page).waitFor();
    await play(page).click();
    await playhead(page).waitFor();

    await load(page, "On The Run");
    await waiting(page).waitFor();
    assert(await sequenceGate(page).isVisible(), "pending load must preserve the current wiring");
    assert.equal(await steps(page).textContent(), "8", "pending load must preserve the pattern");
    assert(await stop(page).isVisible());
    assert(await playhead(page).isVisible());
    assert.equal(await randomPitch(page).count(), 0);
    await randomValue(page, "0.10 Hz").waitFor();

    await release();
    await randomPitch(page).waitFor();
    await randomValue(page, "0.28 Hz").waitFor();
    await randomValue(page, "14").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Remove cable from / }).count(), 9);
    assert.equal(await sequenceGate(page).count(), 0);
    assert.equal(await waiting(page).count(), 0);
    await assertStoppedWithoutTracks(page);
    console.log(
      "PASS delayed Random registration restores On The Run state and its real pitch cable",
    );
  });

  await withHeldWorklet(async (page, release) => {
    await page.goto(url);
    await load(page, "On The Run");
    await waiting(page).waitFor();
    const connection = (sourceId, sourceNode, destId, destInput) => ({
      sourceId,
      sourceNode,
      destId,
      destInput,
    });
    await importPatch(page, {
      name: "Newer patch with unknown modules and invalid ports",
      modules: {
        sequencer: { version: 2 }, // Exercise port validation, not legacy cable filtering.
        random: { rate: 1.7, level: 2.5 },
        constructor: {},
        "not-installed": {},
      },
      connections: [
        connection("sequencer", "gate", "osc-1", "gate"),
        connection("constructor", "output", "random", "rate"),
        connection("random", "output", "not-installed", "pitch"),
        connection("random", "wrong-output", "osc-1", "pitch"),
        connection("random", "output", "osc-1", "nonexistent"),
        connection("random", "output", "osc-1", "sequencePitch"),
        connection("sequencer", "gate", "random", "rate"),
      ],
    });
    await openPatchBay(page);
    await sequenceGate(page).waitFor();
    await randomValue(page, "1.70 Hz").waitFor();
    assert.equal(await waiting(page).count(), 0);

    await release();
    await waitForRandomRegistration(page);
    assert(await sequenceGate(page).isVisible());
    assert(await randomValue(page, "1.70 Hz").isVisible(), "older Random state must not replay");
    assert.equal(await page.getByRole("button", { name: /^Remove cable from / }).count(), 1);
    console.log("PASS newer import wins; unknown modules and invalid cables don't wait for Random");
  });

  await withHeldWorklet(async (page, release) => {
    await page.addInitScript(() => {
      const read = Reflect.get(File.prototype, "text");
      const { promise: held, resolve: release } = Promise.withResolvers();
      const { promise: readComplete, resolve: didRead } = Promise.withResolvers();
      File.prototype.text = async function () {
        const content = await read.call(this);
        if (this.name === "held.json") {
          didRead();
          await held;
        }
        return content;
      };
      window.releasePatchFile = async () => {
        await readComplete;
        release();
      };
    });
    await page.goto(url);
    await load(page, "On The Run");
    await waiting(page).waitFor();
    await importPatch(
      page,
      { name: "Older file", modules: { random: { rate: 7 } }, connections: [] },
      "held.json",
    );
    await page.getByRole("status").filter({ hasText: "Reading patch file" }).waitFor();

    await release();
    await openPatchBay(page);
    await waitForRandomRegistration(page);
    assert.equal(
      await randomPitch(page).count(),
      0,
      "file selection immediately supersedes the pending preset",
    );
    assert(await randomValue(page, "0.10 Hz").isVisible());
    await load(page, "Melody + Drone");
    await sequenceGate(page).waitFor();
    await page.evaluate(async () => {
      await window.releasePatchFile();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert(
      await sequenceGate(page).isVisible(),
      "an older file read must not replace newer wiring",
    );
    assert.equal(await steps(page).textContent(), "8");
    assert(await play(page).isVisible());
    assert(await randomValue(page, "0.10 Hz").isVisible());
    console.log(
      "PASS explicit selections supersede both pending registration and a held file read",
    );
  });

  for (const failure of ["script", "node", "processor"]) {
    await withHeldWorklet(async (page, release) => {
      await page.goto(url);
      await load(page, "Melody + Drone");
      await openPatchBay(page);
      await sequenceGate(page).waitFor();
      await play(page).click();
      await playhead(page).waitFor();
      await load(page, "On The Run");
      await waiting(page).waitFor();
      await release();
      if (failure === "processor") {
        await page.waitForFunction(() => window.randomProcessorErrors === 1);
        assert(
          await sequenceGate(page).isVisible(),
          "native constructor failure must not replace the graph",
        );
      }
      await page
        .getByRole("status")
        .filter({ hasText: "Could not load “On The Run”: Random audio is unavailable" })
        .waitFor();
      assert(await sequenceGate(page).isVisible(), "failure must keep the previous graph");
      assert.equal(await steps(page).textContent(), "8");
      assert(await stop(page).isVisible());
      assert(await playhead(page).isVisible());
      assert.equal(await randomPitch(page).count(), 0);
      assert(await randomValue(page, "0.10 Hz").isVisible());
      const unavailable = randomCard(page).getByText(
        "Random audio is unavailable. Reload to retry.",
      );
      await unavailable.waitFor();

      await load(page, "Basic Patch");
      await cable(page, "amp to speaker input").waitFor();
      assert.equal(await sequenceGate(page).count(), 0);
      assert.equal(await page.getByRole("status").filter({ hasText: "Could not load" }).count(), 0);
      assert(
        await unavailable.isVisible(),
        "loading another preset must not hide the Random failure",
      );
      await assertStoppedWithoutTracks(page);
      console.log(
        `PASS Random ${failure} failure rejects dependent patch without blocking another preset`,
      );
    }, failure);
  }
} finally {
  await browser.close();
}
