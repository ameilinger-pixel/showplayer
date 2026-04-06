import React, { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuid } from 'uuid';
import { computeFadeGain, computeHardEnd, shouldEnterVamp } from './transportMath';
import WaveformEditor from './WaveformEditor';

const STORE_KEY = 'showplayer-qlab-workspace-v1';
const RECOMMENDED_AUDIO_EXTENSIONS = new Set(['aiff', 'aif', 'wav', 'caf', 'aac', 'mp4', 'm4a']);

function getExtension(name = '') {
  const match = String(name).toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}

function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function buildSliceSegments(cue, durationSeconds) {
  const duration = Number(durationSeconds) || 0;
  if (!duration) return [];
  const trimIn = Math.max(0, Number(cue?.trimIn || 0));
  const trimEnd = Math.max(trimIn, duration - Math.max(0, Number(cue?.trimOut || 0)));
  const markers = (cue?.slices || [])
    .map((s) => Number(s))
    .filter((s) => Number.isFinite(s) && s > trimIn && s < trimEnd)
    .sort((a, b) => a - b);
  const boundaries = [trimIn, ...markers, trimEnd];
  const segments = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    segments.push({ index: i, start: boundaries[i], end: boundaries[i + 1] });
  }
  return segments;
}

function parseSliceCount(rawValue) {
  if (typeof rawValue === 'string' && /[a-z]/i.test(rawValue)) return Infinity;
  const n = Number(rawValue);
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.floor(n));
}

function normalizeSlicePlayCounts(cue, segmentLength) {
  const existing = Array.isArray(cue?.slicePlayCounts) ? cue.slicePlayCounts : [];
  const out = new Array(segmentLength).fill('1');
  for (let i = 0; i < segmentLength; i += 1) {
    if (existing[i] !== undefined && existing[i] !== null && existing[i] !== '') {
      out[i] = String(existing[i]);
    }
  }
  return out;
}

function blankCue(index) {
  return {
    id: uuid(),
    cueNumber: String(index),
    name: `Cue ${index}`,
    cueType: 'audio',
    fileUrl: '',
    trimIn: 0,
    trimOut: 0,
    fadeIn: 0,
    fadeOut: 0,
    gain: 1,
    loopMode: 'none',
    loopCount: 0,
    preWait: 0,
    postWait: 0,
    vampEnabled: false,
    vampStart: 0,
    vampEnd: 0,
    timecodeTrigger: null,
    outputDeviceId: 'default',
    outputPatch: 'default',
    durationSeconds: 0,
    autoFollow: false,
    sourceFileName: '',
    playCount: 1,
    continueMode: 'do_nothing',
    slices: [],
    slicePlayCounts: ['1'],
    rate: 1,
    pan: 0,
    startBehavior: 'restart',
    targetCueId: '',
    targetMode: 'all',
    devampMode: 'slice',
    devampStartNext: false,
    devampStopTarget: false,
    groupMode: 'sequential',
    groupCueIds: [],
    memoText: '',
    disabled: false,
    cartSlot: null,
  };
}

function blankCueList(title = 'Main Cue List') {
  return {
    id: uuid(),
    title,
    cues: [blankCue(1)],
  };
}

function blankCart(title = 'Main Cart', slots = 12) {
  return {
    id: uuid(),
    title,
    slots: new Array(slots).fill(null), // { cueListId, cueId } | null
  };
}

