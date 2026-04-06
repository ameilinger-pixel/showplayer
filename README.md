# Showplayer QLab (Standalone)

Cross-platform audio show playback app (Electron + React). **Standalone:** its own Git repo only — not part of base44 or any monorepo. **Do not** clone this repository into a subfolder of itself (e.g. no nested `showplayer/` with another `.git`). Open **this folder** as the project root in your editor and in GitHub Desktop.

## Features included

- Audio cue list with load/add/select
- GO, pause, stop, next, previous transport
- Trim, loop, fade fields in cue inspector
- Vamp loop region support
- Keyboard controls (Space, P, S, Arrow Up/Down)
- MIDI input mapping (note-based transport triggers)
- OSC text command bridge (websocket endpoint)
- Timecode trigger field per cue
- Audio output device routing per cue
- Electron desktop shell + packaging config (macOS/Windows)
- Basic transport regression tests via Vitest

## Run

```bash
npm install
npm run dev:desktop
```

## Build installers

```bash
npm run build:desktop
```
