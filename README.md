# Showplayer QLab (Standalone)

Cross-platform audio show playback app (Electron + React). **Not part of the base44 app** — no shared source or npm workspace with that project. Treat this directory as its own repo and editor workspace.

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
