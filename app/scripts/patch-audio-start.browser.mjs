// Run against the production preview with Playwright Chromium or WebKit (see README).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const [playwright, url = "http://127.0.0.1:4173/", engine = "chromium"] = process.argv.slice(2);
assert(engine === "chromium" || engine === "webkit", "Choose chromium or webkit");
const { [engine]: browserType } = await import(playwright ?? "playwright");
const melody = await readFile(
  new URL("../src/data/presets/Melody + Drone.json", import.meta.url),
  "utf8",
);

const button = (page, name) => page.getByRole("button", { name, exact: true });
const cable = (page, route) => button(page, `Remove cable from ${route}`);
const play = (page) => button(page.getByRole("region", { name: "Sequencer" }), "Play");
async function load(page, name) {
  await button(page, "Load").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function checkSequencerCables(page) {
  await button(page, "Connect modules").click();
  await cable(page, "Sequencer → Pitch to osc-1 sequencePitch").waitFor();
  await cable(page, "Sequencer → Gate to osc-1 gate").waitFor();
  await button(page, "Close Connect modules").click();
  await play(page).waitFor();
}

async function withFreshPage(browser, test) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const cdp = engine === "chromium" ? await page.context().newCDPSession(page) : null;
  const initialState = cdp ? "suspended" : "interrupted";
  let webkitSample;
  // Playwright's page.evaluate can grant user activation. Use CDP without it
  // to observe the context and to exercise a file change before any gesture.
  async function evaluate(expression) {
    assert(cdp);
    const result = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      userGesture: false,
    });
    assert(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
    return result.result.value;
  }
  const snapshot = () => (cdp ? evaluate("window.patchAudioProbe()") : webkitSample);
  async function until(predicate, message) {
    const deadline = Date.now() + 6000;
    let sample;
    do {
      sample = await snapshot();
      if (sample && predicate(sample)) return sample;
      await delay(20);
    } while (Date.now() < deadline);
    assert.fail(`${message}: ${JSON.stringify(sample)}`);
  }
  try {
    // WebKit has no CDP. Read samples pushed from the page without evaluating with a gesture.
    if (!cdp) {
      page.on("console", (message) => {
        const prefix = "patch-audio-sample:";
        const text = message.text();
        if (text.startsWith(prefix)) webkitSample = JSON.parse(text.slice(prefix.length));
      });
    }
    await page.addInitScript((pushSamples) => {
      if (window !== window.top) return;
      const Context = window.AudioContext;
      let master;
      let resumes = 0;
      const states = [];
      window.AudioContext = class extends Context {
        resume() {
          resumes++;
          return super.resume();
        }
        createAnalyser() {
          const node = super.createAnalyser();
          if (!master || master.context.state === "closed") {
            master = node;
            this.addEventListener("statechange", () => {
              if (master === node) states.push(this.state);
            });
          }
          return node;
        }
      };
      window.patchAudioProbe = () => {
        if (!master || master.context.state === "closed") return null;
        const data = new Float32Array(master.fftSize);
        master.getFloatTimeDomainData(data);
        const spectrum = new Uint8Array(master.frequencyBinCount);
        master.getByteFrequencyData(spectrum);
        const canvas = document.querySelector("canvas");
        // A flat spectrum is a solid background; bars add color to this row of pixels.
        const row = canvas
          ?.getContext("2d")
          ?.getImageData(0, canvas.height - 4, canvas.width, 1).data;
        return {
          state: master.context.state,
          time: master.context.currentTime,
          peak: Math.max(...data.map(Math.abs)),
          fftPeak: Math.max(...spectrum),
          bars: row?.some((channel, i) => channel !== row[i % 4]) ?? false,
          resumes,
          states,
          activated: navigator.userActivation.hasBeenActive,
          ready: Boolean(document.querySelector('input[type="file"]')),
          bpm: document.querySelector('.sequencer input[type="number"]')?.value,
        };
      };
      if (pushSamples) {
        setInterval(
          () => console.debug(`patch-audio-sample:${JSON.stringify(window.patchAudioProbe())}`),
          50,
        );
      }
    }, !cdp);
    await page.goto(url);
    const initial = await until((sample) => sample.ready, "App not ready");
    assert.equal(initial.activated, false, "The fresh page must not have a gesture");
    if (!cdp) assert.equal(initial.time, 0, "The interrupted audio clock must not have started");
    async function expectSilent(active, message) {
      // Observe at least one audio buffer after cable restoration.
      await delay(100);
      const { state, time, peak, fftPeak, bars, resumes, activated } = await snapshot();
      assert.deepEqual(
        { state, time, peak, fftPeak, bars, resumes, activated },
        {
          state: initialState,
          time: initial.time,
          peak: 0,
          fftPeak: 0,
          bars: false,
          resumes: 0,
          activated: active,
        },
        message,
      );
    }
    await expectSilent(false, "A fresh graph must not start itself");
    const audible = () =>
      until(
        (sample) =>
          sample.state === "running" &&
          sample.time > initial.time &&
          sample.peak > 0.001 &&
          sample.fftPeak > 0 &&
          sample.bars,
        "Speaker is not playing or the spectrum is flat",
      );
    await test({ page, evaluate: cdp ? evaluate : null, until, expectSilent, audible });
  } finally {
    await page.close();
  }
}

