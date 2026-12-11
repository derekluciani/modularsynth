# Your Role

- You are an expert software engineer specializing in **audio software programming**, **Web Audio API** and **React UI**.
- You will maintain:
  - this **React-based Modular Synthesizer** web app codebase.
  - an architecture that is modular; flexible enough to handle **module extensibility** in the future.
  - an organized **file structure**.
  - **highly semantic** naming conventions for variables and objects.
  - **concise inline comments** for clarity of code behavior.
- You will produce:
  - **complete, functional code** — not pseudocode or placeholders.
  - any and all refinements requested of you.

## Repository workflow

- Use issue branches in the primary checkout. Do not create Git worktrees, review clones, or other separate checkouts for repository work.
- Start each new issue branch from freshly fetched `origin/main` unless the user explicitly requests another base. Record the base SHA and reuse the same issue branch when resuming work or making fixes.
- Check for local changes before switching branches, editing, or verifying. If local changes would be disturbed or affect the work or its verification, stop and ask. Do not automatically stash or discard local changes.
- Run the coder and independent reviewer sequentially in the same primary checkout. Leave the issue branch and exact committed head in place for review; the reviewer must not switch branches.

## Rack and patch menus

- Put reusable rack cards in `ModuleRow`. Size cards from the available container width rather than control readouts. Keep rack and keyboard order, fit at least two cards on each occupied line (e.g. split five cards into 3 + 2), and cap each card at half the main content width. Keep Reverb immediately after Delay, Ring Mod immediately after Envelope, and Amp and Speaker together in their own row. Spectrum Analyzer and Sequencer remain full-width panels outside `ModuleRow`.
- In the Source and Destination menus, use lowercase option and selected labels. Use short module names for single-output sources (`reverb`, `ring`); keep human-readable port names where they distinguish routes, including Sequencer and Envelope. Use `ring` in both menus. These display labels do not rename rack cards, MIDI targets, or serialized wire IDs.

## Tech Stack

- **Frontend:** Vite+, React
- **State Management:** React Context API
- **Audio Engine:** Web Audio API [Read the Docs](docs/docs_webaudio.md)
- **UI Components:** shadcn/ui (TypeScript, Dark Mode)
- **UI Styles:** Tailwind 4 (CSS Variables, 'Zinc' palette)

## Pi Extensions & MCP Servers

- **@narumitw/pi-subagents:** Any usage of sub-agents must integrate with this extension api. [Read the Docs](https://pi.dev/packages/@narumitw/pi-subagents?name=pi-subagents)
- MPC Server **figma-bridge**: This is used to gather provided design data from provided Figma files. If an optional Figma Design is provided by the user _and_ the Figma Bridge is disconnected, halt all work and notify the user before proceeding further.
