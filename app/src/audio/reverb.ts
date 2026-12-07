export const REVERB_ID = "reverb";
export const REVERB_NAME = "Reverb";
export const REVERB_INPUT = "Audio In";
export const REVERB_STYLES = ["Room", "Hall", "Plate"] as const;
type ReverbStyle = (typeof REVERB_STYLES)[number];

// Store decay in seconds, pre-delay in milliseconds, and mix/tone as fractions.
export const REVERB_CONTROLS = {
  decay: { label: "Decay", min: 0.1, max: 8, step: 0.1, initial: 1.5 },
  mix: { label: "Mix", min: 0, max: 1, step: 0.01, initial: 0.25 },
  preDelay: { label: "Pre-delay", min: 0, max: 200, step: 1, initial: 0 },
  tone: { label: "Tone", min: 0, max: 1, step: 0.01, initial: 0.5 },
};

type ControlId = keyof typeof REVERB_CONTROLS;
type ReverbSettings = { style: ReverbStyle } & Record<ControlId, number>;

export function isReverbStyle(value: unknown): value is ReverbStyle {
  return REVERB_STYLES.some((style) => style === value);
}

export function parseReverbSettings(input: Record<string, unknown>): ReverbSettings {
  function read(key: ControlId) {
    const value = input[key];
    const { min, max, initial } = REVERB_CONTROLS[key];
    return typeof value === "number" && Number.isFinite(value)
      ? Math.max(min, Math.min(max, value))
      : initial;
  }
  return {
    style: isReverbStyle(input.style) ? input.style : "Room",
    decay: read("decay"),
    mix: read("mix"),
    preDelay: read("preDelay"),
    tone: read("tone"),
  };
}

export const REVERB_DEFAULTS = parseReverbSettings({});

const CHARACTERS = {
  Room: {
    onset: 0.006,
    bloom: 0.008,
    colorHz: 2400,
    reflections: [0.009, 0.017, 0.029],
    seed: 1729,
  },
  Hall: {
    onset: 0.022,
    bloom: 0.055,
    colorHz: 3500,
    reflections: [0.037, 0.057, 0.071],
    seed: 6343,
  },
  Plate: {
    onset: 0.003,
    bloom: 0.017,
    colorHz: 11000,
    reflections: [],
    seed: 9113,
  },
} satisfies Record<
  ReverbStyle,
  {
    onset: number;
    bloom: number;
    colorHz: number;
    reflections: number[];
    seed: number;
  }
>;

type Response = Pick<ReverbSettings, "style" | "decay">;

function reflectionImpulse(context: BaseAudioContext, { style, decay }: Response) {
  const { onset, bloom, colorHz, reflections, seed } = CHARACTERS[style];
  const rate = context.sampleRate;
  const onsetFrame = Math.round(onset * rate);
  const bloomFrames = Math.round(bloom * rate);
  const decayFrames = Math.ceil(decay * rate);
  const buffer = context.createBuffer(2, onsetFrame + bloomFrames + decayFrames, rate);
  // The tail falls 60 dB over Decay seconds, with a short fade to zero at the end.
  const falloff = 0.001 ** (1 / decayFrames);
  const releaseFrames = Math.round(0.01 * rate);
  const color = -Math.expm1((-2 * Math.PI * colorHz) / rate);
  let random = seed;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    let noise = 0;
    let energy = 0;
    let tail = 1;
    for (let frame = onsetFrame; frame < samples.length; frame++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      noise += color * (random / 0x80000000 - 1 - noise);
      const age = frame - onsetFrame;
      const envelope = Math.min(1, age / bloomFrames, (samples.length - 1 - frame) / releaseFrames);
      const sample = noise * envelope * tail;
      samples[frame] = sample;
      energy += sample * sample;
      if (age >= bloomFrames) tail *= falloff;
    }
    // Keep wet headroom roughly independent of Decay. Early reflections retain their level.
    const gain = 0.28 / Math.sqrt(energy);
    for (let frame = onsetFrame; frame < samples.length; frame++) samples[frame] *= gain;
    reflections.forEach((time, index) => {
      const frame = Math.round((time + channel * 0.0017) * rate);
      samples[frame] += (style === "Room" ? 0.14 : 0.035) / (index + 1);
    });
  }
  return buffer;
}

