export const RING_MOD_ID = "ring-mod";
export const RING_MOD_NAME = "Ring Mod";
export const RING_MOD_INPUTS = { input: "Audio In", mod: "Mod In" };
export const RING_MOD_DEFAULTS = { frequency: 100, mix: 1 };

const SMOOTHING_SECONDS = 0.003;
const FADE_SECONDS = 10 * SMOOTHING_SECONDS;

function fade(param: AudioParam, target: number, now: number) {
  param.cancelScheduledValues(now);
  param.setTargetAtTime(target, now, SMOOTHING_SECONDS);
  param.setValueAtTime(target, now + FADE_SECONDS);
}

export function createRingMod({
  context,
  frequency,
  mix,
}: { context: BaseAudioContext } & typeof RING_MOD_DEFAULTS) {
  const input = context.createGain();
  const output = context.createGain();
  const dry = context.createGain();
  const wet = context.createGain();
  const product = context.createGain();
  const internal = context.createGain();
  const modInput = context.createGain();
  const sine = context.createOscillator();

  sine.type = "sine";
  sine.frequency.value = frequency;
  dry.gain.value = 1 - mix;
  wet.gain.value = mix;
  // AudioParam inputs are additive: zero the intrinsic gain for bipolar multiplication.
  product.gain.value = 0;
  sine.connect(internal).connect(product.gain);
  modInput.connect(product.gain);
  input.connect(product).connect(wet).connect(output);
  input.connect(dry).connect(output);

  // Starting scheduled sources can implicitly resume a real-time context in Chromium.
  let sineStarted = false;
  function startSineWhenReady() {
    if (!(context instanceof OfflineAudioContext) && context.state !== "running") return;
    context.removeEventListener("statechange", startSineWhenReady);
    sine.start();
    sineStarted = true;
  }
  context.addEventListener("statechange", startSineWhenReady);
  startSineWhenReady();

  const releases = new Set<() => void>();
  let activeModulators = 0;

  function connectModulator(source: AudioNode) {
    const cable = context.createGain();
    cable.gain.value = 0;
    source.connect(cable);
    cable.connect(modInput);

    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    let fadeEnd: number | undefined;
    function release() {
      releases.delete(release);
      clearTimeout(cleanupTimer);
      context.removeEventListener("statechange", checkCleanup);
      cable.disconnect();
      try {
        source.disconnect(cable);
      } catch (error) {
        // A source module may have already disconnected all its outputs on unmount.
        if (!(error instanceof DOMException && error.name === "InvalidAccessError")) throw error;
      }
    }
    function checkCleanup() {
      clearTimeout(cleanupTimer);
      if (fadeEnd === undefined) return;
      // Wall time only wakes the check. Suspended audio must finish the fade after resuming.
      const remaining = fadeEnd - context.currentTime;
      if (remaining <= 0 || context.state === "closed") release();
      else if (context.state === "running") {
        cleanupTimer = setTimeout(checkCleanup, Math.ceil(remaining * 1000));
      }
    }
    releases.add(release);

    const now = context.currentTime;
    fade(cable.gain, 1, now);
    if (activeModulators++ === 0) fade(internal.gain, 0, now);

    return () => {
      if (!releases.has(release) || fadeEnd !== undefined) return;
      const now = context.currentTime;
      if (--activeModulators === 0) fade(internal.gain, 1, now);
      fade(cable.gain, 0, now);
      fadeEnd = now + FADE_SECONDS;
      context.addEventListener("statechange", checkCleanup);
      checkCleanup();
    };
  }

  return {
    input,
    modInput,
    output,
    connectModulator,
    hasExternalModulator: () => activeModulators > 0,
    setFrequency: (hz: number) => sine.frequency.setTargetAtTime(hz, context.currentTime, 0.01),
    setMix(wetFraction: number) {
      const now = context.currentTime;
      fade(dry.gain, 1 - wetFraction, now);
      fade(wet.gain, wetFraction, now);
    },
    dispose() {
      for (const release of releases) release();
      activeModulators = 0;
      context.removeEventListener("statechange", startSineWhenReady);
      if (sineStarted) sine.stop();
      for (const node of [input, output, dry, wet, product, internal, modInput, sine]) {
        node.disconnect();
      }
    },
  };
}
