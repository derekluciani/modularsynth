import { decodeControlChange, MAX_CC_VALUE, sameSource, type InputId } from "./cc";
import {
  availableProfiles,
  conflictsWith,
  DEFAULT_PROFILE_ID,
  validateProfileName,
  type Assignment,
  type createMappingStorage,
  type CustomProfile,
  type DeviceProfiles,
} from "./mapping-storage";
import type { MidiControl, Target, TargetId } from "./parameter";
import { createSnapshotStore } from "./store";

type LearnState =
  | { kind: "idle" | "choose-target" | "canceled" }
  | { kind: "capture"; target: TargetId }
  | { kind: "conflict"; next: Assignment; replaced: readonly Assignment[] }
  | { kind: "learned" | "removed"; assignment: Assignment };

type ProfileOption = Pick<ReturnType<typeof availableProfiles>[number], "id" | "name">;
export type ProfileSelection = {
  // A new scope for each activation, including reconnects to the same input and profile.
  scope: symbol;
  active: ProfileOption;
  options: readonly ProfileOption[];
};

type ProfileEdit = { kind: "create" | "duplicate" | "rename"; name: string } | { kind: "delete" };
type ProfileEditResult = { kind: "saved" | "stale" } | { kind: "invalid-name"; message: string };

type MappingStorage = ReturnType<typeof createMappingStorage>;
type StoredProfiles = ReturnType<MappingStorage["read"]>;

type LearnSnapshot = {
  profile: ProfileSelection | null;
  targets: readonly Target[];
  assignments: readonly Assignment[];
  learn: LearnState;
  persisted: boolean;
};

const ACTIVATION_THRESHOLD = 64;

type Pickup = { revision: number } & (
  | { kind: "waiting"; position: number }
  | { kind: "following" }
);

export class MidiLearn {
  private input: InputId | null = null;
  private controls = new Map<TargetId, MidiControl>();
  private pickups = new Map<TargetId, Pickup>();
  private state = createSnapshotStore<LearnSnapshot>({
    profile: null,
    targets: [],
    assignments: [],
    learn: { kind: "idle" },
    persisted: true,
  });

  private storage: MappingStorage;

  constructor(storage: MappingStorage) {
    this.storage = storage;
  }

  getSnapshot = this.state.getSnapshot;
  subscribe = this.state.subscribe;

  private update(changes: Partial<LearnSnapshot>) {
    this.state.publish({ ...this.getSnapshot(), ...changes });
  }

  register(control: MidiControl) {
    const { id } = control.target;
    this.controls.set(id, control);
    this.update({ targets: [...this.controls.values()].map(({ target }) => target) });
    return () => {
      if (this.controls.get(id) !== control) return;
      this.controls.delete(id);
      this.pickups.delete(id);
      const { learn } = this.getSnapshot();
      if (
        (learn.kind === "capture" && learn.target === id) ||
        (learn.kind === "conflict" && learn.next.target === id)
      )
        this.cancel();
      this.update({ targets: [...this.controls.values()].map(({ target }) => target) });
    };
  }

  selectInput = (input: InputId | null) => {
    this.input = input;
    this.pickups.clear();
    if (input) this.publishProfiles(this.storage.read(input), Symbol(), { kind: "idle" });
    else this.update({ profile: null, assignments: [], persisted: true, learn: { kind: "idle" } });
  };

  private publishProfiles(
    { profiles, persisted }: StoredProfiles,
    scope: symbol,
    learn: LearnState,
  ) {
    const options = availableProfiles(profiles);
    const active = options.find(({ id }) => id === profiles.activeId) ?? options[0];
    this.update({
      profile: { scope, options, active },
      assignments: active.assignments,
      persisted,
      learn,
    });
  }

  private activateProfiles(profiles: DeviceProfiles) {
    if (!this.input) return;
    this.pickups.clear();
    this.publishProfiles(this.storage.write(this.input, profiles), Symbol(), { kind: "idle" });
  }

  selectProfile(scope: symbol, id: string) {
    const { profile } = this.getSnapshot();
    if (!this.input || profile?.scope !== scope || profile.active.id === id) return;
    const next = profile.options.find((option) => option.id === id);
    if (next)
      this.activateProfiles({ ...this.storage.read(this.input).profiles, activeId: next.id });
  }

