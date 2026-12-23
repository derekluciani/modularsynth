# Modular Synth app

This React and Web Audio app uses [Vite+](https://viteplus.dev/guide/). Install the `vp` CLI, then run these commands from `app/`:

```sh
vp install
vp run dev
```

Open the local URL printed by the dev server. Choose a factory or saved preset from **Load** to enable audio. Selecting a preset does not start the Sequencer or bypass gates or mute settings. Importing a file does not enable audio; to play the imported patch, use **Play** on the Sequencer or **Hold Gate** on the Envelope. The **Speaker** button only mutes and unmutes output. Press `Ctrl+C` to stop the dev server.

The **Connect modules** Source and Destination menus use lowercase labels. Single-output sources use short names such as `reverb` and `ring`; ports such as `sequencer → pitch` and `envelope → envelope out` retain descriptive names.

## Sequencer

Choose **Load → Melody + Drone** to hear the drone, press **Play** on the Sequencer to add the melody, then press **Stop** to hear the drone continue. In the Patch Bay, connect `sequencer → pitch` to an oscillator’s `sequence pitch` or `sequencer → gate` to its `gate` to reveal that oscillator’s track. Pitch takes over manual tuning; Gate does not. Removing an oscillator’s last Sequencer cable clears its track.

Tracks share BPM and transport but have separate step rates, loop lengths, and gate lengths. Click a step and select a note and octave or **REST**. Under **Apply to steps**, select any additional steps within the same track’s loop, then choose **Save**. The opened step is always included. Escape or clicking the backdrop discards the edit. **Mute** silences the track without stopping it. **Solo** lets one track play on its own, even if it is muted. Patches save each track’s Mute setting, but never Solo or playback state.

With Playwright Chromium and WebKit installed, run the Apply to steps regression from `app/` against the production preview (`vp run build`, then `vp run preview`):

```sh
node scripts/sequencer-apply-to-steps.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:4173/ chromium
node scripts/sequencer-apply-to-steps.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:4173/ webkit
```

The script checks note and REST edits, track and loop isolation, draft dismissal, keyboard and focus behavior, layout down to 320 px, playback during Save, and patch export/import.

## Envelope

Attack, Decay and Release default to 1 ms, and Sustain defaults to 0%. A patch that omits a setting uses that minimum. The **Basic Patch + ADSR** factory preset instead sets Attack to 10 ms, Decay to 100 ms, Sustain to 70%, and Release to 200 ms so you can hear each phase.

1. Set your speakers or headphones to a safe level, then choose **Load → Basic Patch + ADSR**. The audio path is still Oscillator 1 → Filter 1 → Amp → Audio Out, but it starts silent because **Envelope → Envelope Out** controls **Amp Envelope In**.
2. Press and hold the door button (**Hold Gate**; use Space or Enter from the keyboard). Listen to the Attack and Decay as the sound reaches the Sustain level. Let go to hear the Release. Adjust the sliders and try again. **Output Gain** still sets the peak gain.
3. Open **Connect modules**. Choose `sequencer → oscillator 1 gate` as the source and `envelope gate in` as the destination, then select **Add Patch**. Add notes to the Oscillator 1 track and press **Play**. You can also connect `sequencer → oscillator 2 gate` to the same `envelope gate in` and program a second pattern. Overlapping track gates share one envelope: Release starts when the last eligible gate closes. Try Mute, Solo and Stop, or hold the manual gate while the sequencer runs.
4. Do not patch `sequencer → gate` directly to the oscillator’s own `gate`: that would silence the oscillator before you could hear the release tail. Add `sequencer → pitch` to `sequence pitch` if you want to sequence the oscillator’s tuning as well. Save or export the patch to keep the sliders, cables and patterns, not the sounding gate or playback.

With the dev server running and Playwright's Chromium installed, run from `app/` to check the UI, persistence and deterministic Web Audio timing:

```sh
node scripts/adsr.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:5173/
```

With Playwright WebKit installed, append `webkit` to run the responsive layout, tooltip geometry, and door motion checks (including reduced motion) in WebKit.

## Shape and Type modulation

In **Connect modules**, patch an LFO or Random output to an oscillator or LFO's **Shape**, or a filter's **Type**. The source's output level (after its Amount or Level control) selects the current option. Each dropdown accepts one cable; LFO Shape routes cannot loop. Remove the cable to restore the manual choice. Save and Export keep the cable and the manual choice, not the current modulated option.

With the dev server running and Playwright's Chromium installed, run from `app/`:

```sh
node scripts/enum-modulation.browser.mjs /path/to/playwright/index.mjs http://localhost:5173/
```

## Ring Mod

In **Connect modules**, patch a signal to `ring audio in` and route `ring` onward. **Mix** blends the dry signal with the product of the input and a bipolar sine. **Frequency** starts at 0.1 Hz and **Mix** starts at 0% wet. Patches that omit either setting use its default. The sine uses **Frequency** until a cable is connected to `ring mod in`. Mod In sums its cables and takes over even if the patched signal is silent. Remove the last Mod In cable to unlock Frequency and return to the saved setting.

With the dev server running and Playwright's Chromium installed, run from `app/`:

```sh
node scripts/ring-mod.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:5173/
```

The regression checks the rack, patching, MIDI pickup, persistence, and legacy patches. It measures speaker output before and after explicitly resuming audio, and uses real `OfflineAudioContext` rendering to verify sidebands and smooth transitions, including a pause mid-fade.

## Reverb

Reverb starts in **Room** with **Decay** at 0.1 s, **Mix** at 0%, **Pre-delay** at 0 ms, and **Tone** at 0%. All factory presets use these settings and leave Reverb unpatched. Missing or invalid settings in saved patches use the defaults.

1. Set your listening level low and load **Basic Patch + ADSR**. In **Connect modules**, remove the **amp → speaker** cable. Connect `amp` to `reverb audio in`, then `reverb` to `speaker`. Leave the Envelope connected to Amp so it shapes the voice _before_ Reverb.
2. Raise **Mix**, **Decay**, and **Tone** from their defaults to audition the effect. Press and release **Hold Gate** for a short note; the tail should keep ringing after the envelope closes. Switch **Style** between Room (close reflections), Hall (a slower bloom), and Plate (a bright, dense tail) without moving the other controls. Switch styles during a note to check for a smooth transition.
3. Try short and long **Decay**. **Pre-delay** shifts only the wet signal; **Tone** darkens or brightens it. At **Mix** 0% you should hear the unchanged dry voice; at 100% you should hear only the reverb. Save or export to keep the settings and cables, not the current tail or MIDI assignments.

With the dev server running and Playwright's Chromium installed, run from `app/`:

```sh
node scripts/reverb.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:5173/
```

The regression checks keyboard controls, routing and real speaker output, MIDI pickup, patch persistence, and deterministic `OfflineAudioContext` rendering of the wet/dry paths and live transitions. Listening at a safe volume is still needed to audition the styles and transitions before merging.

## MIDI Learn

On a secure page in a browser that supports Web MIDI, select **MIDI** in the header and grant access. The button is hidden in narrow layouts. Choose a connected input the first time. After a reload, opening **MIDI** restores the last input that opened successfully, by its exact Web MIDI ID. If it’s unplugged, the app waits for that input and reconnects it even with the panel closed. It won’t pick another controller automatically. If the port can’t open, select it again or unplug and reconnect it to retry. MIDI access and reconnection do not start audio.

Use **Mapping profile** to choose an assignment set for the connected input. Existing assignments appear in **Default**, which you can edit but not rename or delete. **New profile** starts empty; **Duplicate profile** copies the active assignments so you can edit the copy independently. You can rename or delete a custom profile. Deleting it returns to Default. Assignments, profiles, and the last-used profile are saved immediately in this browser per exact input ID and shared across presets, not stored in them.

Select **Learn**, choose a synth parameter, then move a knob or fader that sends an absolute MIDI CC. Learn the parameter again to rebind it, or use **Remove** next to the assignment. After switching profiles, loading a preset, or editing a slider on screen, move the hardware control to meet or cross the on-screen position before it takes over. Switching profiles does not start audio or transport. If browser storage is blocked, changes to profiles, assignments, and input selection last only until reload.

To control the sequencer, choose **Sequencer Play** as the Learn target, then press the desired MIDI CC button. Repeat for **Sequencer Stop** with a different CC number (or channel). Values 64–127 activate these commands; releases do nothing. Select **Play** on screen first if the browser needs a gesture to enable audio.

With the app running and Playwright's Chromium installed, run from `app/` to check reload, reconnection, and MIDI Learn against mocked inputs and real browser storage:

```sh
node scripts/midi-input-restore.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:5173/
node scripts/midi-mapping-profiles.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:5173/
```

The profile regression checks legacy migration, keyboard and focus behavior, CRUD/validation, live switching and pickup, exact-ID isolation, reload/reconnect, and denied storage. On a physical controller, switch between two profiles with different targets and verify that only the active mappings respond after pickup. Reload and reconnect the controller to check that its last-used profile returns.

## Before committing

```sh
vp check
vp test --run
vp run build
```

## Connect modules drawer regression (#46)

With the app running and a Playwright installation that has Chromium available, run from `app/`:

```sh
node scripts/patch-drawer.browser.mjs /path/to/playwright/index.mjs http://localhost:5173/
```

The script checks responsive layout, nonmodal interaction, focus and Escape ordering, patching, and MIDI Learn state. Use the URL printed by the dev server.

## Rack layout regression (#66)

Rack cards wrap in order without single-card lines and never exceed half the main content width. Amp and Speaker stay together in one centered row, with each card capped at 280 px. The footer centers the theme selector above the creator credit.

The rack check verifies these layouts down to 320 px, along with Ring Mod after Envelope, the full-width panels, keyboard navigation, and stable card geometry during slider drags. Run it against the dev server or production preview:

```sh
node scripts/module-slider-layout.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:5173/ chromium
node scripts/module-slider-layout.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:5173/ webkit
```

## Patch audio startup regression (#66)

From `app/`, build the app and serve it with `vp run build` and `vp run preview`. In another terminal, with Playwright's Chromium and WebKit installed, run against the preview URL:

```sh
node scripts/patch-audio-start.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:4173/ chromium
node scripts/patch-audio-start.browser.mjs /path/to/playwright/index.mjs http://127.0.0.1:4173/ webkit
```

The regression checks real speaker output and painted spectrum bars after selecting a factory or saved preset. It records speaker analyser peaks from startup to catch transient leaks when replacing a dormant patch with a muted or Random-dependent preset. It also checks that an already-playing patch continues while its replacement waits, that opening the menu, importing, saving, and editing settings do not enable audio, and that Speaker mute/unmute and explicit playback with **Play** and **Hold Gate** still work. It runs with strict and permissive autoplay in Chromium and with a real `interrupted` startup in WebKit.

## Sequencer audio regression (#39)

Run `vp run dev` and paste this in the Chromium DevTools console on the app page. It uses `OfflineAudioContext` to check independent Pitch/Gate routing, gate length and rests, Mute and Solo, effect tails, the unpatched drone, and manual pitch restoration after unplugging. It throws on failure.

```js
await (await import("/src/audio/sequencer.browser.ts")).runSequencerRegression();
```

## Filter cutoff regression (#35)

Run `vp run dev` and paste this in the Chromium DevTools console on the app page. It renders the minimal pop reproducer with real Web Audio nodes and checks that cutoff modulation, summing, and cable removal still work. It throws on failure.

```js
await (await import("/src/audio/filterCutoff.browser.ts")).runFilterCutoffRegression();
```

To retest by ear, turn playback down, choose **Import** in the header, and select the original patch export. With the LFO 1 → Filter 1 cutoff cable in place, listen for several sweeps at the saved cutoff (~220 Hz), then try 20, 80, 150, and 250 Hz. The filter should still sweep without the periodic sharp pop. Remove the cutoff cable to confirm the sweep stops; reconnect it to confirm the sweep returns.

## Vite+ command reference

| Command                        | What it does                                                     |
| ------------------------------ | ---------------------------------------------------------------- |
| `vp install`                   | Install dependencies. Run after pulling dependency changes.      |
| `vp install --frozen-lockfile` | Install from the lockfile without allowing updates.              |
| `vp run dev`                   | Start the development server with hot reload.                    |
| `vp check`                     | Check formatting, lint, and types without editing files.         |
| `vp fmt`                       | Apply formatting to project files.                               |
| `vp run lint`                  | Run the project's lint script.                                   |
| `vp test`                      | Start tests in watch mode in an interactive terminal.            |
| `vp test --run`                | Run the test suite once and exit.                                |
| `vp run build`                 | Run `tsc -b`, then build the production app into `dist/`.        |
| `vp run preview`               | Serve the production build locally. Run the build first.         |
| `vp env doctor`                | Diagnose Node.js, npm, and Vite+ PATH setup.                     |
| `vp toolchain`                 | Show the active tool versions.                                   |
| `vp why <package>`             | Show the package-manager dependency graph.                       |
| `vp help`                      | List commands. Use `vp <command> --help` for flags and examples. |

See [the app README](app/README.md#vite-command-reference) for the Vite+ command reference, including tests, formatting, builds, and local preview.

## Running Scripts

- Use `vp run <script>` for this app's `package.json` scripts. For example, `vp run build` includes the TypeScript build step, while the built-in `vp build` only bundles the app.
- Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.