// Track the scheduled ramp so retargeting holds the actual audio-time value,
// including on browsers without cancelAndHoldAtTime and across context pauses.
function ramp(param: AudioParam, initial: number, seconds: number) {
  param.value = initial;
  let from = initial;
  let target = initial;
  let start = 0;
  let end = 0;
  return (next: number, now: number) => {
    if (next === target) return;
    from = now >= end ? target : from + (target - from) * ((now - start) / (end - start));
    start = now;
    target = next;
    param.cancelScheduledValues(now);
    if (now === 0) {
      // No audio has rendered yet. Apply initial patch edits without a startup sweep.
      end = now;
      param.setValueAtTime(next, now);
      return;
    }
    end = now + seconds;
    param.setValueAtTime(from, now).linearRampToValueAtTime(next, end);
  };
}

export function createReverb(context: BaseAudioContext, initial: ReverbSettings) {
  const input = context.createGain();
  const output = context.createGain();
  const dry = context.createGain();
  const wet = context.createGain();
  const preDelay = context.createDelay(REVERB_CONTROLS.preDelay.max / 1000);
  const tone = context.createBiquadFilter();
  input.connect(dry).connect(output);
  input.connect(preDelay);
  tone.connect(wet).connect(output);
  tone.type = "lowpass";
  tone.Q.value = -3;

  function makeBranch(level: number) {
    const convolver = context.createConvolver();
    const gain = context.createGain();
    convolver.normalize = false;
    gain.gain.value = level;
    preDelay.connect(convolver).connect(gain).connect(tone);
    return {
      convolver,
      gain: gain.gain,
      dispose: () => {
        convolver.disconnect();
        gain.disconnect();
      },
    };
  }
  let active = makeBranch(1);
  let spare = makeBranch(0);
  let applied: Response = initial;
  let requested = applied;
  active.convolver.buffer = reflectionImpulse(context, applied);
  let fadeEnd = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function applyResponse() {
    clearTimeout(timer);
    timer = undefined;
    if (context.state === "closed") return;
    const remaining = fadeEnd - context.currentTime;
    if (remaining > 0) {
      // The spare is still fading out. Keep only the latest request and wait
      // for audio time, not wall time, before replacing its impulse response.
      if (context.state === "running")
        timer = setTimeout(applyResponse, Math.ceil(remaining * 1000));
      return;
    }
    if (requested.style === applied.style && requested.decay === applied.decay) {
      // Once the fade has rendered, keep only the audible convolution working.
      if (spare.convolver.buffer) spare.convolver.buffer = null;
      return;
    }
    const buffer = reflectionImpulse(context, requested);
    if (context.currentTime === 0 && context.state !== "running") {
      active.convolver.buffer = buffer;
    } else {
      spare.convolver.buffer = buffer;
      // Feed the new convolver silently before fading, so the Hall has time to bloom.
      const start = context.currentTime + 0.08;
      fadeEnd = start + 0.1;
      active.gain.setValueAtTime(1, start).linearRampToValueAtTime(0, fadeEnd);
      spare.gain.setValueAtTime(0, start).linearRampToValueAtTime(1, fadeEnd);
      [active, spare] = [spare, active];
      if (context.state === "running")
        timer = setTimeout(applyResponse, Math.ceil((fadeEnd - context.currentTime) * 1000));
    }
    applied = requested;
  }
  context.addEventListener("statechange", applyResponse);

  const cutoff = (value: number) => Math.min(context.sampleRate * 0.45, 550 * 32 ** value);
  const setDry = ramp(dry.gain, 1 - initial.mix, 0.02);
  const setWet = ramp(wet.gain, initial.mix, 0.02);
  const setTone = ramp(tone.frequency, cutoff(initial.tone), 0.03);
  const setPreDelay = ramp(preDelay.delayTime, initial.preDelay / 1000, 0.24);

  return {
    input,
    output,
    setSettings({ style, decay, mix, tone, preDelay }: ReverbSettings) {
      const now = context.currentTime;
      if (requested.style !== style || requested.decay !== decay) {
        requested = { style, decay };
        // Coalesce startup edits too, without starting the context or scheduling a fade at time zero.
        if (now === 0 && context.state !== "running") timer ??= setTimeout(applyResponse, 32);
        else applyResponse();
      }
      setDry(1 - mix, now);
      setWet(mix, now);
      setTone(cutoff(tone), now);
      setPreDelay(preDelay / 1000, now);
    },
    dispose() {
      clearTimeout(timer);
      context.removeEventListener("statechange", applyResponse);
      active.dispose();
      spare.dispose();
      for (const node of [input, output, dry, wet, preDelay, tone]) node.disconnect();
    },
  };
}