export default function App() {
  const [workspace, setWorkspace] = useState(() => {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed.cueLists) || !parsed.cueLists.length) throw new Error('invalid');
        if (!Array.isArray(parsed.carts) || !parsed.carts.length) {
          const cart = blankCart('Main Cart');
          return { ...parsed, carts: [cart], activeCartId: cart.id };
        }
        if (!parsed.activeCartId) {
          return { ...parsed, activeCartId: parsed.carts[0].id };
        }
        return parsed;
      } catch {
        // fall through to default workspace
      }
    }
    const list = blankCueList('Main Cue List');
    const cart = blankCart('Main Cart');
    return { activeCueListId: list.id, cueLists: [list], activeCartId: cart.id, carts: [cart] };
  });
  const activeCueList = useMemo(
    () => workspace.cueLists.find((l) => l.id === workspace.activeCueListId) || workspace.cueLists[0],
    [workspace]
  );
  const cues = activeCueList?.cues || [];
  const [selectedCueId, setSelectedCueId] = useState(cues[0]?.id ?? null);
  const [playheadCueId, setPlayheadCueId] = useState(cues[0]?.id ?? null);
  const [timecode, setTimecode] = useState(0);
  const [oscUrl, setOscUrl] = useState('ws://localhost:53000');
  const [status, setStatus] = useState('idle');
  const [outputs, setOutputs] = useState([{ deviceId: 'default', label: 'System Default' }]);
  const [activeInspectorTab, setActiveInspectorTab] = useState('timeLoops');
  const [showMode, setShowMode] = useState(false);
  const [showSidebarPanel, setShowSidebarPanel] = useState(true);
  const [dragActive, setDragActive] = useState(false);
  const [cueContextMenu, setCueContextMenu] = useState(null); // {x,y,cueId}
  const [showModeLock, setShowModeLock] = useState(false);
  const [masterVolume, setMasterVolume] = useState(0.9);
  const [playbackClock, setPlaybackClock] = useState({ current: 0, duration: 0 });
  const [seekOnWaveformClick, setSeekOnWaveformClick] = useState(true);
  const activePlayersRef = useRef([]);
  const undoPastRef = useRef([]);
  const undoFutureRef = useRef([]);
  const importShowfileRef = useRef(null);
  const cueContextMenuRef = useRef(null);

  const selected = useMemo(() => cues.find((c) => c.id === selectedCueId) || null, [cues, selectedCueId]);
  const playheadCue = useMemo(() => cues.find((c) => c.id === playheadCueId) || null, [cues, playheadCueId]);
  const nextCue = useMemo(() => {
    const idx = cues.findIndex((c) => c.id === playheadCueId);
    if (idx < 0) return null;
    for (let i = idx + 1; i < cues.length; i += 1) {
      if (!cues[i].disabled) return cues[i];
    }
    return null;
  }, [cues, playheadCueId]);
  const selectedWarnings = useMemo(() => {
    if (!selected) return [];
    if (selected.cueType !== 'audio') return [];
    const warnings = [];
    if (!selected.fileUrl) warnings.push('No audio file selected.');
    if (!selected.outputPatch || selected.outputPatch === 'unpatched') warnings.push('No audio output patch assigned.');
    const ext = getExtension(selected.sourceFileName || selected.name);
    if (ext === 'mp3') warnings.push('MP3 may introduce variable decode delay; WAV/AIFF/CAF/AAC/M4A recommended for precise timing.');
    else if (ext && !RECOMMENDED_AUDIO_EXTENSIONS.has(ext)) warnings.push('Format is supported by browser/OS, but QLab-style timing reliability is best with WAV/AIFF/CAF/AAC/M4A.');
    return warnings;
  }, [selected]);
  const preflight = useMemo(() => {
    const audioCues = cues.filter((c) => c.cueType === 'audio');
    const missingFile = audioCues.filter((c) => !c.fileUrl).length;
    const unpatched = audioCues.filter((c) => !c.outputPatch || c.outputPatch === 'unpatched').length;
    return {
      missingFile,
      unpatched,
      ready: missingFile === 0 && unpatched === 0 && audioCues.length > 0,
    };
  }, [cues]);

  useEffect(() => {
    const current = cues.find((c) => c.id === playheadCueId);
    if (current && !current.disabled) return;
    const firstEnabled = cues.find((c) => !c.disabled) || cues[0] || null;
    setPlayheadCueId(firstEnabled?.id || null);
  }, [cues, playheadCueId]);

  useEffect(() => {
    localStorage.setItem(STORE_KEY, JSON.stringify(workspace));
  }, [workspace]);

  useEffect(() => {
    // Recover file URLs from stored absolute paths when possible.
    const needsRelink = cues.some((cue) => !cue.fileUrl && cue.mediaPath);
    if (!needsRelink) return;
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((list) => {
        if (list.id !== prev.activeCueListId) return list;
        return {
          ...list,
          cues: list.cues.map((cue) => {
            if (!cue.fileUrl && cue.mediaPath) {
              return { ...cue, fileUrl: `file://${cue.mediaPath}` };
            }
            return cue;
          }),
        };
      }),
    }), { recordUndo: false });
  }, [cues]);

  useEffect(() => {
    const closeMenu = (e) => {
      if (e.button !== 0) return; // keep context menu open for right/two-finger clicks
      if (cueContextMenuRef.current && cueContextMenuRef.current.contains(e.target)) return;
      setCueContextMenu(null);
    };
    window.addEventListener('pointerdown', closeMenu);
    return () => window.removeEventListener('pointerdown', closeMenu);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setTimecode((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const due = cues.find((c) => c.timecodeTrigger != null && Number(c.timecodeTrigger) === timecode);
    if (due) {
      setSelectedCueId(due.id);
      setPlayheadCueId(due.id);
      void go(due.id);
    }
  }, [cues, timecode]);

  useEffect(() => {
    let ws;
    try {
      ws = new WebSocket(oscUrl);
      ws.onmessage = (evt) => {
        const msg = String(evt.data || '').trim();
        if (msg === '/go') void go();
        if (msg === '/pause') pause();
        if (msg === '/stop') stop();
        if (msg === '/next') void next();
        if (msg === '/prev') void previous();
      };
    } catch {
      // optional OSC bridge
    }
    return () => ws?.close();
  }, [oscUrl, selectedCueId, cues]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.target && ['INPUT', 'SELECT'].includes(e.target.tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') || ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'z')) {
        e.preventDefault();
        redo();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        void go();
      } else if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        void go(undefined, true);
      } else if (e.key.toLowerCase() === 'p') {
        pause();
      } else if (e.key.toLowerCase() === 's') {
        stop();
      } else if (e.key === 'ArrowDown') {
        void next();
      } else if (e.key === 'ArrowUp') {
        void previous();
      } else if (e.shiftKey && e.key.toLowerCase() === 'i') {
        const a = activePlayersRef.current.find((p) => p.cueId === selectedCueId)?.audio;
        if (selected && a) updateCue(selected.id, { trimIn: Number(Number(a.currentTime || 0).toFixed(3)) });
      } else if (e.shiftKey && e.key.toLowerCase() === 'o') {
        const a = activePlayersRef.current.find((p) => p.cueId === selectedCueId)?.audio;
        if (selected && a && Number.isFinite(a.duration)) {
          const trimOut = Math.max(0, Number(a.duration) - Number(a.currentTime || 0));
          updateCue(selected.id, { trimOut: Number(trimOut.toFixed(3)) });
        }
      } else if (e.key === 'Delete' || (e.key === 'Backspace' && !e.metaKey && !e.ctrlKey)) {
        e.preventDefault();
        removeSelectedCue();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedCueId, playheadCueId, cues]);

  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then((devices) => {
      const out = devices.filter((d) => d.kind === 'audiooutput');
      if (out.length) setOutputs([{ deviceId: 'default', label: 'System Default' }, ...out]);
    }).catch(() => {});
  }, []);

  function getCueById(cueId) {
    return cues.find((c) => c.id === cueId) || null;
  }

  function getCueIndex(cueId) {
    return cues.findIndex((c) => c.id === cueId);
  }

  function findNextPlayableCue(fromCueId) {
    const start = Math.max(-1, getCueIndex(fromCueId));
    for (let i = start + 1; i < cues.length; i += 1) {
      if (!cues[i].disabled) return cues[i];
    }
    return null;
  }

  function findPreviousPlayableCue(fromCueId) {
    const start = getCueIndex(fromCueId);
    for (let i = Math.max(0, start - 1); i >= 0; i -= 1) {
      if (!cues[i].disabled) return cues[i];
    }
    return null;
  }

  function resolveCueRef(ref) {
    const needle = String(ref || '').trim();
    if (!needle) return null;
    return cues.find((c) => c.id === needle || c.cueNumber === needle || c.name === needle) || null;
  }

  function getTargetPlayers(targetCueId, targetMode = 'all') {
    if (targetMode === 'all' || !targetCueId) return activePlayersRef.current;
    return activePlayersRef.current.filter((p) => (
      p.cueId === targetCueId
      || p.cueSnapshot?.cueNumber === targetCueId
      || p.cueSnapshot?.name === targetCueId
    ));
  }

  function applyPan(audio, pan) {
    if (!audio) return;
    if ('pan' in audio) {
      audio.pan = Number(pan || 0);
      return;
    }
    audio.volume = Math.max(0, Math.min(1, audio.volume));
  }

  function releaseVamp(cueId = playheadCueId, continueNext = false) {
    const cue = getCueById(cueId);
    if (!cue) return;
    activePlayersRef.current.forEach((runtime) => {
      if (runtime.cueId !== cueId || runtime.finished) return;
      runtime.vampReleased = true;
      runtime.releaseContinueNext = !!continueNext;
      runtime.releaseHandled = false;
    });
    setStatus('playing');
  }

  async function startAudioCue(cue, previewOnly = false) {
    if (!cue?.fileUrl) return;
    if (cue.startBehavior === 'resume') {
      const existing = activePlayersRef.current.find((p) => p.cueId === cue.id && !p.finished);
      if (existing) {
        try {
          await existing.audio.play();
          setStatus('playing');
          return existing;
        } catch {
          // fallback to new instance
        }
      }
    }
    const audio = new Audio(cue.fileUrl);
    audio.preload = 'auto';
    if (cue.startBehavior !== 'resume') {
      audio.currentTime = Number(cue.trimIn || 0);
    }
    audio.playbackRate = Math.max(0.03, Number(cue.rate || 1));
    audio.volume = Math.max(0, Math.min(1, masterVolume * Math.max(0, Math.min(2, Number(cue.gain ?? 1)))));
    applyPan(audio, cue.pan);
    if (cue.outputDeviceId !== 'default' && typeof audio.setSinkId === 'function') {
      try {
        await audio.setSinkId(cue.outputDeviceId);
      } catch {
        // sink selection not supported on some environments
      }
    }
    const runtime = {
      id: uuid(),
      cueId: cue.id,
      cueSnapshot: { ...cue },
      audio,
      previewOnly: !!previewOnly,
      loopRun: 0,
      sliceRuntime: { segmentIndex: -1, passes: 1 },
      devampRequest: null,
      vampReleased: false,
      releaseContinueNext: false,
      releaseHandled: false,
      finished: false,
    };
    activePlayersRef.current.push(runtime);
    const run = async () => {
      try {
        await audio.play();
        setStatus('playing');
      } catch {
        runtime.finished = true;
      }
    };
    if (Number(cue.preWait) > 0) window.setTimeout(() => void run(), Number(cue.preWait) * 1000);
    else await run();
    return runtime;
  }

  function waitForRuntimeToFinish(runtime) {
    return new Promise((resolve) => {
      const timer = window.setInterval(() => {
        if (!runtime || runtime.finished) {
          window.clearInterval(timer);
          resolve();
        }
      }, 40);
    });
  }

  async function executeCue(cue, previewOnly = false, depth = 0, waitForEnd = false) {
    if (!cue || depth > 6) return;
    if (cue.disabled) return;
    const cueType = cue.cueType || 'audio';
    if (cueType === 'audio') {
      const runtime = await startAudioCue(cue, previewOnly);
      if (waitForEnd && runtime) await waitForRuntimeToFinish(runtime);
      return;
    }
    if (cueType === 'memo') return;
    if (cueType === 'stop') {
      getTargetPlayers(cue.targetCueId, cue.targetMode).forEach((p) => {
        p.audio.pause();
        p.finished = true;
      });
      return;
    }
    if (cueType === 'pause') {
      getTargetPlayers(cue.targetCueId, cue.targetMode).forEach((p) => p.audio.pause());
      setStatus('paused');
      return;
    }
    if (cueType === 'resume') {
      await Promise.all(getTargetPlayers(cue.targetCueId, cue.targetMode).map(async (p) => {
        try {
          await p.audio.play();
        } catch {}
      }));
      setStatus('playing');
      return;
    }
    if (cueType === 'reset') {
      getTargetPlayers(cue.targetCueId, cue.targetMode).forEach((p) => { p.audio.currentTime = Number(p.cueSnapshot.trimIn || 0); });
      return;
    }
    if (cueType === 'fade') {
      const targets = getTargetPlayers(cue.targetCueId, cue.targetMode);
      const duration = Math.max(0.01, Number(cue.fadeOut || 1));
      const steps = 20;
      const stepMs = (duration * 1000) / steps;
      targets.forEach((p) => {
        const startVolume = p.audio.volume;
        for (let i = 1; i <= steps; i += 1) {
          window.setTimeout(() => {
            if (p.finished) return;
            p.audio.volume = Math.max(0, startVolume * (1 - (i / steps)));
            if (i === steps) {
              p.audio.pause();
              p.finished = true;
            }
          }, stepMs * i);
        }
      });
      return;
    }
    if (cueType === 'group') {
      const children = (cue.groupCueIds || [])
        .map((id) => resolveCueRef(id))
        .filter(Boolean);
      if (!children.length) return;
      if (cue.groupMode === 'parallel') {
        await Promise.all(children.map((child) => executeCue(child, previewOnly, depth + 1, false)));
      } else {
        for (const child of children) {
          await executeCue(child, previewOnly, depth + 1, true);
        }
      }
      return;
    }
    if (cueType === 'devamp') {
      const mode = cue.devampMode || 'slice';
      const startNext = !!cue.devampStartNext;
      const stopTarget = !!cue.devampStopTarget && startNext;
      const nextFromDevamp = startNext ? findNextPlayableCue(cue.id) : null;
      getTargetPlayers(cue.targetCueId, cue.targetMode || 'single').forEach((p) => {
        if (p.finished) return;
        p.devampRequest = {
          mode,
          startNext,
          stopTarget,
          nextCueId: nextFromDevamp?.id || null,
          consumed: false,
        };
      });
    }
  }

  useEffect(() => {
    const interval = window.setInterval(() => {
      const active = activePlayersRef.current.filter((p) => !p.finished);
      if (!active.length) {
        setStatus((s) => (s === 'paused' ? 'paused' : 'idle'));
        setPlaybackClock({ current: 0, duration: 0 });
        activePlayersRef.current = [];
        return;
      }
      active.forEach((runtime) => {
        const cue = getCueById(runtime.cueId) || runtime.cueSnapshot;
        const audio = runtime.audio;
        if (!audio || runtime.finished) return;
        if (audio.ended) {
          runtime.finished = true;
          return;
        }
        const hardEndForClock = computeHardEnd(audio.duration, cue.trimOut);
        const fadeGain = computeFadeGain(
          audio.currentTime,
          Number(cue.trimIn || 0),
          hardEndForClock,
          Number(cue.fadeIn || 0),
          Number(cue.fadeOut || 0)
        );
        if (Number.isFinite(fadeGain)) {
          const cueGain = Math.max(0, Math.min(2, Number(cue.gain ?? 1)));
          audio.volume = Math.max(0, Math.min(1, fadeGain * masterVolume * cueGain));
        }
        const segments = buildSliceSegments(cue, audio.duration);
        if (segments.length) {
          const t = audio.currentTime;
          const currentIndex = segments.findIndex((seg) => t >= seg.start && t < seg.end);
          const safeIndex = currentIndex >= 0 ? currentIndex : segments.length - 1;
          const seg = segments[safeIndex];
          const counts = normalizeSlicePlayCounts(cue, segments.length);
          const loopLimit = parseSliceCount(counts[safeIndex]);
          if (runtime.sliceRuntime.segmentIndex !== safeIndex) {
            runtime.sliceRuntime.segmentIndex = safeIndex;
            runtime.sliceRuntime.passes = 1;
          }
          const atSliceEnd = t >= (seg.end - 0.01);
          if (runtime.devampRequest && !runtime.devampRequest.consumed && runtime.devampRequest.mode === 'slice' && atSliceEnd) {
            runtime.devampRequest.consumed = true;
            runtime.vampReleased = true;
            if (runtime.devampRequest.stopTarget) {
              runtime.finished = true;
              audio.pause();
            } else {
              audio.currentTime = Math.max(seg.end + 0.01, Number(cue.vampEnd || 0) + 0.01);
            }
            if (runtime.devampRequest.startNext && runtime.devampRequest.nextCueId) {
              const toStart = getCueById(runtime.devampRequest.nextCueId);
              if (toStart) void executeCue(toStart, false);
            }
            return;
          }
          if (atSliceEnd) {
            if (loopLimit === 0 && safeIndex + 1 < segments.length) {
              audio.currentTime = segments[safeIndex + 1].start + 0.001;
              runtime.sliceRuntime.segmentIndex = safeIndex + 1;
              runtime.sliceRuntime.passes = 1;
              return;
            }
            if (loopLimit === Infinity || runtime.sliceRuntime.passes < loopLimit) {
              runtime.sliceRuntime.passes += 1;
              audio.currentTime = seg.start + 0.001;
              return;
            }
          }
        }
        if (!runtime.vampReleased && shouldEnterVamp(audio.currentTime, cue.vampEnabled, cue.vampStart, cue.vampEnd)) {
          audio.currentTime = Number(cue.vampStart) || 0;
          setStatus('vamping');
          return;
        }
        if (
          runtime.vampReleased
          && runtime.releaseContinueNext
          && !runtime.releaseHandled
          && Number(cue.vampEnd || 0) > Number(cue.vampStart || 0)
          && audio.currentTime >= Number(cue.vampEnd || 0)
        ) {
          runtime.releaseHandled = true;
          const autoNext = findNextPlayableCue(cue.id);
          if (autoNext) {
            setPlayheadCueId(autoNext.id);
            void executeCue(autoNext, false);
          }
        }
        const hardEnd = computeHardEnd(audio.duration, cue.trimOut);
        if (runtime.devampRequest && !runtime.devampRequest.consumed && runtime.devampRequest.mode === 'cue' && hardEnd > 0 && audio.currentTime >= hardEnd) {
          runtime.devampRequest.consumed = true;
          runtime.finished = true;
          audio.pause();
          if (runtime.devampRequest.startNext && runtime.devampRequest.nextCueId) {
            const toStart = getCueById(runtime.devampRequest.nextCueId);
            if (toStart) void executeCue(toStart, false);
          }
          return;
        }
        if (hardEnd > 0 && audio.currentTime >= hardEnd) {
          const explicitLoopCount = cue.loopMode === 'count' ? Number(cue.loopCount || 0) : 0;
          const playCountLoops = Math.max(0, Number(cue.playCount || 1) - 1);
          const totalLoops = explicitLoopCount + playCountLoops;
          if ((cue.loopMode === 'count' || Number(cue.playCount || 1) > 1) && runtime.loopRun < totalLoops) {
            runtime.loopRun += 1;
            audio.currentTime = Number(cue.trimIn || 0);
            return;
          }
          runtime.finished = true;
          audio.pause();
          const shouldFollow = (cue.continueMode === 'auto_follow' || !!cue.autoFollow) && !runtime.previewOnly;
          if (shouldFollow) {
            const autoNext = findNextPlayableCue(cue.id);
            if (autoNext) {
              window.setTimeout(() => {
                setPlayheadCueId(autoNext.id);
                void executeCue(autoNext, false);
              }, Number(cue.postWait || 0) * 1000);
            }
          }
        }
      });
      const selectedRuntime = active.find((p) => p.cueId === selectedCueId) || active[0];
      if (selectedRuntime) {
        const cue = getCueById(selectedRuntime.cueId) || selectedRuntime.cueSnapshot;
        const hardEndForClock = computeHardEnd(selectedRuntime.audio.duration, cue.trimOut);
        setPlaybackClock({
          current: Number(selectedRuntime.audio.currentTime || 0),
          duration: hardEndForClock > 0 ? hardEndForClock : Number(selectedRuntime.audio.duration || 0),
        });
      }
      activePlayersRef.current = active;
      if (active.some((p) => !p.audio.paused)) setStatus((s) => (s === 'vamping' ? 'vamping' : 'playing'));
    }, 50);
    return () => window.clearInterval(interval);
  }, [cues, selectedCueId, masterVolume]);

  async function go(explicitCueId, previewOnly = false) {
    const cueId = explicitCueId || playheadCueId || selectedCueId;
    let cue = getCueById(cueId);
    if (cue?.disabled) cue = findNextPlayableCue(cue.id);
    if (!cue) return;
    if (!explicitCueId && cue.cueType === 'audio') {
      const active = activePlayersRef.current.find((p) => p.cueId === cue.id && !p.finished);
      if (active && cue.vampEnabled && !active.vampReleased) {
        releaseVamp(cue.id, false);
        return;
      }
    }
    setPlayheadCueId(cue.id);
    if (explicitCueId) setSelectedCueId(cue.id);
    await executeCue(cue, previewOnly);
  }

  function pause() {
    activePlayersRef.current.forEach((p) => p.audio.pause());
    setStatus('paused');
  }

  function stop(reset = true) {
    activePlayersRef.current.forEach((p) => {
      p.audio.pause();
      if (reset) p.audio.currentTime = Number(p.cueSnapshot.trimIn || 0);
      p.finished = true;
    });
    activePlayersRef.current = [];
    setPlaybackClock({ current: 0, duration: 0 });
    setStatus('idle');
  }

  async function next() {
    const nextPlayable = findNextPlayableCue(playheadCueId || selectedCueId);
    if (nextPlayable) {
      setPlayheadCueId(nextPlayable.id);
      await go(nextPlayable.id);
    }
  }

  async function previous() {
    const prevPlayable = findPreviousPlayableCue(playheadCueId || selectedCueId);
    if (prevPlayable) {
      setPlayheadCueId(prevPlayable.id);
      await go(prevPlayable.id);
    }
  }

  function updateCue(id, patch) {
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((list) => {
        if (list.id !== prev.activeCueListId) return list;
        return {
          ...list,
          cues: list.cues.map((cue) => (cue.id === id ? { ...cue, ...patch } : cue)),
        };
      }),
    }));
  }

  function renumber(nextCues) {
    return nextCues.map((c, i) => ({ ...c, cueNumber: String(i + 1) }));
  }

  function removeCueById(cueId) {
    if (!cueId) return;
    let first = null;
    applyWorkspace((prev) => {
      const nextLists = prev.cueLists.map((list) => {
        if (list.id !== prev.activeCueListId) return list;
        const filtered = list.cues.filter((c) => c.id !== cueId);
        const renumbered = renumber(filtered);
        first = renumbered.find((c) => !c.disabled)?.id || renumbered[0]?.id || null;
        return { ...list, cues: renumbered };
      });
      return { ...prev, cueLists: nextLists };
    });
    setSelectedCueId(first);
    setPlayheadCueId(first);
  }

  function removeSelectedCue() {
    if (!selected) return;
    removeCueById(selected.id);
  }

  function renumberActiveCueList() {
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((l) => (l.id === prev.activeCueListId ? { ...l, cues: renumber(l.cues) } : l)),
    }));
  }

  function exportShowfile() {
    const blob = new Blob([JSON.stringify(workspace, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'showplayer-showfile.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function importShowfileFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = ensureWorkspaceShape(JSON.parse(String(reader.result || '{}')));
        if (parsed && Array.isArray(parsed.cueLists) && parsed.cueLists.length) {
          setWorkspace(parsed);
          const list = parsed.cueLists.find((l) => l.id === parsed.activeCueListId) || parsed.cueLists[0];
          const first = list?.cues?.find((c) => !c.disabled)?.id || list?.cues?.[0]?.id || null;
          setSelectedCueId(first);
          setPlayheadCueId(first);
        }
      } catch {
        // invalid showfile ignored
      }
    };
    reader.readAsText(file);
  }

  function addCueFromFile(file) {
    const id = uuid();
    const index = cues.length + 1;
    const url = URL.createObjectURL(file);
    const cue = {
      ...blankCue(index),
      id,
      name: file.name.replace(/\.[^.]+$/, ''),
      sourceFileName: file.name,
      mediaPath: '',
      fileUrl: url,
    };
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((list) => {
        if (list.id !== prev.activeCueListId) return list;
        return { ...list, cues: renumber([...list.cues, cue]) };
      }),
    }));
    setSelectedCueId(id);
    setPlayheadCueId(id);
  }

  function addCuesFromFiles(files) {
    const items = Array.from(files || []).filter((f) => String(f.type || '').startsWith('audio/'));
    if (!items.length) return;
    const appended = items.map((file, idx) => {
      const id = uuid();
      const baseIndex = cues.length + idx + 1;
      return {
        ...blankCue(baseIndex),
        id,
        name: file.name.replace(/\.[^.]+$/, ''),
        sourceFileName: file.name,
        mediaPath: '',
        fileUrl: URL.createObjectURL(file),
      };
    });
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((list) => {
        if (list.id !== prev.activeCueListId) return list;
        return { ...list, cues: renumber([...list.cues, ...appended]) };
      }),
    }));
    const firstNew = appended.find((c) => !c.disabled)?.id || appended[0]?.id || selectedCueId;
    setSelectedCueId(firstNew);
    setPlayheadCueId(firstNew);
  }

  function onDropReorder(dragId, dropId) {
    if (!dragId || !dropId || dragId === dropId) return;
    const list = cues.slice();
    const from = list.findIndex((c) => c.id === dragId);
    const to = list.findIndex((c) => c.id === dropId);
    if (from < 0 || to < 0) return;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((l) => (l.id === prev.activeCueListId ? { ...l, cues: renumber(list) } : l)),
    }));
    setSelectedCueId(moved.id);
    setPlayheadCueId(moved.id);
  }

  function setActiveCueList(id) {
    setWorkspace((prev) => ({ ...prev, activeCueListId: id }));
    const list = workspace.cueLists.find((l) => l.id === id);
    const first = list?.cues?.find((c) => !c.disabled)?.id || list?.cues?.[0]?.id || null;
    setSelectedCueId(first);
    setPlayheadCueId(first);
  }

  function createCueList() {
    const list = blankCueList(`Cue List ${workspace.cueLists.length + 1}`);
    applyWorkspace((prev) => ({ ...prev, activeCueListId: list.id, cueLists: [...prev.cueLists, list] }));
    const first = list.cues.find((c) => !c.disabled)?.id || list.cues[0]?.id || null;
    setSelectedCueId(first);
    setPlayheadCueId(first);
  }

  function duplicateCueList() {
    if (!activeCueList) return;
    const copied = {
      id: uuid(),
      title: `${activeCueList.title} Copy`,
      cues: activeCueList.cues.map((c) => ({ ...c, id: uuid() })),
    };
    applyWorkspace((prev) => ({ ...prev, activeCueListId: copied.id, cueLists: [...prev.cueLists, copied] }));
    const first = copied.cues.find((c) => !c.disabled)?.id || copied.cues[0]?.id || null;
    setSelectedCueId(first);
    setPlayheadCueId(first);
  }

  function deleteCueList() {
    if (workspace.cueLists.length <= 1) return;
    const remaining = workspace.cueLists.filter((l) => l.id !== workspace.activeCueListId);
    const nextActive = remaining[0];
    applyWorkspace((prev) => ({ ...prev, activeCueListId: nextActive.id, cueLists: remaining }));
    const first = nextActive.cues.find((c) => !c.disabled)?.id || nextActive.cues[0]?.id || null;
    setSelectedCueId(first);
    setPlayheadCueId(first);
  }

  function fadeAll() {
    const targets = activePlayersRef.current.filter((p) => !p.finished);
    if (!targets.length) return;
    const steps = 12;
    const stepMs = 80;
    targets.forEach((player) => {
      const start = player.audio.volume ?? 1;
      for (let i = 1; i <= steps; i += 1) {
        window.setTimeout(() => {
          if (player.finished) return;
          player.audio.volume = Math.max(0, start * (1 - (i / steps)));
          if (i === steps) {
            player.audio.pause();
            player.finished = true;
          }
        }, stepMs * i);
      }
    });
  }

  function ensureWorkspaceShape(nextWorkspace) {
    const withLists = Array.isArray(nextWorkspace?.cueLists) && nextWorkspace.cueLists.length
      ? nextWorkspace
      : { ...nextWorkspace, cueLists: [blankCueList('Main Cue List')] };
    const normalized = {
      ...withLists,
      cueLists: (withLists.cueLists || []).map((list) => ({
        ...list,
        cues: (list.cues || []).map((cue, idx) => ({
          ...blankCue(idx + 1),
          ...cue,
          cueType: cue.cueType || 'audio',
        })),
      })),
    };
    if (!Array.isArray(normalized.carts) || !normalized.carts.length) {
      const cart = blankCart('Main Cart');
      return { ...normalized, carts: [cart], activeCartId: cart.id };
    }
    if (!normalized.activeCartId) {
      return { ...normalized, activeCartId: normalized.carts[0].id };
    }
    return normalized;
  }

  function applyWorkspace(updater, { recordUndo = true } = {}) {
    setWorkspace((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (recordUndo) {
        undoPastRef.current.push(prev);
        if (undoPastRef.current.length > 200) undoPastRef.current.shift();
        undoFutureRef.current = [];
      }
      return next;
    });
  }

  function undo() {
    if (!undoPastRef.current.length) return;
    setWorkspace((prev) => {
      const last = undoPastRef.current.pop();
      undoFutureRef.current.push(prev);
      return last;
    });
  }

  function redo() {
    if (!undoFutureRef.current.length) return;
    setWorkspace((prev) => {
      const next = undoFutureRef.current.pop();
      undoPastRef.current.push(prev);
      return next;
    });
  }

  function openCueContextMenu(e, cueId) {
    e.preventDefault();
    e.stopPropagation();
    setSelectedCueId(cueId);
    const menuWidth = 220;
    const menuHeight = 150;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    setCueContextMenu({ x, y, cueId });
  }

  // Cart slots intentionally removed from surface UI for a cleaner cue-list workflow.

  function seekToSeconds(seconds) {
    const player = activePlayersRef.current.find((p) => p.cueId === selectedCueId);
    const audio = player?.audio;
    if (!audio) return;
    const cue = cues.find((c) => c.id === selectedCueId);
    if (!cue) return;
    const hardEnd = computeHardEnd(audio.duration, cue.trimOut);
    const start = Number(cue.trimIn || 0);
    const end = hardEnd > 0 ? hardEnd : Number(audio.duration || 0);
    const clamped = Math.max(start, Math.min(end || start, Number(seconds) || 0));
    audio.currentTime = clamped;
    setPlaybackClock((prev) => ({ ...prev, current: clamped }));
  }

  const progressDuration = Math.max(0, Number(playbackClock.duration || 0));
  const progressCurrent = Math.max(0, Math.min(progressDuration || Number(playbackClock.current || 0), Number(playbackClock.current || 0)));
  const remainingSeconds = Math.max(0, progressDuration - progressCurrent);
  const progressPercent = progressDuration > 0 ? (progressCurrent / progressDuration) * 100 : 0;

  return (
    <main className={`app qlab ${showMode ? 'showMode' : ''}`}>
      <header className="titlebar">
        <div className="appname">
          Showplayer
          <div className="menuStrip">
            <details className="menuDropdown">
              <summary>File</summary>
              <div className="menuDropdownBody">
                <button onClick={() => importShowfileRef.current?.click()}>Import Showfile...</button>
                <button onClick={exportShowfile}>Export Showfile...</button>
              </div>
            </details>
            <details className="menuDropdown">
              <summary>Edit</summary>
              <div className="menuDropdownBody">
                <button onClick={undo}>Undo</button>
                <button onClick={redo}>Redo</button>
                <button onClick={renumberActiveCueList}>Renumber Cues</button>
                <button onClick={removeSelectedCue} disabled={!selected}>Delete Selected Cue</button>
              </div>
            </details>
            <details className="menuDropdown">
              <summary>Tools</summary>
              <div className="menuDropdownBody">
                <button onClick={() => void go(undefined, true)}>Preview Cue</button>
                <button
                  onClick={() => {
                    if (!selected) return;
                    releaseVamp(selected.id, true);
                  }}
                  disabled={!selected}
                >
                  Exit Vamp + Continue
                </button>
                <button onClick={() => selected && updateCue(selected.id, { rate: 0.5 })} disabled={!selected}>Rate 0.5x</button>
                <button onClick={() => selected && updateCue(selected.id, { rate: 1 })} disabled={!selected}>Rate 1x</button>
                <button onClick={() => setSeekOnWaveformClick((v) => !v)}>
                  {seekOnWaveformClick ? 'Waveform Click = Seek' : 'Waveform Click = Edit'}
                </button>
                <button
                  onClick={() => applyWorkspace((prev) => ({
                    ...prev,
                    cueLists: prev.cueLists.map((list) => {
                      if (list.id !== prev.activeCueListId) return list;
                      return {
                        ...list,
                        cues: list.cues.map((cue) => (
                          !cue.outputPatch || cue.outputPatch === 'unpatched'
                            ? { ...cue, outputPatch: 'default' }
                            : cue
                        )),
                      };
                    }),
                  }))}
                >
                  Fix Unpatched Cues
                </button>
                <button onClick={() => selected && void go(selected.id, true)} disabled={!selected}>Test Selected</button>
                <button
                  onClick={async () => {
                    if (!window.desktopBridge?.pickAudio || !selected) return;
                    const picked = await window.desktopBridge.pickAudio();
                    if (!picked) return;
                    updateCue(selected.id, { fileUrl: picked.fileUrl, mediaPath: picked.path, sourceFileName: picked.fileName });
                  }}
                  disabled={!selected}
                >
                  Relink Selected
                </button>
              </div>
            </details>
          </div>
        </div>
        <div className="workspace">
          <select
            value={workspace.activeCueListId}
            onChange={(e) => setActiveCueList(e.target.value)}
            style={{ minWidth: 280 }}
          >
            {workspace.cueLists.map((l) => (
              <option key={l.id} value={l.id}>{l.title}</option>
            ))}
          </select>
          <button onClick={createCueList} style={{ marginLeft: 6 }}>+</button>
          <button onClick={duplicateCueList} style={{ marginLeft: 6 }}>Duplicate</button>
          <button onClick={deleteCueList} style={{ marginLeft: 6 }}>Delete</button>
        </div>
        <div className="timecode">TC {new Date(timecode * 1000).toISOString().slice(11, 19)}</div>
      </header>

      <section className="topbar">
        <button className="goPad" onClick={() => void go()}>GO</button>
        <div className="cueTitleGroup">
          <input
            className="cueTitle"
            value={selected?.name || ''}
            onChange={(e) => selected && updateCue(selected.id, { name: e.target.value })}
            placeholder="Cue name"
          />
          <input
            className="notes"
            value={selected?.notes || ''}
            onChange={(e) => selected && updateCue(selected.id, { notes: e.target.value })}
            placeholder="Notes"
          />
          <div className="miniTransport">
            <button title="Previous cue" onClick={() => void previous()}>⏮</button>
            <button title="Pause" onClick={pause}>⏸</button>
            <button title="Go cue" className="accent" onClick={() => void go()}>▶</button>
            <button title="Next cue" onClick={() => void next()}>⏭</button>
            <button title="Panic stop" onClick={() => stop()}>⏹</button>
            <button
              title="Enable MIDI triggers"
              onClick={async () => {
                if (!navigator.requestMIDIAccess) return;
                const access = await navigator.requestMIDIAccess();
                access.inputs.forEach((input) => {
                  input.onmidimessage = (event) => {
                    const [statusByte, note] = event.data;
                    if ((statusByte & 0xf0) !== 0x90) return;
                    if (note === 60) void go();
                    if (note === 61) void next();
                    if (note === 62) void previous();
                    if (note === 63) pause();
                    if (note === 64) stop();
                  };
                });
              }}
            >
              MIDI
            </button>
          </div>
        </div>
      </section>

      <section className="controlsRow">
        <div className="transportPrimary">
          <button title="Previous cue" onClick={() => void previous()}>⏮</button>
          <button title="Pause" onClick={pause}>⏸</button>
          <button title="GO" className="goAction" onClick={() => void go()}>GO</button>
          <button title="Next cue" onClick={() => void next()}>⏭</button>
          <button title="Fade all" onClick={fadeAll}>Fade All</button>
          <button title="Panic stop" onClick={() => stop()}>⏹</button>
        </div>
        <span className={`status ${status}`}>{status.toUpperCase()}</span>
        <label className="volumeInline">
          Vol
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={masterVolume}
            onChange={(e) => setMasterVolume(Number(e.target.value))}
          />
          <span>{Math.round(masterVolume * 100)}%</span>
        </label>
        <button onClick={() => setShowMode((v) => !v)} className="chipBtn">
          {showMode ? 'Edit Mode' : 'Show Mode'}
        </button>
        <button onClick={() => setShowModeLock((v) => !v)} className="chipBtn">{showModeLock ? 'Locked' : 'Unlocked'}</button>
        <input
          className="oscInput compact"
          value={oscUrl}
          onChange={(e) => setOscUrl(e.target.value)}
          placeholder="OSC WS URL"
        />
      </section>

      <section className="nowRunningBar">
        <div className="nowRunningMeta">
          <strong>Current Cue:</strong> {playheadCue?.name || 'No cue selected'}
          {playheadCue?.vampEnabled ? <span className="vampPill">VAMP</span> : null}
          <span>Next Cue: {nextCue?.name || '—'}</span>
          <span>Active: {activePlayersRef.current.filter((p) => !p.finished).length}</span>
          <span>Elapsed {formatClock(progressCurrent)}</span>
          <span>Remaining {formatClock(remainingSeconds)}</span>
        </div>
        <input
          type="range"
          min={0}
          max={progressDuration || 0}
          step={0.01}
          value={progressCurrent}
          onChange={(e) => seekToSeconds(Number(e.target.value))}
        />
        <div className="trackTimelineControls">
          <label>
            Cue Gain
            <input
              type="range"
              min={0}
              max={2}
              step={0.01}
              value={Number(selected?.gain ?? 1)}
              onChange={(e) => selected && updateCue(selected.id, { gain: Number(e.target.value) })}
              disabled={!selected}
            />
          </label>
          <span>{Math.round(Number(selected?.gain ?? 1) * 100)}%</span>
          <button
            onClick={() => releaseVamp(playheadCueId, true)}
            disabled={!playheadCue?.vampEnabled}
          >
            Exit Vamp + Continue
          </button>
        </div>
        <div className="nowRunningPercent">{progressPercent.toFixed(0)}%</div>
      </section>

      {!!selectedWarnings.length && (
        <section className="warningBar">
          {selectedWarnings.map((warning) => (
            <div key={warning} className="warningItem">{warning}</div>
          ))}
        </section>
      )}
      <section className={`preflightBar ${preflight.ready ? 'ready' : ''}`}>
        <strong>{preflight.ready ? 'Ready to Run' : 'Needs Attention'}</strong>
        <span className="chip">{cues.length} cues</span>
        <span className="chip">{preflight.missingFile} missing</span>
        <span className="chip">{preflight.unpatched} unpatched</span>
      </section>

      <section className={`workspaceLayout ${showSidebarPanel ? '' : 'noSidebar'}`}>
        <div>
      <section
        className={`cueTable ${dragActive ? 'dragActive' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragActive) setDragActive(true);
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          if (!dragActive) setDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          if (e.currentTarget.contains(e.relatedTarget)) return;
          setDragActive(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          addCuesFromFiles(e.dataTransfer?.files);
        }}
      >
        <div className="cueTableHeader">
          <span>▶</span>
          <span>Num</span>
          <span>Name</span>
          <span>Target</span>
          <span>Pre-Wait</span>
          <span>Duration</span>
          <span>Post-Wait</span>
        </div>
        <div className="cueRows">
          {cues.map((cue) => {
            const dur = Number(cue.durationSeconds || 0);
            const durationLabel = cue.cueType === 'audio'
              ? (cue.fileUrl ? (dur ? new Date(dur * 1000).toISOString().slice(14, 19) : '--:--') : 'No file')
              : '--:--';
            return (
              <button
                key={cue.id}
                className={`${cue.id === selectedCueId ? 'cueRow selected' : 'cueRow'} ${cue.id === playheadCueId ? 'playhead' : ''} ${cue.disabled ? 'disabled' : ''}`}
                onClick={() => setSelectedCueId(cue.id)}
                onDoubleClick={() => {
                  if (cue.disabled) return;
                  setSelectedCueId(cue.id);
                  setPlayheadCueId(cue.id);
                  void go(cue.id);
                }}
                onContextMenu={(e) => openCueContextMenu(e, cue.id)}
                draggable={!showModeLock}
                onDragStart={(e) => {
                  if (showModeLock) return;
                  e.dataTransfer.setData('text/plain', cue.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const dragId = e.dataTransfer.getData('text/plain');
                  onDropReorder(dragId, cue.id);
                }}
              >
                <span className="playheadCell">{cue.id === playheadCueId ? '▶' : ''}</span>
                <span>{cue.cueNumber}</span>
                <span>
                  <input
                    value={cue.name || ''}
                    onChange={(e) => updateCue(cue.id, { name: e.target.value })}
                    onClick={(e) => e.stopPropagation()}
                    onContextMenu={(e) => openCueContextMenu(e, cue.id)}
                    className="inlineName"
                    disabled={showModeLock}
                  />
                </span>
                <span>{String(cue.cueType || 'audio').toUpperCase()}{cue.vampEnabled ? ' · VAMP' : ''}</span>
                <span>{Number(cue.preWait || 0).toFixed(2)}</span>
                <span>{durationLabel}</span>
                <span>{cue.disabled ? 'DISABLED' : Number(cue.postWait || 0).toFixed(2)}</span>
              </button>
            );
          })}
        </div>
        {dragActive && <div className="dropHint">Drop audio files here to create cues</div>}
        {cueContextMenu && (
          <div
            ref={cueContextMenuRef}
            className="cueContextMenu"
            style={{ left: cueContextMenu.x, top: cueContextMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => {
                void go(cueContextMenu.cueId);
                setCueContextMenu(null);
              }}
            >
              GO Cue
            </button>
            <button
              onClick={() => {
                setSelectedCueId(cueContextMenu.cueId);
                setPlayheadCueId(cueContextMenu.cueId);
                setCueContextMenu(null);
              }}
            >
              Select Cue
            </button>
            <button
              onClick={() => {
                const cue = getCueById(cueContextMenu.cueId);
                if (cue) updateCue(cue.id, { disabled: !cue.disabled });
                setCueContextMenu(null);
              }}
            >
              {getCueById(cueContextMenu.cueId)?.disabled ? 'Enable Cue' : 'Disable Cue'}
            </button>
            <button
              onClick={() => {
                removeCueById(cueContextMenu.cueId);
                setCueContextMenu(null);
              }}
            >
              Delete Cue
            </button>
          </div>
        )}
      </section>

      <section className="inspector">
        <fieldset disabled={showModeLock} className="inspectorLockset">
        <div className="tabs">
          <button className={activeInspectorTab === 'basics' ? 'active' : ''} onClick={() => setActiveInspectorTab('basics')}>Basics</button>
          <button className={activeInspectorTab === 'timeLoops' ? 'active' : ''} onClick={() => setActiveInspectorTab('timeLoops')}>Time & Loops</button>
          <button className={activeInspectorTab === 'io' ? 'active' : ''} onClick={() => setActiveInspectorTab('io')}>I/O</button>
        </div>

        {selected && activeInspectorTab === 'basics' && (
          <div className="grid">
            <label>
              Cue Number
              <input value={selected.cueNumber} onChange={(e) => updateCue(selected.id, { cueNumber: e.target.value })} />
            </label>
            <label>
              Name
              <input value={selected.name} onChange={(e) => updateCue(selected.id, { name: e.target.value })} />
            </label>
            <label>
              Cue Type
              <select value={selected.cueType || 'audio'} onChange={(e) => updateCue(selected.id, { cueType: e.target.value })}>
                <option value="audio">Audio</option>
                <option value="devamp">Devamp</option>
                <option value="fade">Fade</option>
                <option value="stop">Stop</option>
                <option value="pause">Pause</option>
                <option value="resume">Resume</option>
                <option value="reset">Reset</option>
                <option value="group">Group</option>
                <option value="memo">Memo</option>
              </select>
            </label>
            <label className="wide">
              Audio File
              <input value={selected.fileUrl} onChange={(e) => updateCue(selected.id, { fileUrl: e.target.value })} placeholder="File URL or blob URL" />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={!selected.disabled}
                onChange={(e) => updateCue(selected.id, { disabled: !e.target.checked })}
              />
              Enabled for GO flow
            </label>
            {selected.cueType === 'memo' && (
              <label className="wide">
                Memo Text
                <input value={selected.memoText || ''} onChange={(e) => updateCue(selected.id, { memoText: e.target.value })} placeholder="Notes for operator" />
              </label>
            )}
            {selected.cueType === 'group' && (
              <>
                <label>
                  Group Mode
                  <select value={selected.groupMode || 'sequential'} onChange={(e) => updateCue(selected.id, { groupMode: e.target.value })}>
                    <option value="sequential">Sequential</option>
                    <option value="parallel">Parallel</option>
                  </select>
                </label>
                <label className="wide">
                  Group Children (Cue number, name, or id; comma-separated)
                  <input
                    value={Array.isArray(selected.groupCueIds) ? selected.groupCueIds.join(', ') : ''}
                    onChange={(e) => updateCue(selected.id, {
                      groupCueIds: e.target.value.split(',').map((v) => v.trim()).filter(Boolean),
                    })}
                    placeholder="id1, id2, id3"
                  />
                </label>
              </>
            )}
            {['devamp', 'fade', 'stop', 'pause', 'resume', 'reset'].includes(selected.cueType || '') && (
              <>
                <label>
                  Target Mode
                  <select value={selected.targetMode || 'all'} onChange={(e) => updateCue(selected.id, { targetMode: e.target.value })}>
                    <option value="all">All Active</option>
                    <option value="single">Single Cue</option>
                  </select>
                </label>
                <label className="wide">
                  Target Cue ID (for Single)
                  <input value={selected.targetCueId || ''} onChange={(e) => updateCue(selected.id, { targetCueId: e.target.value })} placeholder="cue id" />
                </label>
                {selected.cueType === 'devamp' && (
                  <>
                    <label>
                      Devamp Mode
                      <select value={selected.devampMode || 'slice'} onChange={(e) => updateCue(selected.id, { devampMode: e.target.value })}>
                        <option value="slice">Devamp currently looping slice</option>
                        <option value="cue">Devamp looping cue</option>
                      </select>
                    </label>
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={!!selected.devampStartNext}
                        onChange={(e) => updateCue(selected.id, { devampStartNext: e.target.checked })}
                      />
                      Start next cue on devamp
                    </label>
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={!!selected.devampStopTarget}
                        disabled={!selected.devampStartNext}
                        onChange={(e) => updateCue(selected.id, { devampStopTarget: e.target.checked })}
                      />
                      Stop target instead of continuing
                    </label>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {selected && selected.cueType === 'audio' && activeInspectorTab === 'timeLoops' && (
          <div className="grid">
            <WaveformEditor
              cue={selected}
              onChangeCue={(patch) => updateCue(selected.id, patch)}
              onSeek={seekOnWaveformClick ? seekToSeconds : null}
              playbackSeconds={playbackClock.current}
              followPlayback={status === 'playing' || status === 'vamping'}
              disabled={showModeLock}
            />
            {[
              ['trimIn', 'Start time'],
              ['trimOut', 'End trim (from file end)'],
              ['pan', 'Pan (-1 left to 1 right)'],
              ['rate', 'Rate (0.03-33)'],
              ['preWait', 'Pre-wait'],
              ['postWait', 'Post-wait'],
              ['playCount', 'Play count'],
              ['gain', 'Cue gain (0-2)'],
              ['fadeIn', 'Fade in'],
              ['fadeOut', 'Fade out'],
              ['loopCount', 'Loop count'],
              ['vampStart', 'Vamp start'],
              ['vampEnd', 'Vamp end'],
              ['timecodeTrigger', 'Trigger at TC (sec)'],
            ].map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  value={selected[key] ?? ''}
                  onChange={(e) => updateCue(selected.id, { [key]: Number(e.target.value) || 0 })}
                />
              </label>
            ))}
            <label>
              Loop Mode
              <select value={selected.loopMode} onChange={(e) => updateCue(selected.id, { loopMode: e.target.value })}>
                <option value="none">Play</option>
                <option value="count">Loop count</option>
                <option value="infinite">Infinite loop</option>
              </select>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={selected.vampEnabled}
                onChange={(e) => updateCue(selected.id, { vampEnabled: e.target.checked })}
              />
              Vamp until continue
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={selected.startBehavior !== 'resume'}
                onChange={(e) => updateCue(selected.id, { startBehavior: e.target.checked ? 'restart' : 'resume' })}
              />
              Restart on GO (uncheck to resume)
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={!!selected.autoFollow}
                onChange={(e) => updateCue(selected.id, { autoFollow: e.target.checked })}
              />
              Auto-follow next cue
            </label>
            <label>
              Continue mode
              <select value={selected.continueMode || 'do_nothing'} onChange={(e) => updateCue(selected.id, { continueMode: e.target.value })}>
                <option value="do_nothing">Do nothing</option>
                <option value="auto_follow">Auto-follow</option>
              </select>
            </label>
          </div>
        )}
        {selected && selected.cueType !== 'audio' && activeInspectorTab === 'timeLoops' && (
          <div className="grid">
            <label>
              Pre-wait
              <input
                type="number"
                value={selected.preWait ?? 0}
                onChange={(e) => updateCue(selected.id, { preWait: Number(e.target.value) || 0 })}
              />
            </label>
            <label>
              Post-wait
              <input
                type="number"
                value={selected.postWait ?? 0}
                onChange={(e) => updateCue(selected.id, { postWait: Number(e.target.value) || 0 })}
              />
            </label>
          </div>
        )}

        {selected && selected.cueType === 'audio' && activeInspectorTab === 'io' && (
          <div className="grid">
            <label>
              Output Device
              <select value={selected.outputDeviceId} onChange={(e) => updateCue(selected.id, { outputDeviceId: e.target.value })}>
                {outputs.map((o) => <option key={o.deviceId} value={o.deviceId}>{o.label || o.deviceId}</option>)}
              </select>
            </label>
            <label>
              Audio Output Patch
              <select value={selected.outputPatch || 'default'} onChange={(e) => updateCue(selected.id, { outputPatch: e.target.value })}>
                <option value="default">Default patch</option>
                <option value="backup">Backup patch</option>
                <option value="unpatched">(unpatched)</option>
              </select>
            </label>
            <label className="wide">
              OSC Bridge
              <input value={oscUrl} onChange={(e) => setOscUrl(e.target.value)} />
            </label>
            <label className="wide">
              File target
              <input value={selected.fileUrl || ''} onChange={(e) => updateCue(selected.id, { fileUrl: e.target.value })} />
            </label>
            <div className="ioButtons">
              <button onClick={() => updateCue(selected.id, { fileUrl: '', sourceFileName: '', durationSeconds: 0 })}>Clear target</button>
              <label className="upload">
                Choose file target
                <input
                  type="file"
                  accept=".aiff,.aif,.wav,.caf,.aac,.mp4,.m4a,.mp3,audio/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    updateCue(selected.id, {
                      fileUrl: URL.createObjectURL(file),
                      sourceFileName: file.name,
                      mediaPath: '',
                      name: selected.name || file.name.replace(/\.[^.]+$/, ''),
                    });
                  }}
                />
              </label>
              <button
                onClick={async () => {
                  if (!window.desktopBridge?.pickAudio || !selected) return;
                  const picked = await window.desktopBridge.pickAudio();
                  if (!picked) return;
                  updateCue(selected.id, {
                    fileUrl: picked.fileUrl,
                    mediaPath: picked.path,
                    sourceFileName: picked.fileName,
                    name: selected.name || picked.fileName.replace(/\.[^.]+$/, ''),
                  });
                }}
              >
                Pick from Disk
              </button>
            </div>
          </div>
        )}
        </fieldset>
      </section>

      <section className="bottomBar">
        <label className="upload">
          + Add Audio Cue
          <input type="file" accept="audio/*" onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) addCueFromFile(file);
          }} />
        </label>
      </section>
      <input
        ref={importShowfileRef}
        type="file"
        accept="application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          importShowfileFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
        </div>
        {showSidebarPanel && (
          <aside className="sidebarPanel">
            <button
              className="sidebarEdgeToggle"
              onClick={() => setShowSidebarPanel(false)}
              title="Hide sidebar"
            >
              ◀
            </button>
            <div className="sidebarTopButtons">
              <button onClick={() => void previous()}>◀</button>
              <button onClick={pause}>▮▮</button>
              <button className="goMini" onClick={() => void go()}>▶</button>
              <button onClick={fadeAll}>Fade All</button>
            </div>
            <div className="sidebarCounts">
              <div><strong>{workspace.cueLists.length}</strong> Cue List{workspace.cueLists.length !== 1 ? 's' : ''}</div>
              <div><strong>{selected ? 1 : 0}</strong> Active Cue</div>
            </div>
            <div className="sidebarBody">
              <div className="sidebarRows">
                {workspace.cueLists.map((list) => (
                  <button
                    key={list.id}
                    className={list.id === workspace.activeCueListId ? 'sidebarRow active' : 'sidebarRow'}
                    onClick={() => setActiveCueList(list.id)}
                  >
                    <span>› {list.title}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="sidebarBottom">
              <button onClick={createCueList}>New List</button>
            </div>
          </aside>
        )}
        {!showSidebarPanel && (
          <button
            className="sidebarEdgeToggle sidebarEdgeToggleCollapsed"
            onClick={() => setShowSidebarPanel(true)}
            title="Show sidebar"
          >
            ▶
          </button>
        )}
      </section>
    </main>
  );
}
