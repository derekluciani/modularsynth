// Run against the production preview with Playwright Chromium or WebKit (see README).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const [playwright, url = "http://127.0.0.1:4173/", engine = "chromium"] = process.argv.slice(2);
assert(engine === "chromium" || engine === "webkit", "Choose chromium or webkit");
const { [engine]: browserType } = await import(playwright ?? "playwright");
const readPreset = (name) =>
  readFile(new URL(`../src/data/presets/${name}.json`, import.meta.url), "utf8");
const melody = await readPreset("Melody + Drone");
const basic = JSON.parse(await readPreset("Basic Patch"));
const mutedBasic = {
  ...basic,
  name: "Dormant mute regression",
  modules: { ...basic.modules, speaker: { ...basic.modules.speaker, isMuted: true } },
};
const adsr = {
  ...basic,
  modules: { ...basic.modules, adsr: { attack: 0.01, decay: 0.1, sustain: 0.7, release: 0.2 } },
  connections: [
    ...basic.connections,
    { sourceId: "adsr", sourceNode: "envelopeOut", destId: "amp", destInput: "envelopeIn" },
  ],
};

const button = (page, name) => page.getByRole("button", { name, exact: true });
const cable = (page, route) => button(page, `Remove cable from ${route}`);
const play = (page) => button(page.getByRole("region", { name: "Sequencer" }), "Play");
const startAudio = (page) => button(page, "Start Audio");
async function checkNoPlaybackStatus(page) {
  await startAudio(page).waitFor({ state: "detached" });
  assert.equal(await page.getByText("Audio running", { exact: true }).count(), 0);
}
async function load(page, name) {
  await button(page, "Load").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function checkCables(page, ...routes) {
  await button(page, "Connect modules").click();
  for (const route of routes) await cable(page, route).waitFor();
  await button(page, "Close Connect modules").click();
}
async function checkSequencerCables(page) {
  await checkCables(
    page,
    "Sequencer → Pitch to osc-1 sequencePitch",
    "Sequencer → Gate to osc-1 gate",
    "osc-2 to filter-1 input",
    "amp to speaker input",
  );
  assert(await play(page).isVisible(), "Loading a patch must leave the transport stopped");
  assert.equal(await page.locator('[aria-current="step"]').count(), 0);
}
const importPatch = (page, patch) =>
  page.locator('input[type="file"]').setInputFiles({
    name: "test-patch.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(patch)),
  });

async function withFreshPage(browser, test, { savedPreset, randomWorklet } = {}) {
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
    await page.addInitScript(
      ({ pushSamples, savedPreset, randomWorklet }) => {
        if (window !== window.top) return;
        if (savedPreset) localStorage.setItem("synth_presets", JSON.stringify([savedPreset]));
        if (randomWorklet) {
          const addModule = Reflect.get(AudioWorklet.prototype, "addModule");
          const { promise, resolve } = Promise.withResolvers();
          window.releaseRandomWorklet = resolve;
          AudioWorklet.prototype.addModule = async function (url, options) {
            if (url === "/processors/random-processor.js") {
              await promise;
              if (randomWorklet === "fail") throw new Error("Injected Random worklet failure");
            }
            return addModule.call(this, url, options);
          };
        }
        const Context = window.AudioContext;
        let master;
        let peakSinceStart = 0;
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
        const waveform = new Float32Array(2048);
        const readPeak = () => {
          master.getFloatTimeDomainData(waveform);
          let peak = 0;
          for (const sample of waveform) peak = Math.max(peak, Math.abs(sample));
          peakSinceStart = Math.max(peakSinceStart, peak);
          return peak;
        };
        // Keep the maximum over overlapping analyser windows, including the first
        // frames after resume, rather than polling only after the new patch is wired.
        if (savedPreset || randomWorklet) {
          const capturePeak = () => {
            if (master && master.context.state !== "closed") readPeak();
            requestAnimationFrame(capturePeak);
          };
          requestAnimationFrame(capturePeak);
        }
        window.patchAudioProbe = () => {
          if (!master || master.context.state === "closed") return null;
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
            peak: readPeak(),
            peakSinceStart,
            fftPeak: Math.max(...spectrum),
            bars: row?.some((channel, i) => channel !== row[i % 4]) ?? false,
            resumes,
            states,
            activated: navigator.userActivation.hasBeenActive,
            ready: Boolean(document.querySelector('input[type="file"]')),
            startEnabled: [...document.querySelectorAll("button")].some(
              (button) => button.textContent === "Start Audio" && !button.disabled,
            ),
            bpm: document.querySelector('.sequencer input[type="number"]')?.value,
          };
        };
        if (pushSamples) {
          setInterval(
            () => console.debug(`patch-audio-sample:${JSON.stringify(window.patchAudioProbe())}`),
            50,
          );
        }
      },
      { pushSamples: !cdp, savedPreset, randomWorklet },
    );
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
    assert(initial.startEnabled, `Start Audio must be actionable in ${initialState}`);
    async function audible() {
      const sample = await until(
        (sample) =>
          sample.state === "running" &&
          sample.time > initial.time &&
          sample.peak > 0.001 &&
          sample.fftPeak > 0 &&
          sample.bars,
        "Speaker is not playing or the spectrum is flat",
      );
      await checkNoPlaybackStatus(page);
      return sample;
    }
    const runningSilent = (message) =>
      until(
        (sample) =>
          sample.state === "running" && sample.peak < 1e-5 && sample.fftPeak === 0 && !sample.bars,
        message,
      );
    await test({
      page,
      releaseRandom: () =>
        cdp
          ? evaluate("window.releaseRandomWorklet()")
          : page.evaluate(() => window.releaseRandomWorklet()),
      evaluate: cdp ? evaluate : null,
      until,
      expectSilent,
      audible,
      runningSilent,
    });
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
      await button(page, "Load").click();
      const basicItem = page.getByRole("menuitem", { name: "Basic Patch", exact: true });
      await basicItem.waitFor();
      await expectSilent(true, "Opening Load must not enable audio");
      await basicItem.click();
      const { peak, fftPeak, resumes } = await audible();
      assert.equal(resumes, 1, "Selecting Basic Patch must enable audio without Start Audio");
      await checkCables(
        page,
        "osc-1 to filter-1 input",
        "filter-1 to amp input",
        "amp to speaker input",
      );
      console.log(
        `PASS ${policy ?? "WebKit interrupted startup"}: Basic Patch selection alone (speaker peak ${peak.toFixed(4)}, FFT peak ${fftPeak}, painted bars)`,
      );
    });

    await withFreshPage(browser, async ({ page, expectSilent, audible, runningSilent }) => {
      await importPatch(page, basic);
      await checkCables(page, "amp to speaker input");
      await page
        .getByRole("slider", { name: "Audio Out Master Volume", exact: true })
        .press("ArrowRight");
      await expectSilent(true, "Settings edits must not enable audio on the imported route");
      await button(page, "Save").click();
      const save = page.getByRole("dialog", { name: "Save Patch" });
      await save.getByRole("textbox", { name: "Patch Name" }).fill("Saved Basic");
      await button(save, "Save").click();
      await save.waitFor({ state: "hidden" });
      await expectSilent(true, "Saving must not enable audio");

      await button(page, "Load").press("ArrowDown");
      await page.keyboard.press("s");
      await page
        .getByRole("menuitem", { name: "Saved Basic", exact: true })
        .and(page.locator(":focus"))
        .waitFor();
      await expectSilent(true, "Focusing a saved preset must not enable audio");
      await page.keyboard.press("Enter");
      assert.equal(
        (await audible()).resumes,
        1,
        "Selecting a saved preset by keyboard must enable audio",
      );

      await importPatch(page, {
        ...basic,
        modules: { ...basic.modules, speaker: { ...basic.modules.speaker, isMuted: true } },
      });
      await runningSilent("The imported mute must silence speaker output");
      await button(page, "Save").click();
      await save.getByRole("textbox", { name: "Patch Name" }).fill("Muted Basic");
      await button(save, "Save").click();
      await load(page, "Saved Basic");
      await audible();
      await load(page, "Muted Basic");
      await checkCables(page, "amp to speaker input");
      await runningSilent("Selecting a preset must respect its saved speaker mute");
    });

    await withFreshPage(
      browser,
      async ({ page, expectSilent, until, audible }) => {
        await importPatch(page, basic);
        await checkCables(page, "amp to speaker input");
        await expectSilent(true, "The unmuted imported Basic Patch must remain dormant");
        await load(page, mutedBasic.name);
        await checkCables(page, "amp to speaker input");
        const sample = await until(
          ({ state, time }) => state === "running" && time > 0.2,
          "Selecting the muted preset must still start the audio clock",
        );
        assert.equal(sample.resumes, 1);
        assert(
          sample.peakSinceStart < 1e-5,
          `Muted preset leaked startup audio: ${sample.peakSinceStart}`,
        );
        await load(page, "Basic Patch");
        await audible();
        console.log(`PASS muted preset startup peak ${sample.peakSinceStart} and later playback`);
      },
      { savedPreset: mutedBasic },
    );

    for (const randomWorklet of ["hold", "fail", "supersede"]) {
      await withFreshPage(
        browser,
        async ({ page, expectSilent, until, releaseRandom, audible }) => {
          await importPatch(page, basic);
          await checkCables(page, "filter-1 to amp input", "amp to speaker input");
          await expectSilent(true, "The unmuted imported Basic Patch must remain dormant");
          await load(page, "On The Run");
          await page
            .getByRole("status")
            .filter({ hasText: "Waiting to load “On The Run”" })
            .waitFor();
          await checkCables(page, "filter-1 to amp input", "amp to speaker input");
          const sample = await until(
            ({ state, time }) => state === "running" && time > 0.25,
            "Preset selection must resume audio before Random is available",
          );
          assert.equal(sample.resumes, 1);
          assert(
            sample.peakSinceStart < 1e-5,
            `Pending preset leaked startup audio: ${sample.peakSinceStart}`,
          );
          if (randomWorklet === "supersede") {
            await importPatch(page, adsr);
            await checkCables(page, "Envelope → Envelope Out to Amp Envelope In");
            await releaseRandom();
            await page
              .getByText("Processor loading…", { exact: true })
              .waitFor({ state: "hidden" });
            const superseded = await until(
              ({ time }) => time > sample.time + 0.2,
              "Audio clock must keep advancing after supersession",
            );
            assert(superseded.peakSinceStart < 1e-5, "Supersession leaked the dormant patch");
            await button(page, "Hold Gate").focus();
            await page.keyboard.down("Space");
            assert.equal((await audible()).resumes, 1, "The superseding patch must be playable");
            await page.keyboard.up("Space");
            console.log(
              `PASS pending preset superseded by an imported gated patch (peak ${superseded.peakSinceStart})`,
            );
            return;
          }
          await releaseRandom();
          if (randomWorklet === "fail") {
            await page
              .getByRole("status")
              .filter({ hasText: "Could not load “On The Run”" })
              .waitFor();
            await checkCables(page, "filter-1 to amp input", "amp to speaker input");
          } else {
            await checkCables(page, "random to osc-1 pitch", "delay to amp input");
          }
          assert.equal((await audible()).resumes, 1, "Output must recover without another gesture");
          console.log(
            `PASS pending preset startup peak ${sample.peakSinceStart}, Random ${randomWorklet} recovery`,
          );
        },
        { randomWorklet },
      );
    }

    await withFreshPage(
      browser,
      async ({ page, audible, until, releaseRandom }) => {
        await load(page, "Basic Patch");
        const before = await audible();
        await load(page, "On The Run");
        await page
          .getByRole("status")
          .filter({ hasText: "Waiting to load “On The Run”" })
          .waitFor();
        const waiting = await until(
          ({ time }) => time > before.time + 0.25,
          "Audio clock did not advance while waiting for Random",
        );
        assert.equal(waiting.resumes, before.resumes);
        assert.deepEqual(waiting.states, before.states);
        assert(waiting.peak > 0.001, "Waiting must not mute an already running patch");
        await releaseRandom();
        await checkCables(page, "random to osc-1 pitch", "delay to amp input");
        await audible();
        console.log("PASS already-running audio continues during a pending load");
      },
      { randomWorklet: "hold" },
    );

    await withFreshPage(browser, async ({ page, audible }) => {
      await load(page, "Melody + Drone");
      await checkSequencerCables(page);
      const drone = await audible();
      assert.equal(drone.resumes, 1, "Preset selection must enable the drone before Play");
      await play(page).click();
      await page.locator('[aria-current="step"]').waitFor();
      const beforeLoad = await audible();
      assert.equal(beforeLoad.resumes, drone.resumes, "Play must not resume already-running audio");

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
      await importPatch(page, patch);
      await until((sample) => sample.bpm === "97", "Import did not restore the sequencer");
      await checkSequencerCables(page);
      await expectSilent(true, "Import must be silent with activation");
      await startAudio(page).click();
      assert.equal((await audible()).resumes, 1, "Speaker Start Audio must explicitly start audio");
      assert(await play(page).isVisible(), "Start Audio must not start the sequencer");
    });

    await withFreshPage(browser, async ({ page, audible, runningSilent }) => {
      await load(page, "Basic Patch + ADSR");
      await checkCables(page, "Envelope → Envelope Out to Amp Envelope In");
      assert.equal(
        (await runningSilent("The envelope must stay closed before Hold Gate")).resumes,
        1,
      );
      await button(page, "Hold Gate").focus();
      await page.keyboard.down("Space");
      await audible();
      await page.keyboard.up("Space");
      await runningSilent("The envelope must close after releasing Hold Gate");
    });

    await withFreshPage(browser, async ({ page, expectSilent, audible }) => {
      await importPatch(page, JSON.parse(melody));
      await checkSequencerCables(page);
      await expectSilent(true, "Import must not start playback before Play");
      await play(page).click();
      await page.locator('[aria-current="step"]').waitFor();
      assert.equal((await audible()).resumes, 1, "Play must still explicitly enable audio");
    });

    await withFreshPage(browser, async ({ page, expectSilent, audible }) => {
      await importPatch(page, adsr);
      await checkCables(page, "Envelope → Envelope Out to Amp Envelope In");
      await expectSilent(true, "Import must not start playback before Hold Gate");
      await button(page, "Hold Gate").focus();
      await page.keyboard.down("Space");
      assert.equal((await audible()).resumes, 1, "Hold Gate must still explicitly enable audio");
      await page.keyboard.up("Space");
    });
    console.log(
      `PASS ${policy ?? "WebKit interrupted startup"}: saved preset keyboard choice and mute, drone without transport, closed envelope, passive import/settings/save, and Start Audio/Play/Hold Gate`,
    );
  } finally {
    await browser.close();
  }
}
