import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Settings2 } from "lucide-react";
import { AudioContextProvider } from "./context/AudioContextProvider";
import { OSCILLATOR_IDS, oscillatorLabel } from "./audio/sequencerPattern";
import { Oscillator } from "./components/modules/Oscillator";
import { Sequencer } from "./components/modules/Sequencer";
import { AudioOut } from "./components/modules/AudioOut";
import { Filter } from "./components/modules/Filter";
import { LFO } from "./components/modules/LFO";
import { Adsr } from "./components/modules/Adsr";
import { Amp } from "./components/modules/Amp";
import { Delay } from "./components/modules/Delay";
import { Reverb } from "./components/modules/Reverb";
import { Random } from "./components/modules/Random";
import { RingMod } from "./components/modules/RingMod";
import { Distortion } from "./components/modules/Distortion";
import { PatchBay } from "./components/PatchBay";
import { SpectrumAnalyzer } from "./components/SpectrumAnalyzer";
import { PresetManager } from "./components/PresetManager";
import { ThemeSelector } from "./components/ThemeSelector";
import { MidiControls } from "./components/MidiControls";
import { MidiSessionProvider } from "./midi/MidiSessionProvider";
import { Button } from "./components/ui/button";
import { Drawer, DrawerTrigger } from "./components/ui/drawer";

const PATCH_DRAWER_WIDTH = 380;
// The drawer covers the app controls even with a gutter up to the main's 12px padding.
const isAppCovered = () => document.documentElement.clientWidth <= PATCH_DRAWER_WIDTH + 12;
function subscribeToAppCoverage(notify: () => void) {
  const viewport = new ResizeObserver(notify);
  viewport.observe(document.documentElement);
  return () => viewport.disconnect();
}

function ModuleRow({ children, kind }: { children: ReactNode; kind?: "output" }) {
  return (
    <div data-slot="module-row" data-kind={kind}>
      {children}
    </div>
  );
}

const Synth = () => {
  return (
    <div className="synth-rack space-y-2">
      <SpectrumAnalyzer />
      <Sequencer />
      <ModuleRow>
        {OSCILLATOR_IDS.map((id) => (
          <Oscillator key={id} id={id} name={oscillatorLabel(id)} />
        ))}
      </ModuleRow>
      <ModuleRow>
        <Filter id="filter-1" name="Filter 1" />
        <Filter id="filter-2" name="Filter 2" />
        <Distortion id="distort" name="Distortion" />
        <Delay id="delay" name="Delay" />
        <Reverb />
        <Random name="Random" />
      </ModuleRow>
      <ModuleRow>
        <LFO id="lfo-1" name="LFO 1" />
        <LFO id="lfo-2" name="LFO 2" />
        <LFO id="lfo-3" name="LFO 3" />
        <Adsr />
        <RingMod />
      </ModuleRow>
      <ModuleRow kind="output">
        <Amp id="amp" name="Amp" />
        <AudioOut id="speaker" />
      </ModuleRow>
    </div>
  );
};

function App() {
  const [currentTheme, setCurrentTheme] = useState("stranger-things");
  const [patchBayOpen, setPatchBayOpen] = useState(false);
  const patchBayTrigger = useRef<HTMLButtonElement>(null);
  const patchBayClose = useRef<HTMLButtonElement>(null);
  const headerActions = useRef<HTMLDivElement>(null);
  const appCovered = useSyncExternalStore(subscribeToAppCoverage, isAppCovered);

  useLayoutEffect(() => {
    const actions = headerActions.current;
    if (!patchBayOpen || appCovered || !actions) return;

    // At intermediate widths, keep even partly visible actions usable. Only
    // manage the header action strip, including the file input over Import.
    const controls = actions.querySelectorAll<HTMLElement>('button, input[type="file"]');
    const drawerInert = new Set<HTMLElement>();
    const update = () => {
      const right = document.documentElement.clientWidth;
      const left = right - PATCH_DRAWER_WIDTH;
      const focused = document.activeElement;
      for (const control of controls) {
        const bounds = control.getBoundingClientRect();
        const covered = bounds.width > 0 && bounds.left >= left && bounds.right <= right;
        if (covered && !control.inert) {
          if (control === focused) patchBayClose.current?.focus({ preventScroll: true });
          control.inert = true;
          drawerInert.add(control);
        } else if (!covered && drawerInert.delete(control)) {
          control.inert = false;
        }
      }
    };
    const observer = new ResizeObserver(update);
    observer.observe(document.documentElement);
    observer.observe(actions);
    for (const control of controls) observer.observe(control);
    update();
    return () => {
      observer.disconnect();
      for (const control of drawerInert) control.inert = false;
    };
  }, [appCovered, patchBayOpen]);

  useEffect(() => {
    // Remove all known themes
    document.body.classList.remove("stranger-things", "minimal");
    // Add the selected theme
    document.body.classList.add(currentTheme);
  }, [currentTheme]);

  return (
    <AudioContextProvider>
      <MidiSessionProvider>
        <Drawer open={patchBayOpen} onOpenChange={setPatchBayOpen}>
          <main
            inert={patchBayOpen && appCovered}
            className="isolate min-h-screen max-w-6xl mx-auto p-3 sm:p-6 transition-colors duration-300"
          >
            <header className="flex flex-wrap justify-between items-baseline gap-4 mb-12">
              <div className="flex flex-wrap items-baseline gap-2 sm:gap-4">
                <h1 className="text-zinc-100 text-3xl font-bold tracking-tight">
                  Modular Synthesizer
                </h1>
                <span className="text-md font-serif text-zinc-500">v3.0</span>
              </div>
              <MidiControls
                actionsRef={headerActions}
                trailingAction={
                  <DrawerTrigger asChild>
                    <Button
                      ref={patchBayTrigger}
                      variant="outline"
                      size="sm"
                      className="relative z-50 bg-zinc-900 text-zinc-100 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-300"
                    >
                      <Settings2 aria-hidden="true" />
                      Connect modules
                    </Button>
                  </DrawerTrigger>
                }
              >
                <PresetManager />
              </MidiControls>
            </header>
            <Synth />
            <footer className="mt-2 mb-4 flex flex-col items-center gap-2 text-center text-xs font-light text-zinc-600">
              <ThemeSelector currentTheme={currentTheme} onThemeChange={setCurrentTheme} />
              <a
                href="https://github.com/derekluciani/modularsynth"
                target="_blank"
                rel="noopener noreferrer"
                className="min-w-0 text-zinc-600 hover:text-zinc-600 hover:underline"
              >
                Created by Derek Luciani
              </a>
            </footer>
          </main>
          <PatchBay
            open={patchBayOpen}
            triggerRef={patchBayTrigger}
            closeRef={patchBayClose}
            appCovered={appCovered}
            maxWidth={PATCH_DRAWER_WIDTH}
          />
        </Drawer>
      </MidiSessionProvider>
    </AudioContextProvider>
  );
}

export default App;
