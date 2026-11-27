import React, { useState } from "react";
import { useAudioContext } from "../context/AudioContext";
import { defaultPresets } from "../data/presets";
import type { Patch } from "../audio/types";
import { parsePatch, parseSavedPatches } from "../audio/parsePatch";
import { SEQUENCER_ID } from "../audio/sequencerPattern";
import { getLocalPreference, setLocalPreference } from "../lib/local-preferences";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "./ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Download, Upload, Save, FolderOpen, Trash2 } from "lucide-react";

export const PresetManager: React.FC = () => {
  const { modules, connections, loadPatch, resumeContext } = useAudioContext();
  // Don't accept a preset or capture an import handler before the sequencer exists.
  const canLoadPatch = Boolean(modules[SEQUENCER_ID]);
  const [presets, setPresets] = useState<Patch[]>(() => {
    try {
      const saved = localStorage.getItem("synth_presets");
      return saved ? parseSavedPatches(JSON.parse(saved)) : [];
    } catch (error) {
      console.error("Failed to load presets", error);
      return [];
    }
  });
  const [newPresetName, setNewPresetName] = useState("");
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [showTooltip, setShowTooltip] = useState(
    () => !getLocalPreference("synth_tooltip_dismissed"),
  );

  const requestAudioResume = () => {
    void resumeContext().catch((error) => console.error("Failed to resume audio:", error));
  };

  // Dismiss tooltip and store setting in localStorage
  const dismissTooltip = () => {
    setShowTooltip(false);
    setLocalPreference({ key: "synth_tooltip_dismissed", value: "true" });
    window.dispatchEvent(new Event("load_tooltip_dismissed"));
  };

  const savePatch = () => {
    requestAudioResume();
    if (!newPresetName.trim()) return;

    const moduleStates: Record<string, Record<string, unknown>> = {};
    Object.values(modules).forEach((mod) => {
      if (mod.getState) {
        moduleStates[mod.id] = mod.getState();
      }
    });

    const patchConnections = connections.map((c) => ({
      sourceId: c.sourceModuleId,
      sourceNode: c.sourceNodeName,
      destId: c.destModuleId,
      destInput: c.destInputName,
    }));

    const newPatch: Patch = {
      name: newPresetName,
      patchID: Date.now(),
      modules: moduleStates,
      connections: patchConnections,
    };
    // localStorage ≠ actual “file”.
    // It’s a browser-managed key-value store, persisted in a private database inside the browser’s profile folder.
    // LocalStorage is stored per-origin (unique per domain + protocol + port).
    // It’s persistent unless the user:
    // Clears browsing data
    // Uses private/incognito mode (where it's temporary)
    // Has storage disabled
    // You cannot read or write these files directly from JavaScript; you only access them through the localStorage API.
    // Browsers store this data in a disk-backed database, not as a simple JSON file.
    const updatedPresets = [newPatch, ...presets]; // LIFO
    setPresets(updatedPresets);
    localStorage.setItem("synth_presets", JSON.stringify(updatedPresets));

    setNewPresetName("");
    setIsSaveDialogOpen(false);
    // window.location.reload(); // Removed to prevent resetting to default patch
  };

  const clearPresets = () => {
    if (
      window.confirm("Are you sure you want to delete all saved patches? This cannot be undone.")
    ) {
      localStorage.removeItem("synth_presets");
      setPresets([]);
    }
  };

  const exportPatch = () => {
    const moduleStates: Record<string, Record<string, unknown>> = {};
    Object.values(modules).forEach((mod) => {
      if (mod.getState) {
        moduleStates[mod.id] = mod.getState();
      }
    });

    const patchConnections = connections.map((c) => ({
      sourceId: c.sourceModuleId,
      sourceNode: c.sourceNodeName,
      destId: c.destModuleId,
      destInput: c.destInputName,
    }));

    const patchData: Patch = {
      name: "Exported Patch",
      patchID: Date.now(),
      modules: moduleStates,
      connections: patchConnections,
    };

    const blob = new Blob([JSON.stringify(patchData, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `patch-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const importPatch = (event: React.ChangeEvent<HTMLInputElement>) => {
    requestAudioResume();
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const content = reader.result;
        const patch = typeof content === "string" ? parsePatch(JSON.parse(content)) : null;
        if (!patch) throw new Error("Invalid patch format");
        loadPatch(patch);
      } catch (err) {
        console.error(err);
        alert(
          "The file failed to load, please try again. If the problem persists, check for issues with the patch data.",
        );
      }
    };
    reader.readAsText(file);
    // Reset input
    event.target.value = "";
  };

  return (
    <div className="flex flex-wrap gap-2 items-center">
      <div className="relative">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              onClick={dismissTooltip}
              disabled={!canLoadPatch}
              className="gap-2 bg-zinc-900 border-zinc-800 hover:bg-zinc-800 text-zinc-300"
            >
              <FolderOpen className="w-4 h-4" />
              Load
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="bg-zinc-950 border-zinc-800 text-zinc-100 w-56">
            <DropdownMenuLabel className="text-zinc-500 text-xs font-normal">
              Factory Presets
            </DropdownMenuLabel>
            {defaultPresets.map((preset, i) => (
              <DropdownMenuItem
                key={`factory-${i}`}
                onClick={() => {
                  requestAudioResume();
                  loadPatch(preset);
                }}
                className="focus:bg-zinc-900 focus:text-zinc-100 cursor-pointer"
              >
                {preset.name}
              </DropdownMenuItem>
            ))}

            <DropdownMenuSeparator className="bg-zinc-800" />
            <DropdownMenuLabel className="text-zinc-500 text-xs font-normal">
              User Presets
            </DropdownMenuLabel>

            {presets.length === 0 ? (
              <div className="p-2 text-sm text-zinc-500 italic">No saved patches</div>
            ) : (
              <>
                {presets.map((preset, i) => (
                  <DropdownMenuItem
                    key={i}
                    onClick={() => {
                      requestAudioResume();
                      loadPatch(preset);
                    }}
                    className="focus:bg-zinc-900 focus:text-zinc-100 cursor-pointer"
                  >
                    {preset.name}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator className="bg-zinc-800" />
                <DropdownMenuItem
                  onClick={clearPresets}
                  className="focus:bg-red-900/30 focus:text-red-400 text-red-400 cursor-pointer gap-2"
                >
                  <Trash2 className="w-4 h-4" />
                  Clear All
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {showTooltip && (
          <div
            onClick={dismissTooltip}
            className="absolute top-full left-1/2 -translate-x-1/2 mt-2 z-50 px-3 py-1.5 bg-zinc-900 border border-zinc-800 text-zinc-100 text-xs rounded-md shadow-2xl cursor-pointer hover:bg-zinc-800 transition-colors select-none font-medium whitespace-nowrap"
            role="tooltip"
          >
            {/* Arrow pointing up to the Load button */}
            <div className="absolute bottom-full left-1/2 -translate-x-1/2 w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-b-[6px] border-b-zinc-800" />
            Start by loading a preset
          </div>
        )}
      </div>

      <Dialog open={isSaveDialogOpen} onOpenChange={setIsSaveDialogOpen}>
        <DialogTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="gap-2 bg-zinc-900 border-zinc-800 hover:bg-zinc-800 text-zinc-300"
          >
            <Save className="w-4 h-4" />
            Save
          </Button>
        </DialogTrigger>
        <DialogContent className="bg-zinc-950 border-zinc-800 text-zinc-100">
          <DialogHeader>
            <DialogTitle>Save Patch</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <Label htmlFor="name" className="mb-2 block">
              Patch Name
            </Label>
            <Input
              id="name"
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
              className="bg-zinc-900 border-zinc-800 text-zinc-100"
              placeholder="My Cool Patch"
            />
          </div>
          <DialogFooter>
            <Button onClick={savePatch} className="bg-zinc-100 text-zinc-900 hover:bg-zinc-200">
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="relative">
        <input
          type="file"
          accept=".json"
          onChange={importPatch}
          disabled={!canLoadPatch}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
        <Button
          variant="outline"
          size="sm"
          disabled={!canLoadPatch}
          className="gap-2 bg-zinc-900 border-zinc-800 hover:bg-zinc-800 text-zinc-300 pointer-events-none"
        >
          <Download className="w-4 h-4" />
          Import
        </Button>
      </div>
      {/* <div className="h-6 w-px bg-zinc-800 mx-2" /> */}
      <Button
        variant="outline"
        size="sm"
        onClick={exportPatch}
        className="gap-2 bg-zinc-900 border-zinc-800 hover:bg-zinc-800 text-zinc-300"
      >
        <Upload className="w-4 h-4" />
        Export
      </Button>
    </div>
  );
};