  editProfile(scope: symbol, edit: ProfileEdit): ProfileEditResult {
    const input = this.input;
    const { profile, assignments, learn } = this.getSnapshot();
    if (!input || profile?.scope !== scope) return { kind: "stale" };
    const id = profile.active.id === DEFAULT_PROFILE_ID ? undefined : profile.active.id;
    if ((edit.kind === "delete" || edit.kind === "rename") && id === undefined) {
      return { kind: "stale" };
    }
    const { profiles } = this.storage.read(input);
    if (edit.kind === "delete") {
      this.activateProfiles({
        ...profiles,
        activeId: DEFAULT_PROFILE_ID,
        customProfiles: profiles.customProfiles.filter((custom) => custom.id !== id),
      });
      return { kind: "saved" };
    }

    const name = edit.name.trim();
    const message = validateProfileName(profiles, name, edit.kind === "rename" ? id : undefined);
    if (message) return { kind: "invalid-name", message };
    if (edit.kind === "rename") {
      const next = {
        ...profiles,
        customProfiles: profiles.customProfiles.map((custom) =>
          custom.id === id ? { ...custom, name } : custom,
        ),
      };
      this.publishProfiles(this.storage.write(input, next), scope, learn);
    } else {
      const custom: CustomProfile = {
        id: `custom:${crypto.randomUUID()}`,
        name,
        assignments: edit.kind === "duplicate" ? [...assignments] : [],
      };
      this.activateProfiles({
        ...profiles,
        customProfiles: [...profiles.customProfiles, custom],
        activeId: custom.id,
      });
    }
    return { kind: "saved" };
  }

  private saveAssignments(assignments: readonly Assignment[], learn: LearnState) {
    const { profile } = this.getSnapshot();
    if (!this.input || !profile) return;
    const { profiles } = this.storage.read(this.input);
    const next =
      profiles.activeId === DEFAULT_PROFILE_ID
        ? { ...profiles, defaultAssignments: assignments }
        : {
            ...profiles,
            customProfiles: profiles.customProfiles.map((custom) =>
              custom.id === profiles.activeId ? { ...custom, assignments } : custom,
            ),
          };
    this.publishProfiles(this.storage.write(this.input, next), profile.scope, learn);
  }

  start = () => {
    if (this.input) this.update({ learn: { kind: "choose-target" } });
  };

  choose = (id: string) => {
    const { learn, targets } = this.getSnapshot();
    const target = targets.find((candidate) => candidate.id === id);
    if (target && (learn.kind === "choose-target" || learn.kind === "capture"))
      this.update({ learn: { kind: "capture", target: target.id } });
  };

  cancel = () => {
    const { kind } = this.getSnapshot().learn;
    if (kind === "choose-target" || kind === "capture" || kind === "conflict") {
      this.update({ learn: { kind: "canceled" } });
    }
  };

  confirm = () => {
    const { learn } = this.getSnapshot();
    if (learn.kind === "conflict") this.assign(learn.next);
  };

  private assign(assignment: Assignment) {
    if (!this.input) return;
    const kept = this.getSnapshot().assignments.filter((existing) => {
      if (!conflictsWith(existing, assignment)) return true;
      this.pickups.delete(existing.target);
      return false;
    });
    this.pickups.delete(assignment.target);
    this.saveAssignments([...kept, assignment], { kind: "learned", assignment });
  }

  remove(target: TargetId) {
    const { assignments } = this.getSnapshot();
    const assignment = assignments.find((existing) => existing.target === target);
    if (!this.input || !assignment) return;
    this.pickups.delete(target);
    this.saveAssignments(
      assignments.filter((existing) => existing !== assignment),
      {
        kind: "removed",
        assignment,
      },
    );
  }

  receive = ({ input, data }: { input: InputId; data: unknown }) => {
    if (input !== this.input) return;
    const message = decodeControlChange(data);
    if (!message) return;
    const { assignments, learn } = this.getSnapshot();
    if (learn.kind === "choose-target" || learn.kind === "conflict") return;
    if (learn.kind === "capture") {
      const control = this.controls.get(learn.target);
      if (
        !control ||
        ("activate" in control ? message.value < ACTIVATION_THRESHOLD : control.isLocked())
      )
        return;
      const next = { target: learn.target, channel: message.channel, cc: message.cc };
      const replaced = assignments.filter(
        (existing) =>
          conflictsWith(existing, next) &&
          (existing.target !== next.target || !sameSource(existing, next)),
      );
      if (replaced.length) this.update({ learn: { kind: "conflict", next, replaced } });
      else this.assign(next);
      return; // Never apply the CC that identified the source.
    }

    const assignment = assignments.find((existing) => sameSource(existing, message));
    if (!assignment) return;
    const control = this.controls.get(assignment.target);
    if (!control) return;
    if ("activate" in control) {
      if (message.value >= ACTIVATION_THRESHOLD) control.activate();
      return;
    }

    // Ignored messages must not arm pickup or update its last crossing position.
    if (control.isLocked()) return;
    const revision = control.getRevision();
    const last = this.pickups.get(assignment.target);
    const previous = last?.revision === revision ? last : undefined;
    const position = message.value / MAX_CC_VALUE;
    const target = control.getPosition();
    const close = Math.abs(position - target) <= 1 / MAX_CC_VALUE + Number.EPSILON;
    const crossed =
      previous?.kind === "waiting" && (previous.position - target) * (position - target) <= 0;
    if (previous?.kind === "following" || close || crossed) {
      this.pickups.set(assignment.target, { revision, kind: "following" });
      control.setFromMidi(position);
    } else {
      this.pickups.set(assignment.target, { revision, kind: "waiting", position });
    }
  };
}
