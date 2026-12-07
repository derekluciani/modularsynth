import type { EnvelopeGateIn, GateWindow } from "./adsr";
import {
  noteFrequency,
  OSCILLATOR_IDS,
  parseBpm,
  parsePattern,
  RATE_BEATS,
  readSequencePatch,
  type OscillatorId,
  type Pattern,
} from "./sequencerPattern";

export type TrackAudio = {
  cancelFrom: (time: number) => void;
  pitch: (frequency: number | null, time: number) => void;
  gate: (open: boolean, time: number) => void;
  suppress: (suppressed: boolean) => void;
};

type AudioClock = {
  now: () => number;
  isRunning: () => boolean;
  resume: () => Promise<void>;
};

type TransportView = { kind: "stopped"; needsAudio: boolean } | { kind: "playing" };

export type TrackView = {
  id: OscillatorId;
  pattern: Pattern;
  playhead: number | null;
  solo: boolean;
};

type PlannedStep = {
  index: number;
  start: number;
  end: number;
  gateEnd: number;
  frequency: number | null;
};

type TrackRun = {
  firstBeat: number;
  played: PlannedStep | null;
  pending: PlannedStep[];
};

type Track = {
  audio: TrackAudio | null;
  pattern: Pattern;
  run: TrackRun | null;
  lastFrequency: number | null;
};

type Bpm = ReturnType<typeof parseBpm>;
type Snapshot = { bpm: Bpm; tracks: readonly TrackView[]; transport: TransportView };
const LOOKAHEAD_SECONDS = 0.08;
const START_LEAD_SECONDS = 0.01;
const newRun = (firstBeat: number): TrackRun => ({ firstBeat, played: null, pending: [] });

