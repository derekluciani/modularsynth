import { noteFrequency, parsePattern, REST, stepDuration, type Pattern } from "./sequencerPattern";

type SequencerAudio = {
  now: () => number;
  isRunning: () => boolean;
  resume: () => Promise<void>;
  cancelFrom: (time: number) => void;
  pitch: (frequency: number | null, time: number) => void;
  gate: (open: boolean, time: number) => void;
};

type TransportView =
  | { kind: "stopped"; needsAudio: boolean }
  | { kind: "playing"; playhead: number | null };

type PlannedStep = {
  index: number;
  start: number;
  end: number;
  gateEnd: number;
  frequency: number | null;
};

type Playback = {
  firstTime: number;
  played: PlannedStep | null;
  pending: PlannedStep[];
};

type Snapshot = { pattern: Pattern; transport: TransportView };
const LOOKAHEAD_SECONDS = 0.08;
const START_LEAD_SECONDS = 0.01;

export function createSequencerTransport(audio: SequencerAudio) {
  let snapshot: Snapshot = {
    pattern: parsePattern(undefined),
    transport: { kind: "stopped", needsAudio: false },
  };
  let playback: Playback | null = null;
  let lastFrequency: number | null = null;
  let commandRevision = 0;
  const listeners = new Set<() => void>();

  function publish(next: Snapshot) {
    const { transport: before } = snapshot;
    const { transport: after } = next;
    const sameView =
      before.kind === "stopped"
        ? after.kind === "stopped" && before.needsAudio === after.needsAudio
        : after.kind === "playing" && before.playhead === after.playhead;
    if (snapshot.pattern === next.pattern && sameView) return;
    snapshot = next;
    listeners.forEach((listener) => listener());
  }

  function commitPlayed(run: Playback, now: number) {
    while (run.pending[0] && run.pending[0].start <= now) {
      const step = run.pending.shift();
      if (!step) break;
      run.played = step;
      if (step.frequency !== null) lastFrequency = step.frequency;
    }
  }

  function schedule(run: Playback, pattern: Pattern, now: number) {
    let previous = run.pending.at(-1) ?? run.played;
    // After a stalled scheduler, don't dump missed transitions onto the same audio frame.
    let start = Math.max(previous?.end ?? run.firstTime, now);
    const duration = stepDuration(pattern);
    while (start <= now + LOOKAHEAD_SECONDS) {
      const nextIndex = previous ? previous.index + 1 : 0;
      const index = nextIndex >= pattern.loopLength ? 0 : nextIndex;
      const step = pattern.steps[index] ?? REST;
      const frequency = step.kind === "note" ? noteFrequency(step.pitch) : null;
      const end = start + duration;
      const gateEnd =
        pattern.gateLength === 100 ? end : start + duration * (pattern.gateLength / 100);
      if (frequency === null) {
        audio.gate(false, start);
      } else {
        audio.pitch(frequency, start);
        if (!previous || previous.frequency === null || previous.gateEnd < start)
          audio.gate(true, start);
        if (gateEnd < end) audio.gate(false, gateEnd);
      }
      previous = { index, start, end, gateEnd, frequency };
      run.pending.push(previous);
      start = end;
    }
  }

  function tick(pattern = snapshot.pattern) {
    if (!playback) return;
    const now = audio.now();
    commitPlayed(playback, now);
    schedule(playback, pattern, now);
    commitPlayed(playback, now);
    publish({ pattern, transport: { kind: "playing", playhead: playback.played?.index ?? null } });
  }

  function setPattern(pattern: Pattern) {
    if (!playback) {
      publish({ ...snapshot, pattern });
      return;
    }
    commitPlayed(playback, audio.now());
    const imminent = playback.pending[0];
    if (imminent) {
      // Keep the sounding step (including its scheduled gate-off), but replan unplayed steps.
      audio.cancelFrom(imminent.start);
      playback.pending = [];
    }
    tick(pattern);
  }

  function play() {
    if (playback) return;
    if (!audio.isRunning()) {
      publish({ ...snapshot, transport: { kind: "stopped", needsAudio: true } });
      return;
    }
    playback = { firstTime: audio.now() + START_LEAD_SECONDS, played: null, pending: [] };
    tick();
  }

  function halt(reset: boolean) {
    const now = audio.now();
    if (playback) commitPlayed(playback, now);
    playback = null;
    if (reset) lastFrequency = null;
    audio.cancelFrom(now);
    audio.pitch(lastFrequency, now);
    audio.gate(false, now);
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tick: () => tick(),
    setPattern,
    play,
    async playFromScreen() {
      if (playback) return;
      const revision = ++commandRevision;
      if (!audio.isRunning()) {
        try {
          await audio.resume();
        } catch {
          // Leave stopped with the same audio-enable prompt if resume was denied.
        }
      }
      if (revision === commandRevision) play();
    },
    stop: () => {
      commandRevision++;
      if (!playback) return;
      halt(false);
      publish({ ...snapshot, transport: { kind: "stopped", needsAudio: false } });
    },
    load: (value: unknown) => {
      commandRevision++;
      halt(true);
      publish({ pattern: parsePattern(value), transport: { kind: "stopped", needsAudio: false } });
    },
  };
}
