# Modular Synth 
A capable modular synthesizer powered by the Web Audio API.

## Features
- Sound sources: 4 Oscillators (Waveform options: Sine, Square, Sawtooth, Triangle)
- Sound shapers: 2 Filters, 3 LFOs
- Sound effects: Distortion, Delay, Randomizer
- Save a patch (accessible from the 'Load' menu. Data is stored in browser localStorage)
- Export a patch (downloadable .json file)
- Import a patch

## Build from a Figma design in Pi

Use [Figma MCP Bridge](https://github.com/gethopp/figma-mcp-bridge) to read design frames from the Figma desktop app. The bridge is a development tool, not part of the synth app.

1. From the repository root, register the bridge with `pi mcp add figma-bridge --local -- npx -y @gethopp/figma-mcp-bridge`. This writes the local `.pi/mcp.json`. Skip this step if it is already configured. Keep local MCP configs and credentials out of version control.
2. In Figma Desktop, import the bridge plugin's `manifest.json` via **Plugins → Development → Import plugin from manifest**. Open the design and run the plugin in that file.
3. Start Pi from the repository root, approve project trust if prompted, and use `/mcp` to confirm `figma-bridge` is connected. If Pi was already running, use `/reload` first.
4. Copy a link to a specific Figma frame and give it to Pi. Keep the plugin running while Pi reads the design.

## Screenshot

<img width="588" height="565" alt="image" src="https://private-user-images.githubusercontent.com/16504121/711436416-4ec8d25c-6626-4a7f-9f06-816059ed6a58.png?jwt=eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJnaXRodWIuY29tIiwiYXVkIjoicmF3LmdpdGh1YnVzZXJjb250ZW50LmNvbSIsImtleSI6ImtleTUiLCJleHAiOjE3OTUwNTIxODMsIm5iZiI6MTc5NTA1MTg4MywicGF0aCI6Ii8xNjUwNDEyMS83MTE0MzY0MTYtNGVjOGQyNWMtNjYyNi00YTdmLTlmMDYtODE2MDU5ZWQ2YTU4LnBuZz9YLUFtei1BbGdvcml0aG09QVdTNC1ITUFDLVNIQTI1NiZYLUFtei1DcmVkZW50aWFsPUFLSUFWQ09EWUxTQTUzUFFLNFpBJTJGMjAyNjExMTklMkZ1cy1lYXN0LTElMkZzMyUyRmF3czRfcmVxdWVzdCZYLUFtei1EYXRlPTIwMjYxMTE5VDAxMzEyM1omWC1BbXotRXhwaXJlcz0zMDAmWC1BbXotU2lnbmF0dXJlPWYwMjkyYzkwYjExOGZjNDZkYjc0ZmNiMDljN2YxNzRjNzQxNjg2NGNhNTFlMWU5OGU4OGIyNDE4Y2NhNjgzNmImWC1BbXotU2lnbmVkSGVhZGVycz1ob3N0JnJlc3BvbnNlLWNvbnRlbnQtdHlwZT1pbWFnZSUyRnBuZyJ9.uy6LdIwELasj6lXzYvfJuqeMBpJSvWn8yoIotEUIqYI" />