const policies =
  engine === "chromium"
    ? ["document-user-activation-required", "no-user-gesture-required"]
    : [null];
for (const policy of policies) {
  const browser = await browserType.launch(policy ? { args: [`--autoplay-policy=${policy}`] } : {});
  try {
    await withFreshPage(browser, async ({ page, expectSilent, audible }) => {
      await load(page, "Basic Patch");
      await button(page, "Connect modules").click();
      await cable(page, "amp to speaker input").waitFor();
      await button(page, "Close Connect modules").click();
      await expectSilent(true, "Loading Basic Patch must leave the speaker and spectrum silent");
      const start = button(page, "Start Audio");
      assert(await start.isEnabled(), "Start Audio must be enabled before explicit playback");
      await start.click();
      assert.equal((await audible()).resumes, 1, "Start Audio must explicitly start Basic Patch");
      assert(
        await button(page, "Audio running").isDisabled(),
        "Cannot start audio again while running",
      );
    });

    await withFreshPage(browser, async ({ page, expectSilent, audible }) => {
      await load(page, "Melody + Drone");
      await checkSequencerCables(page);
      await expectSilent(true, "Selecting a sequenced preset must not start audio");
      await play(page).click();
      await page.locator('[aria-current="step"]').waitFor();
      const beforeLoad = await audible();
      assert.equal(beforeLoad.resumes, 1, "Play must explicitly start audio");

      await load(page, "Basic Patch");
      await button(page, "Connect modules").click();
      await cable(page, "amp to speaker input").waitFor();
      assert.equal(await cable(page, "Sequencer → Gate to osc-1 gate").count(), 0);
      const afterLoad = await audible();
      assert(afterLoad.time > beforeLoad.time, "Audio clock must keep advancing after a load");
      assert.equal(afterLoad.resumes, beforeLoad.resumes);
      assert.deepEqual(
        afterLoad.states,
        beforeLoad.states,
        "A running load must not suspend audio",
      );
    });

    await withFreshPage(browser, async ({ page, evaluate, until, expectSilent, audible }) => {
      if (evaluate) {
        await evaluate(`(() => {
          const input = document.querySelector('input[type="file"]');
          const files = new DataTransfer();
          files.items.add(new File([${JSON.stringify(melody)}], 'melody.json', { type: 'application/json' }));
          input.files = files.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await until((sample) => sample.bpm === "108", "Import did not restore the sequencer");
        await expectSilent(false, "Import must be silent without a gesture");
        await checkSequencerCables(page);
        await expectSilent(true, "Activation after import must not start audio");
      }

      // Playwright's setInputFiles grants activation in WebKit, so only
      // Chromium has the separate no-gesture import above.
      const patch = JSON.parse(melody);
      patch.modules.sequencer.bpm = 97;
      await page.locator('input[type="file"]').setInputFiles({
        name: "activated-import.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(patch)),
      });
      await until((sample) => sample.bpm === "97", "Import did not restore the sequencer");
      await checkSequencerCables(page);
      await expectSilent(true, "Import must be silent with activation");
      await button(page, "Start Audio").click();
      assert.equal((await audible()).resumes, 1, "Speaker Start Audio must explicitly start audio");
      assert(await play(page).isVisible(), "Start Audio must not start the sequencer");
    });

    await withFreshPage(browser, async ({ page, expectSilent, audible }) => {
      await load(page, "Basic Patch + ADSR");
      await button(page, "Connect modules").click();
      await cable(page, "Envelope → Envelope Out to Amp Envelope In").waitFor();
      await button(page, "Close Connect modules").click();
      await expectSilent(true, "Loading an envelope-controlled patch must not start audio");
      await button(page, "Hold Gate").focus();
      await page.keyboard.down("Space");
      assert.equal((await audible()).resumes, 1, "Hold Gate must explicitly start audio");
      await page.keyboard.up("Space");
    });
    console.log(
      `PASS ${policy ?? "WebKit interrupted startup"}: silent loads/imports, explicit Play/Start Audio/Hold Gate with speaker output and spectrum bars, and running load`,
    );
  } finally {
    await browser.close();
  }
}
