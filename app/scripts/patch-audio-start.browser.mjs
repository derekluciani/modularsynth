// Run against the Vite dev server with Playwright Chromium installed (see README).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const [playwright, url = "http://127.0.0.1:5173/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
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
  const cdp = await page.context().newCDPSession(page);
  // Playwright's page.evaluate can grant user activation. Use CDP without it
  // to observe the context and to exercise a file change before any gesture.
  async function evaluate(expression) {
    const result = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      userGesture: false,
    });
    assert(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
    return result.result.value;
  }
  const snapshot = () => evaluate("window.patchAudioProbe()");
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
    await page.addInitScript(() => {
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
        return {
          state: master.context.state,
          time: master.context.currentTime,
          peak: Math.max(...data.map(Math.abs)),
          resumes,
          states,
          activated: navigator.userActivation.hasBeenActive,
          ready: Boolean(document.querySelector('input[type="file"]')),
          bpm: document.querySelector('.sequencer input[type="number"]')?.value,
        };
      };
    });
    await page.goto(url);
    const initial = await until((sample) => sample.ready, "App not ready");
    assert.equal(initial.activated, false, "The fresh page must not have a gesture");
    async function expectSilent(activated, message) {
      // Observe at least one audio buffer after cable restoration.
      await delay(100);
      const { state, time, peak, resumes, activated: hasBeenActive } = await snapshot();
      assert.deepEqual(
        { state, time, peak, resumes, hasBeenActive },
        { state: "suspended", time: initial.time, peak: 0, resumes: 0, hasBeenActive: activated },
        message,
      );
    }
    await expectSilent(false, "A fresh graph must not start itself");
    const audible = () =>
      until(
        (sample) => sample.state === "running" && sample.peak > 0.001,
        "Speaker is not playing",
      );
    await test({ page, evaluate, until, expectSilent, audible });
  } finally {
    await page.close();
  }
}

for (const policy of ["document-user-activation-required", "no-user-gesture-required"]) {
  const browser = await chromium.launch({ args: [`--autoplay-policy=${policy}`] });
  try {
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

      const patch = JSON.parse(melody);
      patch.modules.sequencer.bpm = 97;
      await page.locator('input[type="file"]').setInputFiles({
        name: "activated-import.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(patch)),
      });
      await until((sample) => sample.bpm === "97", "Second import did not restore the sequencer");
      await expectSilent(true, "Import must still be silent after a gesture");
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
      `PASS ${policy}: silent sequenced loads and imports, explicit Play/Start Audio/Hold Gate, and running load`,
    );
  } finally {
    await browser.close();
  }
}