export function createSequencerTransport(clock: AudioClock) {
  let transport: TransportView = { kind: "stopped", needsAudio: false };
  let bpm = parseBpm(undefined);
  let snapshot: Snapshot = { bpm, tracks: [], transport };
  const tracks = new Map<OscillatorId, Track>();
  const gateDestinations = new Map<EnvelopeGateIn, Set<OscillatorId>>();
  let solo: OscillatorId | null = null;
  let beatAnchor = { time: 0, beat: 0 };
  let commandRevision = 0;
  const listeners = new Set<() => void>();
  const timeAtBeat = (beat: number) => beatAnchor.time + ((beat - beatAnchor.beat) * 60) / bpm;
  const beatAtTime = (time: number) => beatAnchor.beat + ((time - beatAnchor.time) * bpm) / 60;
  const isSuppressed = (id: OscillatorId, track: Track) =>
    solo === null ? track.pattern.muted : solo !== id;

  function publish() {
    const views = OSCILLATOR_IDS.flatMap((id): TrackView[] => {
      const track = tracks.get(id);
      return track
        ? [
            {
              id,
              pattern: track.pattern,
              solo: solo === id,
              playhead: isSuppressed(id, track) ? null : (track.run?.played?.index ?? null),
            },
          ]
        : [];
    });
    if (
      snapshot.bpm === bpm &&
      snapshot.transport === transport &&
      snapshot.tracks.length === views.length &&
      views.every((view, index) => {
        const before = snapshot.tracks[index];
        return (
          before.id === view.id &&
          before.pattern === view.pattern &&
          before.solo === view.solo &&
          before.playhead === view.playhead
        );
      })
    )
      return;
    snapshot = { bpm, tracks: views, transport };
    listeners.forEach((listener) => listener());
  }

  function commitPlayed(track: Track, now: number) {
    const run = track.run;
    if (!run) return;
    while (run.pending[0] && timeAtBeat(run.pending[0].start) <= now) {
      const step = run.pending.shift();
      if (!step) break;
      run.played = step;
      if (step.frequency !== null) track.lastFrequency = step.frequency;
    }
  }

  function schedule(track: Track, now: number) {
    const { run, pattern, audio } = track;
    if (!run) return;
    const previous = run.pending.at(-1) ?? run.played;
    const duration = RATE_BEATS[pattern.rate];
    let start = previous?.end ?? run.firstBeat;
    const next = (previous?.index ?? -1) + 1;
    let index = next >= pattern.loopLength ? 0 : next;
    const frequencyAt = (stepIndex: number) => {
      const step = pattern.steps[stepIndex];
      return step?.kind === "note" ? noteFrequency(step.pitch) : null;
    };

    // When timers stall, skip elapsed steps without moving the track off the shared beat grid.
    const skipped = Math.max(0, Math.floor((beatAtTime(now) - start) / duration));
    if (skipped > 0) {
      for (let back = 1; back <= Math.min(skipped, pattern.loopLength); back++) {
        const frequency = frequencyAt((index + skipped - back) % pattern.loopLength);
        if (frequency === null) continue;
        track.lastFrequency = frequency;
        audio?.pitch(frequency, now);
        break;
      }
      start += skipped * duration;
      index = (index + skipped) % pattern.loopLength;
    }

    while (timeAtBeat(start) <= now + LOOKAHEAD_SECONDS) {
      const frequency = frequencyAt(index);
      const end = start + duration;
      const gateEnd = start + duration * (pattern.gateLength / 100);
      const at = Math.max(timeAtBeat(start), now);
      const off = timeAtBeat(gateEnd);
      if (frequency !== null) audio?.pitch(frequency, at);
      audio?.gate(frequency !== null && at < off, at);
      if (frequency !== null && at < off) audio?.gate(false, off);
      run.pending.push({ index, start, end, gateEnd, frequency });
      start = end;
      index = (index + 1) % pattern.loopLength;
    }
  }

  function planEnvelopeGates(destination: EnvelopeGateIn, ids: Set<OscillatorId>, now: number) {
    const windows: GateWindow[] = [];
    for (const id of ids) {
      const track = tracks.get(id);
      if (!track?.run || isSuppressed(id, track)) continue;
      const { played, pending } = track.run;
      for (const step of played ? [played, ...pending] : pending) {
        const end = timeAtBeat(step.gateEnd);
        if (step.frequency !== null && end > now)
          windows.push({ start: timeAtBeat(step.start), end });
      }
    }
    destination.planGates(windows, now);
  }

  function tick(now = clock.now()) {
    if (transport.kind !== "playing") return;
    for (const track of tracks.values()) {
      commitPlayed(track, now);
      schedule(track, now);
      commitPlayed(track, now);
    }
    // Submit the entire batch before planning any shared envelope, so track
    // iteration order cannot turn a simultaneous handoff into a retrigger.
    for (const [destination, ids] of gateDestinations) planEnvelopeGates(destination, ids, now);
    publish();
  }

  function stop() {
    commandRevision++;
    if (transport.kind === "stopped" && !transport.needsAudio) {
      publish();
      return;
    }
    const now = clock.now();
    for (const track of tracks.values()) {
      if (!track.run) continue;
      commitPlayed(track, now);
      track.run = null;
      track.audio?.cancelFrom(now);
      track.audio?.pitch(track.lastFrequency, now);
      track.audio?.gate(false, now);
    }
    for (const destination of gateDestinations.keys()) destination.planGates([], now);
    transport = { kind: "stopped", needsAudio: false };
    publish();
  }

  function play() {
    if (tracks.size === 0 || transport.kind === "playing") return;
    if (!clock.isRunning()) {
      transport = { kind: "stopped", needsAudio: true };
      publish();
      return;
    }
    beatAnchor = { time: clock.now() + START_LEAD_SECONDS, beat: 0 };
    for (const track of tracks.values()) track.run = newRun(0);
    transport = { kind: "playing" };
    tick();
  }

  function applySuppression() {
    for (const [id, track] of tracks) track.audio?.suppress(isSuppressed(id, track));
    tick();
    publish();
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
    attach(id: OscillatorId, audio: TrackAudio | null = null) {
      const now = clock.now();
      const nextBeat = Math.max(0, Math.floor(beatAtTime(now)) + 1);
      tracks.set(id, {
        audio,
        pattern: parsePattern(undefined),
        run: transport.kind === "playing" ? newRun(nextBeat) : null,
        lastFrequency: null,
      });
      applySuppression();
    },
    detach(id: OscillatorId) {
      const track = tracks.get(id);
      if (!track) return;
      tracks.delete(id);
      track.audio?.suppress(false);
      if (solo === id) solo = null;
      if (tracks.size === 0) stop();
      else applySuppression();
    },
    setTrackAudio(id: OscillatorId, audio: TrackAudio | null) {
      const track = tracks.get(id);
      if (!track) return;
      track.audio?.suppress(false);
      track.audio = audio;
      if (!audio) return;
      const now = clock.now();
      commitPlayed(track, now);
      audio.suppress(isSuppressed(id, track));
      audio.pitch(track.lastFrequency, now);
      const off = track.run?.played ? timeAtBeat(track.run.played.gateEnd) : now;
      const open = track.run?.played?.frequency != null && off > now;
      audio.gate(open, now);
      if (open) audio.gate(false, off);
      for (const step of track.run?.pending ?? []) {
        const at = timeAtBeat(step.start);
        if (step.frequency !== null) audio.pitch(step.frequency, at);
        audio.gate(step.frequency !== null, at);
        if (step.frequency !== null) audio.gate(false, timeAtBeat(step.gateEnd));
      }
    },
    connectEnvelopeGate(id: OscillatorId, destination: EnvelopeGateIn) {
      const ids = gateDestinations.get(destination) ?? new Set<OscillatorId>();
      ids.add(id);
      gateDestinations.set(destination, ids);
      planEnvelopeGates(destination, ids, clock.now());
      return () => {
        ids.delete(id);
        if (!ids.size) gateDestinations.delete(destination);
        planEnvelopeGates(destination, ids, clock.now());
      };
    },
    setBpm(next: Bpm) {
      if (next === bpm) return;
      const now = clock.now();
      const beat = beatAtTime(now);
      for (const track of tracks.values()) commitPlayed(track, now);
      beatAnchor = { time: now, beat };
      bpm = next;
      for (const { run, audio, lastFrequency } of tracks.values()) {
        if (!run) continue;
        run.pending = [];
        audio?.cancelFrom(now);
        audio?.pitch(lastFrequency, now);
        const off = run.played ? timeAtBeat(run.played.gateEnd) : now;
        const open = run.played !== null && run.played.frequency !== null && off > now;
        audio?.gate(open, now);
        if (open) audio?.gate(false, off);
      }
      tick(now);
      publish();
    },
    updatePattern(id: OscillatorId, update: (pattern: Pattern) => Pattern) {
      const track = tracks.get(id);
      if (!track) return;
      const before = track.pattern;
      track.pattern = update(before);
      // Preserve the sounding step (and its gate-off) but replan unplayed edits.
      const now = clock.now();
      commitPlayed(track, now);
      const upcoming = track.run?.pending[0];
      if (
        track.run &&
        upcoming &&
        (before.steps !== track.pattern.steps ||
          before.loopLength !== track.pattern.loopLength ||
          before.rate !== track.pattern.rate ||
          before.gateLength !== track.pattern.gateLength)
      ) {
        track.audio?.cancelFrom(timeAtBeat(upcoming.start));
        track.run.pending = [];
      }
      applySuppression();
    },
    toggleSolo(id: OscillatorId) {
      if (!tracks.has(id)) return;
      solo = solo === id ? null : id;
      applySuppression();
    },
    play,
    async playFromScreen() {
      if (tracks.size === 0 || transport.kind === "playing") return;
      const revision = ++commandRevision;
      if (!clock.isRunning()) {
        try {
          await clock.resume();
        } catch {
          // Leave stopped with the audio-enable prompt if resume was denied.
        }
      }
      if (revision === commandRevision) play();
    },
    stop,
    save() {
      return {
        version: 2,
        bpm,
        tracks: Object.fromEntries([...tracks].map(([id, track]) => [id, track.pattern])),
      };
    },
    load(value: unknown) {
      stop();
      const state = readSequencePatch(value);
      bpm = state?.bpm ?? parseBpm(undefined);
      solo = null;
      for (const [id, track] of tracks) {
        track.pattern = state?.tracks.get(id) ?? parsePattern(undefined);
        track.lastFrequency = null;
        track.audio?.pitch(null, clock.now());
      }
      applySuppression();
    },
  };
}
