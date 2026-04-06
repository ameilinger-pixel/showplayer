import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuid } from 'uuid';
import { computeFadeGain, computeHardEnd, shouldEnterVamp } from './transportMath';
import WaveformEditor from './WaveformEditor';

// ─── Constants ───────────────────────────────────────────────────────────────
const STORE_KEY = 'showplayer-qlab-workspace-v2';
const RECOMMENDED_AUDIO_EXTENSIONS = new Set(['aiff', 'aif', 'wav', 'caf', 'aac', 'mp4', 'm4a']);

const CUE_TYPES = {
  audio:  { label: 'Audio',  color: '#4a7aaa' },
  fade:   { label: 'Fade',   color: '#8a6aaa' },
  wait:   { label: 'Wait',   color: '#7a7a2a' },
  group:  { label: 'Group',  color: '#7a4a2a' },
  stop:   { label: 'Stop',   color: '#8a3a3a' },
  pause:  { label: 'Pause',  color: '#7a5a1a' },
  resume: { label: 'Resume', color: '#3a7a4a' },
  reset:  { label: 'Reset',  color: '#3a5a8a' },
  devamp: { label: 'Devamp', color: '#6a4a8a' },
  memo:   { label: 'Memo',   color: '#505560' },
};

// ─── Helpers ─────────────────────────────────────────────────────────────────
function getExtension(name = '') {
  const m = String(name).toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function formatClock(s) {
  const t = Math.max(0, Math.floor(Number(s) || 0));
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

function formatDur(s) {
  if (!Number.isFinite(s) || s <= 0) return '--:--';
  const t = Math.floor(s);
  const ms = Math.round((s - t) * 1000);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function buildSliceSegments(cue, durationSeconds) {
  const duration = Number(durationSeconds) || 0;
  if (!duration) return [];
  const trimIn = Math.max(0, Number(cue?.trimIn || 0));
  const trimEnd = Math.max(trimIn, duration - Math.max(0, Number(cue?.trimOut || 0)));
  const markers = (cue?.slices || []).map(Number).filter((s) => Number.isFinite(s) && s > trimIn && s < trimEnd).sort((a, b) => a - b);
  const bounds = [trimIn, ...markers, trimEnd];
  return bounds.slice(0, -1).map((start, i) => ({ index: i, start, end: bounds[i + 1] }));
}

function parseSliceCount(v) {
  if (typeof v === 'string' && /[a-z]/i.test(v)) return Infinity;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 1;
}

function normalizeSlicePlayCounts(cue, len) {
  const ex = Array.isArray(cue?.slicePlayCounts) ? cue.slicePlayCounts : [];
  return new Array(len).fill('1').map((_, i) => (ex[i] !== undefined && ex[i] !== null && ex[i] !== '') ? String(ex[i]) : '1');
}

function blankCue(index) {
  return {
    id: uuid(), cueNumber: String(index), name: `Cue ${index}`, cueType: 'audio',
    fileUrl: '', trimIn: 0, trimOut: 0, fadeIn: 0, fadeOut: 0, gain: 1,
    loopMode: 'none', loopCount: 0, preWait: 0, postWait: 0,
    vampEnabled: false, vampStart: 0, vampEnd: 0, timecodeTrigger: null,
    outputDeviceId: 'default', outputPatch: 'default', durationSeconds: 0,
    autoFollow: false, sourceFileName: '', playCount: 1, continueMode: 'do_nothing',
    slices: [], slicePlayCounts: ['1'], rate: 1, pan: 0, startBehavior: 'restart',
    targetCueId: '', targetMode: 'all', devampMode: 'slice', devampStartNext: false,
    devampStopTarget: false, groupMode: 'sequential', groupCueIds: [],
    memoText: '', disabled: false, color: '', notes: '',
  };
}

function blankCueList(title = 'Main Cue List') {
  return { id: uuid(), title, cues: [blankCue(1)] };
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function App() {
  const [workspace, setWorkspace] = useState(() => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (Array.isArray(p.cueLists) && p.cueLists.length) return ensureShape(p);
      }
    } catch {}
    const list = blankCueList('Main Cue List');
    return { activeCueListId: list.id, cueLists: [list] };
  });

  function ensureShape(ws) {
    const withLists = Array.isArray(ws?.cueLists) && ws.cueLists.length ? ws : { ...ws, cueLists: [blankCueList()] };
    return {
      ...withLists,
      cueLists: withLists.cueLists.map((list) => ({
        ...list,
        cues: (list.cues || []).map((c, i) => ({ ...blankCue(i + 1), ...c, cueType: c.cueType || 'audio' })),
      })),
    };
  }

  const activeCueList = useMemo(() => workspace.cueLists.find((l) => l.id === workspace.activeCueListId) || workspace.cueLists[0], [workspace]);
  const cues = activeCueList?.cues || [];

  const [selectedCueId, setSelectedCueId] = useState(() => cues[0]?.id ?? null);
  const [playheadCueId, setPlayheadCueId] = useState(() => cues[0]?.id ?? null);
  const [timecode, setTimecode] = useState(0);
  const [oscUrl, setOscUrl] = useState('ws://localhost:53000');
  const [status, setStatus] = useState('idle');
  const [outputs, setOutputs] = useState([{ deviceId: 'default', label: 'System Default' }]);
  const [activeTab, setActiveTab] = useState('basics');
  const [showMode, setShowMode] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [ctxMenu, setCtxMenu] = useState(null);
  const [masterVolume, setMasterVolume] = useState(0.9);
  const [playbackClock, setPlaybackClock] = useState({ current: 0, duration: 0 });
  const [seekOnWaveformClick, setSeekOnWaveformClick] = useState(true);
  const [activeSidebarTab, setActiveSidebarTab] = useState('lists');
  const [inspectorHeight, setInspectorHeight] = useState(260);
  const [fadeCurveType, setFadeCurveType] = useState('scurve');

  const activePlayersRef = useRef([]);
  const undoPastRef = useRef([]);
  const undoFutureRef = useRef([]);
  const importRef = useRef(null);
  const ctxMenuRef = useRef(null);
  const fadeCvs = useRef(null);
  const resizingRef = useRef(false);
  const resizeStartRef = useRef({});

  const selected = useMemo(() => cues.find((c) => c.id === selectedCueId) || null, [cues, selectedCueId]);
  const playheadCue = useMemo(() => cues.find((c) => c.id === playheadCueId) || null, [cues, playheadCueId]);
  const nextCue = useMemo(() => {
    const idx = cues.findIndex((c) => c.id === playheadCueId);
    for (let i = idx + 1; i < cues.length; i++) if (!cues[i].disabled) return cues[i];
    return null;
  }, [cues, playheadCueId]);

  const selectedWarnings = useMemo(() => {
    if (!selected || selected.cueType !== 'audio') return [];
    const w = [];
    if (!selected.fileUrl) w.push('No audio file assigned.');
    if (!selected.outputPatch || selected.outputPatch === 'unpatched') w.push('No output patch assigned.');
    const ext = getExtension(selected.sourceFileName || selected.name);
    if (ext === 'mp3') w.push('MP3 may have decode delay; WAV/AIFF preferred.');
    else if (ext && !RECOMMENDED_AUDIO_EXTENSIONS.has(ext)) w.push('Format may have timing issues; WAV/AIFF recommended.');
    return w;
  }, [selected]);

  const preflight = useMemo(() => {
    const audio = cues.filter((c) => c.cueType === 'audio');
    const missingFile = audio.filter((c) => !c.fileUrl).length;
    const unpatched = audio.filter((c) => !c.outputPatch || c.outputPatch === 'unpatched').length;
    return { missingFile, unpatched, ready: missingFile === 0 && unpatched === 0 && audio.length > 0 };
  }, [cues]);

  const progressDuration = Math.max(0, Number(playbackClock.duration || 0));
  const progressCurrent = Math.max(0, Math.min(progressDuration || Number(playbackClock.current || 0), Number(playbackClock.current || 0)));
  const remainingSeconds = Math.max(0, progressDuration - progressCurrent);
  const progressPercent = progressDuration > 0 ? (progressCurrent / progressDuration) * 100 : 0;

  // ── Persist ──
  useEffect(() => { localStorage.setItem(STORE_KEY, JSON.stringify(workspace)); }, [workspace]);

  // ── Fix playhead if cue disabled ──
  useEffect(() => {
    const c = cues.find((x) => x.id === playheadCueId);
    if (c && !c.disabled) return;
    const first = cues.find((x) => !x.disabled) || cues[0] || null;
    setPlayheadCueId(first?.id || null);
  }, [cues, playheadCueId]);

  // ── Timecode ticker ──
  useEffect(() => {
    const id = setInterval(() => setTimecode((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, []);

  // ── Timecode triggers ──
  useEffect(() => {
    const due = cues.find((c) => c.timecodeTrigger != null && Number(c.timecodeTrigger) === timecode);
    if (due) { setSelectedCueId(due.id); setPlayheadCueId(due.id); void go(due.id); }
  }, [timecode]);

  // ── OSC bridge ──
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
    } catch {}
    return () => ws?.close();
  }, [oscUrl]);

  // ── Context menu close ──
  useEffect(() => {
    const close = (e) => {
      if (e.button !== 0) return;
      if (ctxMenuRef.current?.contains(e.target)) return;
      setCtxMenu(null);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);

  // ── Keyboard ──
  useEffect(() => {
    const onKey = (e) => {
      const tag = e.target.tagName;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') || ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'z')) { e.preventDefault(); redo(); return; }
      if (e.code === 'Space') { e.preventDefault(); void go(); }
      else if (e.key.toLowerCase() === 'p') pause();
      else if (e.key.toLowerCase() === 's') stop();
      else if (e.key === 'ArrowDown') { e.preventDefault(); void next(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); void previous(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeSelectedCue(); }
      else if (e.shiftKey && e.key.toLowerCase() === 'i') {
        const a = activePlayersRef.current.find((p) => p.cueId === selectedCueId)?.audio;
        if (selected && a) updateCue(selected.id, { trimIn: +Number(a.currentTime || 0).toFixed(3) });
      } else if (e.shiftKey && e.key.toLowerCase() === 'o') {
        const a = activePlayersRef.current.find((p) => p.cueId === selectedCueId)?.audio;
        if (selected && a && Number.isFinite(a.duration))
          updateCue(selected.id, { trimOut: +Math.max(0, a.duration - (a.currentTime || 0)).toFixed(3) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedCueId, playheadCueId, cues, selected]);

  // ── Audio output devices ──
  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then((devs) => {
      const out = devs.filter((d) => d.kind === 'audiooutput');
      if (out.length) setOutputs([{ deviceId: 'default', label: 'System Default' }, ...out]);
    }).catch(() => {});
  }, []);

  // ── Fade curve canvas ──
  useEffect(() => {
    if (activeTab !== 'fade') return;
    drawFadeCurve();
  }, [activeTab, fadeCurveType, inspectorHeight]);

  function drawFadeCurve() {
    const canvas = fadeCvs.current;
    if (!canvas) return;
    const W = canvas.parentElement?.clientWidth - 16 || 300;
    const H = Math.max(80, inspectorHeight - 80);
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0c0e12'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,0.05)'; ctx.lineWidth = 0.5;
    for (let i = 0; i <= 4; i++) {
      ctx.beginPath(); ctx.moveTo(i * W / 4, 0); ctx.lineTo(i * W / 4, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * H / 4); ctx.lineTo(W, i * H / 4); ctx.stroke();
    }
    ctx.strokeStyle = '#c8a020'; ctx.lineWidth = 2; ctx.beginPath();
    for (let px = 0; px <= W; px++) {
      const t = px / W;
      let v;
      if (fadeCurveType === 'scurve') v = t * t * (3 - 2 * t);
      else if (fadeCurveType === 'linear') v = t;
      else if (fadeCurveType === 'log') v = Math.log(1 + t * 9) / Math.log(10);
      else v = t * t;
      const y = H - v * (H - 2) - 1;
      px === 0 ? ctx.moveTo(px, y) : ctx.lineTo(px, y);
    }
    ctx.stroke();
    ctx.fillStyle = '#555'; ctx.font = '9px monospace';
    ctx.fillText('-inf', 2, H - 3); ctx.fillText('0 dB', 2, 11);
  }

  // ── Inspector resize drag ──
  function startResizeDrag(e) {
    resizingRef.current = true;
    resizeStartRef.current = { y: e.clientY, h: inspectorHeight };
    const onMove = (ev) => {
      if (!resizingRef.current) return;
      const dy = resizeStartRef.current.y - ev.clientY;
      setInspectorHeight(Math.max(120, Math.min(600, resizeStartRef.current.h + dy)));
    };
    const onUp = () => { resizingRef.current = false; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // ── Workspace mutations ──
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
    setWorkspace((prev) => { const last = undoPastRef.current.pop(); undoFutureRef.current.push(prev); return last; });
  }
  function redo() {
    if (!undoFutureRef.current.length) return;
    setWorkspace((prev) => { const next = undoFutureRef.current.pop(); undoPastRef.current.push(prev); return next; });
  }

  function updateCue(id, patch) {
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((list) =>
        list.id !== prev.activeCueListId ? list : { ...list, cues: list.cues.map((c) => c.id === id ? { ...c, ...patch } : c) }
      ),
    }));
  }

  function renumber(arr) { return arr.map((c, i) => ({ ...c, cueNumber: String(i + 1) })); }

  function removeCueById(cueId) {
    let first = null;
    applyWorkspace((prev) => {
      const nextLists = prev.cueLists.map((list) => {
        if (list.id !== prev.activeCueListId) return list;
        const filtered = renumber(list.cues.filter((c) => c.id !== cueId));
        first = filtered.find((c) => !c.disabled)?.id || filtered[0]?.id || null;
        return { ...list, cues: filtered };
      });
      return { ...prev, cueLists: nextLists };
    });
    setSelectedCueId(first);
    setPlayheadCueId(first);
  }
  function removeSelectedCue() { if (selected) removeCueById(selected.id); }

  function addCueOfType(type) {
    const id = uuid();
    const selIdx = cues.findIndex((c) => c.id === selectedCueId);
    const insertAt = selIdx >= 0 ? selIdx + 1 : cues.length;
    const newCue = { ...blankCue(cues.length + 1), id, name: '', cueType: type };
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((list) =>
        list.id !== prev.activeCueListId ? list : { ...list, cues: renumber([...list.cues.slice(0, insertAt), newCue, ...list.cues.slice(insertAt)]) }
      ),
    }));
    setSelectedCueId(id);
  }

  function duplicateSelected() {
    if (!selected) return;
    const idx = cues.findIndex((c) => c.id === selected.id);
    const dup = { ...selected, id: uuid(), state: undefined };
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((list) =>
        list.id !== prev.activeCueListId ? list : { ...list, cues: renumber([...list.cues.slice(0, idx + 1), dup, ...list.cues.slice(idx + 1)]) }
      ),
    }));
    setSelectedCueId(dup.id);
  }

  function addCuesFromFiles(files) {
    const items = Array.from(files || []).filter((f) => String(f.type || '').startsWith('audio/'));
    if (!items.length) return;
    const appended = items.map((file, i) => ({
      ...blankCue(cues.length + i + 1), id: uuid(),
      name: file.name.replace(/\.[^.]+$/, ''), sourceFileName: file.name,
      fileUrl: URL.createObjectURL(file),
    }));
    applyWorkspace((prev) => ({
      ...prev,
      cueLists: prev.cueLists.map((list) =>
        list.id !== prev.activeCueListId ? list : { ...list, cues: renumber([...list.cues, ...appended]) }
      ),
    }));
    setSelectedCueId(appended[0].id);
    setPlayheadCueId(appended[0].id);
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
      cueLists: prev.cueLists.map((l) => l.id !== prev.activeCueListId ? l : { ...l, cues: renumber(list) }),
    }));
    setSelectedCueId(moved.id);
    setPlayheadCueId(moved.id);
  }

  function setActiveCueList(id) {
    applyWorkspace((prev) => ({ ...prev, activeCueListId: id }), { recordUndo: false });
    const list = workspace.cueLists.find((l) => l.id === id);
    const first = list?.cues?.find((c) => !c.disabled)?.id || list?.cues?.[0]?.id || null;
    setSelectedCueId(first); setPlayheadCueId(first);
  }

  function createCueList() {
    const list = blankCueList(`Cue List ${workspace.cueLists.length + 1}`);
    applyWorkspace((prev) => ({ ...prev, activeCueListId: list.id, cueLists: [...prev.cueLists, list] }));
    setSelectedCueId(list.cues[0]?.id || null);
    setPlayheadCueId(list.cues[0]?.id || null);
  }

  function deleteCueList() {
    if (workspace.cueLists.length <= 1) return;
    const remaining = workspace.cueLists.filter((l) => l.id !== workspace.activeCueListId);
    applyWorkspace((prev) => ({ ...prev, activeCueListId: remaining[0].id, cueLists: remaining }));
    const first = remaining[0].cues?.find((c) => !c.disabled)?.id || remaining[0].cues?.[0]?.id || null;
    setSelectedCueId(first); setPlayheadCueId(first);
  }

  function renumberActiveCueList() {
    applyWorkspace((prev) => ({
      ...prev, cueLists: prev.cueLists.map((l) => l.id === prev.activeCueListId ? { ...l, cues: renumber(l.cues) } : l),
    }));
  }

  function exportShowfile() {
    const blob = new Blob([JSON.stringify(workspace, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'showfile.json' });
    a.click(); URL.revokeObjectURL(a.href);
  }

  function importShowfileFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = ensureShape(JSON.parse(String(reader.result || '{}')));
        if (parsed?.cueLists?.length) {
          setWorkspace(parsed);
          const list = parsed.cueLists.find((l) => l.id === parsed.activeCueListId) || parsed.cueLists[0];
          const first = list?.cues?.find((c) => !c.disabled)?.id || list?.cues?.[0]?.id || null;
          setSelectedCueId(first); setPlayheadCueId(first);
        }
      } catch {}
    };
    reader.readAsText(file);
  }

  // ── Audio engine (unchanged from original) ──────────────────────────────────
  function getCueById(id) { return cues.find((c) => c.id === id) || null; }
  function getCueIndex(id) { return cues.findIndex((c) => c.id === id); }
  function findNextPlayableCue(fromId) {
    const start = Math.max(-1, getCueIndex(fromId));
    for (let i = start + 1; i < cues.length; i++) if (!cues[i].disabled) return cues[i];
    return null;
  }
  function findPreviousPlayableCue(fromId) {
    const start = getCueIndex(fromId);
    for (let i = Math.max(0, start - 1); i >= 0; i--) if (!cues[i].disabled) return cues[i];
    return null;
  }
  function resolveCueRef(ref) {
    const n = String(ref || '').trim(); if (!n) return null;
    return cues.find((c) => c.id === n || c.cueNumber === n || c.name === n) || null;
  }
  function getTargetPlayers(targetCueId, targetMode = 'all') {
    if (targetMode === 'all' || !targetCueId) return activePlayersRef.current;
    return activePlayersRef.current.filter((p) => p.cueId === targetCueId || p.cueSnapshot?.cueNumber === targetCueId || p.cueSnapshot?.name === targetCueId);
  }
  function releaseVamp(cueId = playheadCueId, continueNext = false) {
    const cue = getCueById(cueId); if (!cue) return;
    activePlayersRef.current.forEach((r) => {
      if (r.cueId !== cueId || r.finished) return;
      r.vampReleased = true; r.releaseContinueNext = !!continueNext; r.releaseHandled = false;
    });
    setStatus('playing');
  }
  async function startAudioCue(cue, previewOnly = false) {
    if (!cue?.fileUrl) return;
    if (cue.startBehavior === 'resume') {
      const ex = activePlayersRef.current.find((p) => p.cueId === cue.id && !p.finished);
      if (ex) { try { await ex.audio.play(); setStatus('playing'); return ex; } catch {} }
    }
    const audio = new Audio(cue.fileUrl);
    audio.preload = 'auto';
    if (cue.startBehavior !== 'resume') audio.currentTime = Number(cue.trimIn || 0);
    audio.playbackRate = Math.max(0.03, Number(cue.rate || 1));
    audio.volume = Math.max(0, Math.min(1, masterVolume * Math.max(0, Math.min(2, Number(cue.gain ?? 1)))));
    if (cue.outputDeviceId !== 'default' && typeof audio.setSinkId === 'function') {
      try { await audio.setSinkId(cue.outputDeviceId); } catch {}
    }
    const runtime = {
      id: uuid(), cueId: cue.id, cueSnapshot: { ...cue }, audio,
      previewOnly: !!previewOnly, loopRun: 0,
      sliceRuntime: { segmentIndex: -1, passes: 1 },
      devampRequest: null, vampReleased: false, releaseContinueNext: false, releaseHandled: false, finished: false,
    };
    activePlayersRef.current.push(runtime);
    const run = async () => {
      try { await audio.play(); setStatus('playing'); } catch { runtime.finished = true; }
    };
    if (Number(cue.preWait) > 0) setTimeout(() => void run(), Number(cue.preWait) * 1000);
    else await run();
    return runtime;
  }
  function waitForRuntime(runtime) {
    return new Promise((resolve) => {
      const t = setInterval(() => { if (!runtime || runtime.finished) { clearInterval(t); resolve(); } }, 40);
    });
  }
  async function executeCue(cue, previewOnly = false, depth = 0, waitForEnd = false) {
    if (!cue || depth > 6 || cue.disabled) return;
    const type = cue.cueType || 'audio';
    if (type === 'audio') { const r = await startAudioCue(cue, previewOnly); if (waitForEnd && r) await waitForRuntime(r); return; }
    if (type === 'memo') return;
    if (type === 'stop') { getTargetPlayers(cue.targetCueId, cue.targetMode).forEach((p) => { p.audio.pause(); p.finished = true; }); return; }
    if (type === 'pause') { getTargetPlayers(cue.targetCueId, cue.targetMode).forEach((p) => p.audio.pause()); setStatus('paused'); return; }
    if (type === 'resume') { await Promise.all(getTargetPlayers(cue.targetCueId, cue.targetMode).map(async (p) => { try { await p.audio.play(); } catch {} })); setStatus('playing'); return; }
    if (type === 'reset') { getTargetPlayers(cue.targetCueId, cue.targetMode).forEach((p) => { p.audio.currentTime = Number(p.cueSnapshot.trimIn || 0); }); return; }
    if (type === 'fade') {
      const targets = getTargetPlayers(cue.targetCueId, cue.targetMode);
      const dur = Math.max(0.01, Number(cue.fadeOut || 1));
      const steps = 20; const stepMs = (dur * 1000) / steps;
      targets.forEach((p) => {
        const sv = p.audio.volume;
        for (let i = 1; i <= steps; i++) {
          setTimeout(() => {
            if (p.finished) return;
            p.audio.volume = Math.max(0, sv * (1 - i / steps));
            if (i === steps) { p.audio.pause(); p.finished = true; }
          }, stepMs * i);
        }
      });
      return;
    }
    if (type === 'group') {
      const children = (cue.groupCueIds || []).map((id) => resolveCueRef(id)).filter(Boolean);
      if (!children.length) return;
      if (cue.groupMode === 'parallel') await Promise.all(children.map((ch) => executeCue(ch, previewOnly, depth + 1, false)));
      else for (const ch of children) await executeCue(ch, previewOnly, depth + 1, true);
      return;
    }
    if (type === 'devamp') {
      const mode = cue.devampMode || 'slice';
      const startNext = !!cue.devampStartNext;
      const stopTarget = !!cue.devampStopTarget && startNext;
      const nextFromDevamp = startNext ? findNextPlayableCue(cue.id) : null;
      getTargetPlayers(cue.targetCueId, cue.targetMode || 'single').forEach((p) => {
        if (p.finished) return;
        p.devampRequest = { mode, startNext, stopTarget, nextCueId: nextFromDevamp?.id || null, consumed: false };
      });
    }
  }

  // ── Playback loop ──
  useEffect(() => {
    const interval = setInterval(() => {
      const active = activePlayersRef.current.filter((p) => !p.finished);
      if (!active.length) {
        setStatus((s) => s === 'paused' ? 'paused' : 'idle');
        setPlaybackClock({ current: 0, duration: 0 });
        activePlayersRef.current = [];
        return;
      }
      active.forEach((runtime) => {
        const cue = getCueById(runtime.cueId) || runtime.cueSnapshot;
        const audio = runtime.audio;
        if (!audio || runtime.finished || audio.ended) { runtime.finished = true; return; }
        const hardEnd = computeHardEnd(audio.duration, cue.trimOut);
        const fadeGain = computeFadeGain(audio.currentTime, Number(cue.trimIn || 0), hardEnd, Number(cue.fadeIn || 0), Number(cue.fadeOut || 0));
        if (Number.isFinite(fadeGain)) audio.volume = Math.max(0, Math.min(1, fadeGain * masterVolume * Math.max(0, Math.min(2, Number(cue.gain ?? 1)))));
        const segments = buildSliceSegments(cue, audio.duration);
        if (segments.length) {
          const t = audio.currentTime;
          const ci = segments.findIndex((s) => t >= s.start && t < s.end);
          const si = ci >= 0 ? ci : segments.length - 1;
          const seg = segments[si];
          const counts = normalizeSlicePlayCounts(cue, segments.length);
          const limit = parseSliceCount(counts[si]);
          if (runtime.sliceRuntime.segmentIndex !== si) { runtime.sliceRuntime.segmentIndex = si; runtime.sliceRuntime.passes = 1; }
          const atEnd = t >= seg.end - 0.01;
          if (runtime.devampRequest && !runtime.devampRequest.consumed && runtime.devampRequest.mode === 'slice' && atEnd) {
            runtime.devampRequest.consumed = true; runtime.vampReleased = true;
            if (runtime.devampRequest.stopTarget) { runtime.finished = true; audio.pause(); }
            else audio.currentTime = Math.max(seg.end + 0.01, Number(cue.vampEnd || 0) + 0.01);
            if (runtime.devampRequest.startNext && runtime.devampRequest.nextCueId) {
              const toStart = getCueById(runtime.devampRequest.nextCueId);
              if (toStart) void executeCue(toStart, false);
            }
            return;
          }
          if (atEnd) {
            if (limit === 0 && si + 1 < segments.length) { audio.currentTime = segments[si + 1].start + 0.001; runtime.sliceRuntime.segmentIndex = si + 1; runtime.sliceRuntime.passes = 1; return; }
            if (limit === Infinity || runtime.sliceRuntime.passes < limit) { runtime.sliceRuntime.passes++; audio.currentTime = seg.start + 0.001; return; }
          }
        }
        if (!runtime.vampReleased && shouldEnterVamp(audio.currentTime, cue.vampEnabled, cue.vampStart, cue.vampEnd)) {
          audio.currentTime = Number(cue.vampStart) || 0; setStatus('vamping'); return;
        }
        if (runtime.vampReleased && runtime.releaseContinueNext && !runtime.releaseHandled && Number(cue.vampEnd || 0) > Number(cue.vampStart || 0) && audio.currentTime >= Number(cue.vampEnd || 0)) {
          runtime.releaseHandled = true;
          const an = findNextPlayableCue(cue.id);
          if (an) { setPlayheadCueId(an.id); void executeCue(an, false); }
        }
        if (runtime.devampRequest && !runtime.devampRequest.consumed && runtime.devampRequest.mode === 'cue' && hardEnd > 0 && audio.currentTime >= hardEnd) {
          runtime.devampRequest.consumed = true; runtime.finished = true; audio.pause();
          if (runtime.devampRequest.startNext && runtime.devampRequest.nextCueId) {
            const toStart = getCueById(runtime.devampRequest.nextCueId);
            if (toStart) void executeCue(toStart, false);
          }
          return;
        }
        if (hardEnd > 0 && audio.currentTime >= hardEnd) {
          const totalLoops = (cue.loopMode === 'count' ? Number(cue.loopCount || 0) : 0) + Math.max(0, Number(cue.playCount || 1) - 1);
          if ((cue.loopMode === 'count' || Number(cue.playCount || 1) > 1) && runtime.loopRun < totalLoops) { runtime.loopRun++; audio.currentTime = Number(cue.trimIn || 0); return; }
          runtime.finished = true; audio.pause();
          if ((cue.continueMode === 'auto_follow' || cue.autoFollow) && !runtime.previewOnly) {
            const an = findNextPlayableCue(cue.id);
            if (an) setTimeout(() => { setPlayheadCueId(an.id); void executeCue(an, false); }, Number(cue.postWait || 0) * 1000);
          }
        }
      });
      const sr = active.find((p) => p.cueId === selectedCueId) || active[0];
      if (sr) {
        const cue = getCueById(sr.cueId) || sr.cueSnapshot;
        const hardEnd = computeHardEnd(sr.audio.duration, cue.trimOut);
        setPlaybackClock({ current: Number(sr.audio.currentTime || 0), duration: hardEnd > 0 ? hardEnd : Number(sr.audio.duration || 0) });
      }
      activePlayersRef.current = active;
      if (active.some((p) => !p.audio.paused)) setStatus((s) => s === 'vamping' ? 'vamping' : 'playing');
    }, 50);
    return () => clearInterval(interval);
  }, [cues, selectedCueId, masterVolume]);

  async function go(explicitCueId, previewOnly = false) {
    const cueId = explicitCueId || playheadCueId || selectedCueId;
    let cue = getCueById(cueId);
    if (cue?.disabled) cue = findNextPlayableCue(cue.id);
    if (!cue) return;
    if (!explicitCueId && cue.cueType === 'audio') {
      const active = activePlayersRef.current.find((p) => p.cueId === cue.id && !p.finished);
      if (active && cue.vampEnabled && !active.vampReleased) { releaseVamp(cue.id, false); return; }
    }
    setPlayheadCueId(cue.id);
    if (explicitCueId) setSelectedCueId(cue.id);
    await executeCue(cue, previewOnly);
    if (!explicitCueId) {
      const next = findNextPlayableCue(cue.id);
      if (next) setPlayheadCueId(next.id);
    }
  }
  function pause() { activePlayersRef.current.forEach((p) => p.audio.pause()); setStatus('paused'); }
  function stop(reset = true) {
    activePlayersRef.current.forEach((p) => { p.audio.pause(); if (reset) p.audio.currentTime = Number(p.cueSnapshot.trimIn || 0); p.finished = true; });
    activePlayersRef.current = []; setPlaybackClock({ current: 0, duration: 0 }); setStatus('idle');
  }
  function fadeAll() {
    const targets = activePlayersRef.current.filter((p) => !p.finished);
    targets.forEach((player) => {
      const sv = player.audio.volume;
      const steps = 12; const stepMs = 80;
      for (let i = 1; i <= steps; i++) {
        setTimeout(() => {
          if (player.finished) return;
          player.audio.volume = Math.max(0, sv * (1 - i / steps));
          if (i === steps) { player.audio.pause(); player.finished = true; }
        }, stepMs * i);
      }
    });
  }
  async function next() { const n = findNextPlayableCue(playheadCueId || selectedCueId); if (n) { setPlayheadCueId(n.id); await go(n.id); } }
  async function previous() { const p = findPreviousPlayableCue(playheadCueId || selectedCueId); if (p) { setPlayheadCueId(p.id); await go(p.id); } }
  function seekToSeconds(s) {
    const player = activePlayersRef.current.find((p) => p.cueId === selectedCueId);
    const audio = player?.audio;
    if (!audio) return;
    const cue = cues.find((c) => c.id === selectedCueId); if (!cue) return;
    const hardEnd = computeHardEnd(audio.duration, cue.trimOut);
    const start = Number(cue.trimIn || 0);
    const end = hardEnd > 0 ? hardEnd : Number(audio.duration || 0);
    audio.currentTime = Math.max(start, Math.min(end || start, Number(s) || 0));
    setPlaybackClock((prev) => ({ ...prev, current: audio.currentTime }));
  }

  // ── Context menu actions ──
  function openCtxMenu(e, cueId) {
    e.preventDefault(); e.stopPropagation();
    setSelectedCueId(cueId);
    const x = Math.min(e.clientX, window.innerWidth - 220);
    const y = Math.min(e.clientY, window.innerHeight - 200);
    setCtxMenu({ x, y, cueId });
  }

  // ── Render helpers ──
  const runningPlayers = activePlayersRef.current.filter((p) => !p.finished);

  function renderCueRow(cue) {
    const isPlayhead = cue.id === playheadCueId;
    const isSelected = cue.id === selectedCueId;
    const isRunning = runningPlayers.some((p) => p.cueId === cue.id);
    const isPaused = status === 'paused' && runningPlayers.some((p) => p.cueId === cue.id);
    const tc = CUE_TYPES[cue.cueType] || CUE_TYPES.audio;
    const dur = cue.durationSeconds ? formatDur(cue.durationSeconds) : (cue.cueType === 'audio' ? '—' : '--:--');
    const contSym = cue.continueMode === 'auto_follow' || cue.autoFollow ? '↳' : '';
    const contCls = cue.continueMode === 'auto_follow' || cue.autoFollow ? 'autofollow' : '';
    const progress = isRunning && progressDuration > 0 ? progressPercent : 0;

    const dotCls = isRunning ? 'running' : isPaused ? 'paused' : isPlayhead ? 'playhead' : '';

    return (
      <button
        key={cue.id}
        className={`cue-row ${isSelected ? 'selected' : ''} ${isRunning ? 'running' : ''} ${isPaused ? 'paused' : ''} ${cue.disabled ? 'disabled' : ''} ${isPlayhead ? 'is-playhead' : ''}`}
        onClick={() => setSelectedCueId(cue.id)}
        onDoubleClick={() => { if (cue.disabled) return; setSelectedCueId(cue.id); setPlayheadCueId(cue.id); void go(cue.id); }}
        onContextMenu={(e) => openCtxMenu(e, cue.id)}
        draggable
        onDragStart={(e) => { e.dataTransfer.setData('text/plain', cue.id); e.dataTransfer.effectAllowed = 'move'; }}
        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
        onDrop={(e) => { e.preventDefault(); onDropReorder(e.dataTransfer.getData('text/plain'), cue.id); }}
      >
        {/* status col */}
        <div className="cr-status">
          <div className={`status-dot ${dotCls}`} />
          {isPlayhead && <span className="ph-arrow">▶</span>}
        </div>
        {/* num */}
        <div className="cr-num">
          <span className="cr-type-swatch" style={{ background: tc.color }} title={tc.label} />
          {cue.cueNumber}
        </div>
        {/* name + target */}
        <div className="cr-name-cell">
          <span className="cr-name">{cue.name || <em style={{ color: 'var(--text-3)' }}>{tc.label} cue</em>}</span>
          {cue.sourceFileName && <span className="cr-target">{cue.sourceFileName}</span>}
          {cue.vampEnabled && <span className="cr-target" style={{ color: 'var(--vamp-text)' }}>VAMP {cue.vampStart.toFixed(1)}s–{cue.vampEnd.toFixed(1)}s</span>}
          {cue.memoText && <span className="cr-target">{cue.memoText}</span>}
        </div>
        {/* times */}
        <div className="cr-time">{cue.preWait > 0 ? cue.preWait.toFixed(2) : '—'}</div>
        <div className="cr-time">{dur}</div>
        <div className="cr-time">{cue.postWait > 0 ? cue.postWait.toFixed(2) : '—'}</div>
        <div className="cr-time">{isRunning ? formatClock(progressCurrent) : '—'}</div>
        <div className="cr-armed">{cue.disabled ? <span style={{ color: 'var(--stop-text)' }}>✕</span> : '✓'}</div>
        <div className={`cr-cont ${contCls}`}>{contSym}</div>
        {/* progress bar */}
        <div className="cue-progress-bar" style={{ width: `${progress}%` }} />
      </button>
    );
  }

  // ── Inspector tab content ──
  function renderBasicsTab() {
    if (!selected) return <div style={{ padding: 12, color: 'var(--text-3)' }}>Select a cue to inspect.</div>;
    const tc = CUE_TYPES[selected.cueType] || CUE_TYPES.audio;
    return (
      <div className="basics-grid">
        <div className="basics-col">
          {/* Number + Name */}
          <div className="field-row">
            <span className="field-label">Number</span>
            <input className="field-input mono narrow" value={selected.cueNumber} onChange={(e) => updateCue(selected.id, { cueNumber: e.target.value })} />
          </div>
          <div className="field-row">
            <span className="field-label">Name</span>
            <input className="field-input" value={selected.name} onChange={(e) => updateCue(selected.id, { name: e.target.value })} />
          </div>
          <div className="field-row">
            <span className="field-label">Type</span>
            <select className="field-select" value={selected.cueType || 'audio'} onChange={(e) => updateCue(selected.id, { cueType: e.target.value })}>
              {Object.entries(CUE_TYPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
          <div className="field-row">
            <span className="field-label">Color</span>
            <div className="color-chips">
              {[['', '#2a2a2a', '✕'], ['r', '#7a3a3a', ''], ['g', '#3a6a3a', ''], ['b', '#3a4a7a', ''], ['y', '#7a6a2a', ''], ['p', '#6a3a6a', '']].map(([v, bg, label]) => (
                <button key={v} className={`color-chip ${selected.color === v ? 'active' : ''}`} style={{ background: bg }} onClick={() => updateCue(selected.id, { color: v })} title={v || 'None'}>{label}</button>
              ))}
            </div>
          </div>
          <div className="field-row">
            <span className="field-label">Notes</span>
            <input className="field-input" value={selected.notes || ''} onChange={(e) => updateCue(selected.id, { notes: e.target.value })} placeholder="Notes for operator…" />
          </div>

          <div className="insp-section-title">Timing</div>
          <div className="field-row">
            <span className="field-label">Pre-wait</span>
            <input className="field-input mono narrow" type="number" step="0.1" min="0" value={selected.preWait ?? 0} onChange={(e) => updateCue(selected.id, { preWait: Number(e.target.value) || 0 })} />
            <span style={{ fontSize: 10, color: 'var(--text-3)' }}>s</span>
          </div>
          <div className="field-row">
            <span className="field-label">Post-wait</span>
            <input className="field-input mono narrow" type="number" step="0.1" min="0" value={selected.postWait ?? 0} onChange={(e) => updateCue(selected.id, { postWait: Number(e.target.value) || 0 })} />
            <span style={{ fontSize: 10, color: 'var(--text-3)' }}>s</span>
          </div>
          <div className="field-row">
            <span className="field-label">Continue</span>
            <select className="field-select" value={selected.continueMode || 'do_nothing'} onChange={(e) => updateCue(selected.id, { continueMode: e.target.value })}>
              <option value="do_nothing">Do not continue</option>
              <option value="auto_follow">Auto-follow</option>
            </select>
          </div>
          <label className="field-checkbox">
            <input type="checkbox" checked={!selected.disabled} onChange={(e) => updateCue(selected.id, { disabled: !e.target.checked })} />
            Enabled (armed)
          </label>
          <label className="field-checkbox">
            <input type="checkbox" checked={!!selected.autoFollow} onChange={(e) => updateCue(selected.id, { autoFollow: e.target.checked })} />
            Auto-follow next cue
          </label>
        </div>

        <div className="basics-col">
          {selected.cueType === 'memo' && (
            <>
              <div className="insp-section-title" style={{ marginTop: 0, borderTop: 'none', paddingTop: 0 }}>Memo</div>
              <textarea className="field-input" rows={4} style={{ resize: 'vertical', width: '100%' }} value={selected.memoText || ''} onChange={(e) => updateCue(selected.id, { memoText: e.target.value })} placeholder="Notes for operator…" />
            </>
          )}
          {['devamp', 'fade', 'stop', 'pause', 'resume', 'reset'].includes(selected.cueType || '') && (
            <>
              <div className="insp-section-title" style={{ marginTop: 0, borderTop: 'none', paddingTop: 0 }}>Target</div>
              <div className="field-row">
                <span className="field-label">Mode</span>
                <select className="field-select" value={selected.targetMode || 'all'} onChange={(e) => updateCue(selected.id, { targetMode: e.target.value })}>
                  <option value="all">All active</option>
                  <option value="single">Single cue</option>
                </select>
              </div>
              <div className="field-row">
                <span className="field-label">Target ID</span>
                <input className="field-input mono" value={selected.targetCueId || ''} onChange={(e) => updateCue(selected.id, { targetCueId: e.target.value })} placeholder="Cue number or ID" />
              </div>
            </>
          )}
          {selected.cueType === 'devamp' && (
            <>
              <div className="insp-section-title">Devamp</div>
              <div className="field-row">
                <span className="field-label">Mode</span>
                <select className="field-select" value={selected.devampMode || 'slice'} onChange={(e) => updateCue(selected.id, { devampMode: e.target.value })}>
                  <option value="slice">Current looping slice</option>
                  <option value="cue">Looping cue</option>
                </select>
              </div>
              <label className="field-checkbox"><input type="checkbox" checked={!!selected.devampStartNext} onChange={(e) => updateCue(selected.id, { devampStartNext: e.target.checked })} />Start next cue on devamp</label>
              <label className="field-checkbox"><input type="checkbox" checked={!!selected.devampStopTarget} disabled={!selected.devampStartNext} onChange={(e) => updateCue(selected.id, { devampStopTarget: e.target.checked })} />Stop target instead of continuing</label>
            </>
          )}
          {selected.cueType === 'group' && (
            <>
              <div className="insp-section-title" style={{ marginTop: 0, borderTop: 'none', paddingTop: 0 }}>Group</div>
              <div className="field-row">
                <span className="field-label">Mode</span>
                <select className="field-select" value={selected.groupMode || 'sequential'} onChange={(e) => updateCue(selected.id, { groupMode: e.target.value })}>
                  <option value="sequential">Sequential</option>
                  <option value="parallel">Parallel</option>
                </select>
              </div>
              <div className="field-row">
                <span className="field-label">Children</span>
                <input className="field-input" value={(selected.groupCueIds || []).join(', ')} onChange={(e) => updateCue(selected.id, { groupCueIds: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) })} placeholder="ID, cue number, or name…" />
              </div>
            </>
          )}
          {selected.cueType === 'audio' && (
            <>
              <div className="insp-section-title" style={{ marginTop: 0, borderTop: 'none', paddingTop: 0 }}>File Info</div>
              <div style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--accent)', marginBottom: 6, wordBreak: 'break-all' }}>
                {selected.sourceFileName || <span style={{ color: 'var(--text-3)', fontStyle: 'italic', fontFamily: 'inherit' }}>No file</span>}
              </div>
              {selected.durationSeconds > 0 && <div style={{ fontSize: 11, color: 'var(--text-2)' }}>Duration: {formatDur(selected.durationSeconds)}</div>}
              <div className="insp-section-title">Behavior</div>
              <label className="field-checkbox"><input type="checkbox" checked={selected.startBehavior !== 'resume'} onChange={(e) => updateCue(selected.id, { startBehavior: e.target.checked ? 'restart' : 'resume' })} />Restart on GO</label>
            </>
          )}
        </div>
      </div>
    );
  }

  function renderTimeLoopsTab() {
    if (!selected || selected.cueType !== 'audio') return (
      <div style={{ padding: 12 }}>
        <div className="field-row"><span className="field-label">Pre-wait</span><input className="field-input mono narrow" type="number" step="0.1" min="0" value={selected?.preWait ?? 0} onChange={(e) => selected && updateCue(selected.id, { preWait: Number(e.target.value) || 0 })} /></div>
        <div className="field-row"><span className="field-label">Post-wait</span><input className="field-input mono narrow" type="number" step="0.1" min="0" value={selected?.postWait ?? 0} onChange={(e) => selected && updateCue(selected.id, { postWait: Number(e.target.value) || 0 })} /></div>
      </div>
    );
    return (
      <div className="timeloops-layout">
        <div className="tl-col">
          <div className="insp-section-title" style={{ marginTop: 0, borderTop: 'none', paddingTop: 0 }}>Trim</div>
          <div className="field-row"><span className="field-label">Start</span><input className="field-input mono" type="number" step="0.001" min="0" value={selected.trimIn ?? 0} onChange={(e) => updateCue(selected.id, { trimIn: Number(e.target.value) || 0 })} /></div>
          <div className="field-row"><span className="field-label">End trim</span><input className="field-input mono" type="number" step="0.001" min="0" value={selected.trimOut ?? 0} onChange={(e) => updateCue(selected.id, { trimOut: Number(e.target.value) || 0 })} /></div>
          <div className="insp-section-title">Loop</div>
          <div className="field-row"><span className="field-label">Mode</span>
            <select className="field-select" value={selected.loopMode} onChange={(e) => updateCue(selected.id, { loopMode: e.target.value })}>
              <option value="none">Play once</option>
              <option value="count">Loop count</option>
              <option value="infinite">Infinite loop</option>
            </select>
          </div>
          {selected.loopMode === 'count' && <div className="field-row"><span className="field-label">Count</span><input className="field-input mono narrow" type="number" min="0" value={selected.loopCount ?? 0} onChange={(e) => updateCue(selected.id, { loopCount: Number(e.target.value) || 0 })} /></div>}
          <div className="field-row"><span className="field-label">Play count</span><input className="field-input mono narrow" type="number" min="1" value={selected.playCount ?? 1} onChange={(e) => updateCue(selected.id, { playCount: Number(e.target.value) || 1 })} /></div>
          <div className="insp-section-title">Vamp</div>
          <label className="field-checkbox"><input type="checkbox" checked={!!selected.vampEnabled} onChange={(e) => updateCue(selected.id, { vampEnabled: e.target.checked })} />Vamp until continue</label>
          <div className="field-row"><span className="field-label">Vamp in</span><input className="field-input mono" type="number" step="0.01" min="0" value={selected.vampStart ?? 0} onChange={(e) => updateCue(selected.id, { vampStart: Number(e.target.value) || 0 })} /></div>
          <div className="field-row"><span className="field-label">Vamp out</span><input className="field-input mono" type="number" step="0.01" min="0" value={selected.vampEnd ?? 0} onChange={(e) => updateCue(selected.id, { vampEnd: Number(e.target.value) || 0 })} /></div>
          {selected.vampEnabled && (
            <button style={{ width: '100%', marginTop: 4, color: 'var(--vamp-text)', borderColor: '#3a1a4a' }} onClick={() => releaseVamp(selected.id, true)}>Exit Vamp + Continue</button>
          )}
          <div className="insp-section-title">Rate</div>
          <div className="field-row"><span className="field-label">Rate</span><input className="field-input mono narrow" type="number" step="0.01" min="0.03" max="33" value={selected.rate ?? 1} onChange={(e) => updateCue(selected.id, { rate: Number(e.target.value) || 1 })} /></div>
          <div className="insp-section-title">Fade</div>
          <div className="field-row"><span className="field-label">Fade in</span><input className="field-input mono narrow" type="number" step="0.1" min="0" value={selected.fadeIn ?? 0} onChange={(e) => updateCue(selected.id, { fadeIn: Number(e.target.value) || 0 })} /><span style={{ fontSize: 10, color: 'var(--text-3)' }}>s</span></div>
          <div className="field-row"><span className="field-label">Fade out</span><input className="field-input mono narrow" type="number" step="0.1" min="0" value={selected.fadeOut ?? 0} onChange={(e) => updateCue(selected.id, { fadeOut: Number(e.target.value) || 0 })} /><span style={{ fontSize: 10, color: 'var(--text-3)' }}>s</span></div>
          <div className="insp-section-title">TC Trigger</div>
          <div className="field-row"><span className="field-label">At (sec)</span><input className="field-input mono narrow" type="number" min="0" value={selected.timecodeTrigger ?? ''} onChange={(e) => updateCue(selected.id, { timecodeTrigger: e.target.value === '' ? null : Number(e.target.value) })} placeholder="—" /></div>
        </div>

        <div className="tl-main">
          <WaveformEditor
            cue={selected}
            onChangeCue={(patch) => updateCue(selected.id, patch)}
            onSeek={seekOnWaveformClick ? seekToSeconds : null}
            playbackSeconds={playbackClock.current}
            followPlayback={status === 'playing' || status === 'vamping'}
          />
        </div>

        <div className="tl-col">
          <div className="insp-section-title" style={{ marginTop: 0, borderTop: 'none', paddingTop: 0 }}>Level</div>
          <div className="field-row"><span className="field-label">Gain</span><input className="field-input mono narrow" type="number" step="0.01" min="0" max="2" value={selected.gain ?? 1} onChange={(e) => updateCue(selected.id, { gain: Number(e.target.value) })} /></div>
          <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{Math.round((selected.gain ?? 1) * 100)}%</div>
          <input type="range" min="0" max="2" step="0.01" value={selected.gain ?? 1} onChange={(e) => updateCue(selected.id, { gain: Number(e.target.value) })} style={{ width: '100%', accentColor: 'var(--accent)', marginTop: 6 }} />
          <div className="insp-section-title">Pan</div>
          <div className="field-row"><span className="field-label">Pan</span><input className="field-input mono narrow" type="number" step="0.01" min="-1" max="1" value={selected.pan ?? 0} onChange={(e) => updateCue(selected.id, { pan: Number(e.target.value) || 0 })} /></div>
          <input type="range" min="-1" max="1" step="0.01" value={selected.pan ?? 0} onChange={(e) => updateCue(selected.id, { pan: Number(e.target.value) })} style={{ width: '100%', accentColor: 'var(--accent)', marginTop: 6 }} />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-3)' }}><span>L</span><span>C</span><span>R</span></div>
          <div className="insp-section-title">Waveform</div>
          <label className="field-checkbox">
            <input type="checkbox" checked={seekOnWaveformClick} onChange={(e) => setSeekOnWaveformClick(e.target.checked)} />
            Click = seek
          </label>
        </div>
      </div>
    );
  }

  function renderIOTab() {
    if (!selected || selected.cueType !== 'audio') return <div style={{ padding: 12, color: 'var(--text-3)' }}>Select an audio cue.</div>;
    return (
      <div className="io-layout">
        <div className="field-label" style={{ marginBottom: 4 }}>Audio file</div>
        <div className={`io-file-target ${!selected.fileUrl ? 'empty' : ''}`}>{selected.fileUrl ? (selected.sourceFileName || selected.fileUrl) : 'No file assigned'}</div>
        <div className="io-btn-row">
          <label className="upload-label">
            <button>Choose File…</button>
            <input type="file" accept=".aiff,.aif,.wav,.caf,.aac,.mp4,.m4a,.mp3,audio/*" onChange={(e) => {
              const file = e.target.files?.[0]; if (!file) return;
              updateCue(selected.id, { fileUrl: URL.createObjectURL(file), sourceFileName: file.name, name: selected.name || file.name.replace(/\.[^.]+$/, '') });
            }} />
          </label>
          <button onClick={async () => {
            if (!window.desktopBridge?.pickAudio) return;
            const picked = await window.desktopBridge.pickAudio();
            if (!picked) return;
            updateCue(selected.id, { fileUrl: picked.fileUrl, sourceFileName: picked.fileName, name: selected.name || picked.fileName.replace(/\.[^.]+$/, '') });
          }}>Pick from Disk</button>
          <button onClick={() => updateCue(selected.id, { fileUrl: '', sourceFileName: '', durationSeconds: 0 })} style={{ color: 'var(--stop-text)' }}>Clear</button>
        </div>
        <div className="insp-section-title">Output</div>
        <div className="field-row"><span className="field-label">Device</span>
          <select className="field-select" value={selected.outputDeviceId} onChange={(e) => updateCue(selected.id, { outputDeviceId: e.target.value })}>
            {outputs.map((o) => <option key={o.deviceId} value={o.deviceId}>{o.label || o.deviceId}</option>)}
          </select>
        </div>
        <div className="field-row"><span className="field-label">Patch</span>
          <select className="field-select" value={selected.outputPatch || 'default'} onChange={(e) => updateCue(selected.id, { outputPatch: e.target.value })}>
            <option value="default">Default</option>
            <option value="backup">Backup</option>
            <option value="unpatched">(unpatched)</option>
          </select>
        </div>
        <div className="insp-section-title">OSC Bridge</div>
        <div className="field-row"><span className="field-label">URL</span><input className="field-input mono" value={oscUrl} onChange={(e) => setOscUrl(e.target.value)} /></div>
        <button style={{ marginTop: 6 }} onClick={() => void go(selected.id, true)}>▶ Preview Cue</button>
      </div>
    );
  }

  function renderFadeTab() {
    if (!selected) return null;
    return (
      <div className="fade-layout">
        <div className="fade-settings">
          <div className="insp-section-title" style={{ marginTop: 0, borderTop: 'none', paddingTop: 0 }}>Fade Levels</div>
          <div className="field-row"><span className="field-label">Fade in</span><input className="field-input mono narrow" type="number" step="0.1" min="0" value={selected.fadeIn ?? 0} onChange={(e) => updateCue(selected.id, { fadeIn: Number(e.target.value) || 0 })} /><span style={{ fontSize: 10, color: 'var(--text-3)' }}>s</span></div>
          <div className="field-row"><span className="field-label">Fade out</span><input className="field-input mono narrow" type="number" step="0.1" min="0" value={selected.fadeOut ?? 0} onChange={(e) => updateCue(selected.id, { fadeOut: Number(e.target.value) || 0 })} /><span style={{ fontSize: 10, color: 'var(--text-3)' }}>s</span></div>
          <div className="insp-section-title">Gain</div>
          <div className="field-row"><span className="field-label">Cue gain</span><input className="field-input mono narrow" type="number" step="0.01" min="0" max="2" value={selected.gain ?? 1} onChange={(e) => updateCue(selected.id, { gain: Number(e.target.value) })} /></div>
          <div className="insp-section-title">Curve</div>
        </div>
        <div className="fade-curve-area">
          <canvas ref={fadeCvs} id="fade-canvas" />
          <div className="curve-presets">
            {[['scurve', 'S-curve'], ['linear', 'Linear'], ['log', 'Logarithmic'], ['exp', 'Exponential']].map(([v, l]) => (
              <button key={v} className={`curve-preset-btn ${fadeCurveType === v ? 'active' : ''}`} onClick={() => { setFadeCurveType(v); setTimeout(drawFadeCurve, 10); }}>{l}</button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  function renderTriggersTab() {
    if (!selected) return null;
    return (
      <div className="triggers-layout">
        <div className="trigger-section">
          <div className="trigger-section-title">MIDI Trigger</div>
          <div className="trigger-row">
            <button onClick={async () => {
              if (!navigator.requestMIDIAccess) return;
              const access = await navigator.requestMIDIAccess();
              access.inputs.forEach((input) => {
                input.onmidimessage = (event) => {
                  const [sb, note] = event.data;
                  if ((sb & 0xf0) !== 0x90) return;
                  if (note === 60) void go();
                  if (note === 61) void next();
                  if (note === 62) void previous();
                  if (note === 63) pause();
                  if (note === 64) stop();
                };
              });
            }}>Enable MIDI</button>
            <span style={{ fontSize: 11, color: 'var(--text-2)' }}>C3=GO, C#3=Next, D3=Prev, D#3=Pause, E3=Stop</span>
          </div>
        </div>
        <div className="trigger-section">
          <div className="trigger-section-title">Timecode Trigger (LTC/MTC)</div>
          <div className="trigger-row">
            <span className="field-label" style={{ width: 60 }}>At (sec)</span>
            <input className="field-input mono" style={{ width: 90 }} type="number" min="0" value={selected.timecodeTrigger ?? ''} onChange={(e) => updateCue(selected.id, { timecodeTrigger: e.target.value === '' ? null : Number(e.target.value) })} placeholder="—" />
            {selected.timecodeTrigger != null && <span style={{ fontSize: 11, color: 'var(--text-2)' }}>= {formatClock(selected.timecodeTrigger)}</span>}
          </div>
        </div>
        <div className="trigger-section">
          <div className="trigger-section-title">OSC</div>
          <div className="trigger-row">
            <input className="field-input mono" style={{ flex: 1 }} value={oscUrl} onChange={(e) => setOscUrl(e.target.value)} placeholder="ws://localhost:53000" />
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-2)', lineHeight: 1.8 }}>
            /go · /pause · /stop · /next · /prev
          </div>
        </div>
      </div>
    );
  }

  // ─── JSX ──────────────────────────────────────────────────────────────────
  return (
    <div className={`app ${showMode ? 'showMode' : ''}`}>

      {/* MENUBAR */}
      <header className="menubar">
        <span className="app-title">SHOWPLAYER</span>
        <details className="menu-item" onClick={(e) => e.stopPropagation()}>
          <summary>File</summary>
          <div className="menu-body">
            <button onClick={() => importRef.current?.click()}>Import Showfile…</button>
            <button onClick={exportShowfile}>Export Showfile…</button>
            <hr />
            <button onClick={createCueList}>New Cue List</button>
            <button onClick={deleteCueList} disabled={workspace.cueLists.length <= 1}>Delete Cue List</button>
          </div>
        </details>
        <details className="menu-item" onClick={(e) => e.stopPropagation()}>
          <summary>Edit</summary>
          <div className="menu-body">
            <button onClick={undo}>Undo  ⌘Z</button>
            <button onClick={redo}>Redo  ⌘Y</button>
            <hr />
            <button onClick={renumberActiveCueList}>Renumber Cues</button>
            <button onClick={removeSelectedCue} disabled={!selected}>Delete Selected</button>
            <button onClick={duplicateSelected} disabled={!selected}>Duplicate Selected</button>
          </div>
        </details>
        <details className="menu-item" onClick={(e) => e.stopPropagation()}>
          <summary>Cue</summary>
          <div className="menu-body">
            {Object.entries(CUE_TYPES).map(([k, v]) => <button key={k} onClick={() => addCueOfType(k)}>New {v.label} Cue</button>)}
          </div>
        </details>
        <details className="menu-item" onClick={(e) => e.stopPropagation()}>
          <summary>Tools</summary>
          <div className="menu-body">
            <button onClick={() => selected && void go(selected.id, true)} disabled={!selected}>Preview Selected</button>
            <button onClick={() => selected && releaseVamp(selected.id, true)} disabled={!selected?.vampEnabled}>Exit Vamp + Continue</button>
            <hr />
            <button onClick={() => applyWorkspace((prev) => ({
              ...prev, cueLists: prev.cueLists.map((l) => l.id !== prev.activeCueListId ? l : { ...l, cues: l.cues.map((c) => (!c.outputPatch || c.outputPatch === 'unpatched') ? { ...c, outputPatch: 'default' } : c) })
            }))}>Fix Unpatched Cues</button>
            <button onClick={() => setSeekOnWaveformClick((v) => !v)}>{seekOnWaveformClick ? '✓ ' : ''}Waveform Click = Seek</button>
          </div>
        </details>
        <div className="menu-spacer" />
        <span className="timecode-display">TC {new Date(timecode * 1000).toISOString().slice(11, 19)}</span>
      </header>

      {/* MASTHEAD */}
      <div className="masthead">
        <button className="go-btn" onClick={() => void go()}>GO</button>

        <div className="masthead-center">
          <span className="standby-label">Standing by</span>
          <span className={`standby-cue-name ${status}`}>{playheadCue?.name || '—'}</span>
          <input className="standby-notes-input" value={selected?.notes || ''} onChange={(e) => selected && updateCue(selected.id, { notes: e.target.value })} placeholder="Notes…" />
        </div>

        <div className="transport-group">
          <button className="t-btn" title="Previous (↑)" onClick={() => void previous()}>⏮</button>
          <button className="t-btn pause-btn" title="Pause (P)" onClick={pause}>⏸</button>
          <button className="t-btn stop-btn" title="Stop (S)" onClick={() => stop()}>⏹</button>
          <button className="t-btn stop-btn" title="Fade All" onClick={fadeAll}>Fade</button>
          <div className="transport-sep" />
          <button className="t-btn" title="Next (↓)" onClick={() => void next()}>⏭</button>
          <button className="t-btn panic-btn" title="Panic — stop all immediately" onClick={() => stop()}>PANIC</button>
          <div className="transport-sep" />
          {playheadCue?.vampEnabled && (
            <button className="t-btn vamp-btn" onClick={() => releaseVamp(playheadCueId, true)}>DEVAMP ▶</button>
          )}
        </div>

        <div className="transport-sep" />
        <span className={`status-pill ${status}`}>{status.toUpperCase()}</span>

        <div className="transport-sep" />
        <div className="master-vol-group">
          <span className="master-vol-label">Master</span>
          <input type="range" min="0" max="1" step="0.01" value={masterVolume} onChange={(e) => setMasterVolume(Number(e.target.value))} />
          <span className="master-vol-val">{Math.round(masterVolume * 100)}%</span>
        </div>

        <div className="transport-sep" />
        <div className="mode-group">
          <button className={!showMode ? 'active' : ''} onClick={() => setShowMode(false)}>Edit</button>
          <button className={showMode ? 'active' : ''} onClick={() => setShowMode(true)}>Show</button>
        </div>
      </div>

      {/* CUE TYPE TOOLBAR */}
      <div className="cue-toolbar">
        {Object.entries(CUE_TYPES).map(([k, v]) => (
          <button key={k} className="cue-type-btn" onClick={() => addCueOfType(k)}>
            <span className="ct-swatch" style={{ background: v.color }} />
            {v.label}
          </button>
        ))}
        <div className="toolbar-sep" />
        <label style={{ cursor: 'pointer', display: 'contents' }}>
          <button className="cue-type-btn" style={{ color: 'var(--running-text)', borderColor: 'var(--go-border)' }}>+ Drop Audio Files</button>
          <input type="file" accept="audio/*" multiple style={{ display: 'none' }} onChange={(e) => addCuesFromFiles(e.target.files)} />
        </label>
        <div className="toolbar-spacer" />
        <span className={`preflight-indicator ${preflight.ready ? 'ready' : 'warn'}`}>
          {preflight.ready ? '✓ Ready' : `${preflight.missingFile} missing · ${preflight.unpatched} unpatched`}
        </span>
        <span style={{ fontSize: 11, color: 'var(--text-3)', marginLeft: 6 }}>{cues.length} cues</span>
      </div>

      {/* WORKSPACE */}
      <div className="workspace">

        {/* SIDEBAR */}
        <aside className="sidebar">
          <div className="sidebar-tab-bar">
            <button className={`sidebar-tab ${activeSidebarTab === 'lists' ? 'active' : ''}`} onClick={() => setActiveSidebarTab('lists')}>Lists</button>
            <button className={`sidebar-tab ${activeSidebarTab === 'active' ? 'active' : ''}`} onClick={() => setActiveSidebarTab('active')}>Active</button>
          </div>
          <div className="sidebar-list">
            {activeSidebarTab === 'lists' && workspace.cueLists.map((list) => (
              <button key={list.id} className={`sidebar-list-item ${list.id === workspace.activeCueListId ? 'active' : ''}`} onClick={() => setActiveCueList(list.id)}>
                <span className="sidebar-list-icon" style={{ background: list.id === workspace.activeCueListId ? 'var(--accent)' : 'var(--accent-dim)' }} />
                {list.title}
              </button>
            ))}
            {activeSidebarTab === 'active' && (
              runningPlayers.length === 0
                ? <div style={{ padding: '8px 10px', fontSize: 11, color: 'var(--text-3)' }}>No active cues</div>
                : runningPlayers.map((p) => {
                    const c = getCueById(p.cueId) || p.cueSnapshot;
                    return <div key={p.id} className="active-cue-item"><div className="active-dot" />{c?.cueNumber} {c?.name}</div>;
                  })
            )}
          </div>
          <div className="sidebar-actions">
            <button onClick={createCueList} title="New Cue List">+</button>
            <button onClick={deleteCueList} disabled={workspace.cueLists.length <= 1} title="Delete">✕</button>
          </div>
        </aside>

        {/* CENTER */}
        <div className="center-pane">

          {/* CUE LIST HEADER */}
          <div className="cue-list-header">
            <div className="col-hdr" />
            <div className="col-hdr">Num</div>
            <div className="col-hdr">Name / Target</div>
            <div className="col-hdr right">Pre-wait</div>
            <div className="col-hdr right">Duration</div>
            <div className="col-hdr right">Post-wait</div>
            <div className="col-hdr right">Elapsed</div>
            <div className="col-hdr right">Arm</div>
            <div className="col-hdr right">→</div>
          </div>

          {/* CUE LIST */}
          <div
            className={`cue-list-scroll cue-list-drop-zone ${dragActive ? 'drag-over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragActive(false); }}
            onDrop={(e) => {
              e.preventDefault(); setDragActive(false);
              if (e.dataTransfer.files.length) { addCuesFromFiles(e.dataTransfer.files); return; }
            }}
          >
            {cues.map(renderCueRow)}
            {dragActive && <div className="drop-hint-overlay">Drop audio files to create cues</div>}
          </div>

          {/* NOW-RUNNING BAR */}
          <div className="now-running-bar">
            <div className="nrb-cue-info">
              <span className="nrb-current">{playheadCue?.name || '—'}{playheadCue?.vampEnabled ? <span className="nrb-vamp-badge" style={{ marginLeft: 6 }}>VAMP</span> : ''}</span>
              <span className="nrb-next">Next: {nextCue?.name || '—'}</span>
            </div>
            <div className="nrb-progress-wrap">
              <div className="nrb-progress-track" onClick={(e) => {
                if (progressDuration <= 0) return;
                const rect = e.currentTarget.getBoundingClientRect();
                seekToSeconds((e.clientX - rect.left) / rect.width * progressDuration);
              }}>
                <div className="nrb-progress-fill" style={{ width: `${progressPercent}%` }} />
              </div>
              <div className="nrb-times"><span>{formatClock(progressCurrent)}</span><span>−{formatClock(remainingSeconds)}</span></div>
            </div>
            <span className="nrb-remaining">{formatClock(remainingSeconds)}</span>
          </div>

          {/* RESIZE HANDLE */}
          <div className="resize-handle" onMouseDown={startResizeDrag} />

          {/* INSPECTOR */}
          <div className="inspector" style={{ height: inspectorHeight }}>
            {selectedWarnings.length > 0 && (
              <div className="warning-bar">{selectedWarnings.map((w) => <span key={w}>⚠ {w}</span>)}</div>
            )}
            <div className="inspector-tabbar">
              {['basics', 'timeloops', 'io', 'fade', 'triggers'].map((tab) => (
                <button key={tab} className={`insp-tab ${activeTab === tab ? 'active' : ''}`} onClick={() => { setActiveTab(tab); setTimeout(drawFadeCurve, 20); }}>
                  {tab === 'basics' ? 'Basics' : tab === 'timeloops' ? 'Time & Loops' : tab === 'io' ? 'I/O' : tab === 'fade' ? 'Fade' : 'Triggers'}
                </button>
              ))}
            </div>
            <div className="inspector-body">
              <div className={`insp-tab-content ${activeTab === 'basics' ? 'visible' : ''}`}>{renderBasicsTab()}</div>
              <div className={`insp-tab-content ${activeTab === 'timeloops' ? 'visible' : ''}`}>{renderTimeLoopsTab()}</div>
              <div className={`insp-tab-content ${activeTab === 'io' ? 'visible' : ''}`}>{renderIOTab()}</div>
              <div className={`insp-tab-content ${activeTab === 'fade' ? 'visible' : ''}`}>{renderFadeTab()}</div>
              <div className={`insp-tab-content ${activeTab === 'triggers' ? 'visible' : ''}`}>{renderTriggersTab()}</div>
            </div>
          </div>

        </div>
      </div>

      {/* FOOTER */}
      <footer className="footer">
        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
          {runningPlayers.length} running · {cues.length} cues · {workspace.cueLists.length} list{workspace.cueLists.length !== 1 ? 's' : ''}
        </span>
        <div className="footer-spacer" style={{ flex: 1 }} />
        <input className="osc-input" value={oscUrl} onChange={(e) => setOscUrl(e.target.value)} placeholder="OSC ws://…" title="OSC WebSocket URL" />
        <button className="footer-btn" onClick={exportShowfile}>Export</button>
        <button className="footer-btn" onClick={() => importRef.current?.click()}>Import</button>
      </footer>

      {/* CONTEXT MENU */}
      {ctxMenu && (
        <div ref={ctxMenuRef} className="ctx-menu" style={{ left: ctxMenu.x, top: ctxMenu.y }}>
          <button className="ctx-item" onClick={() => { void go(ctxMenu.cueId); setCtxMenu(null); }}>GO Cue</button>
          <button className="ctx-item" onClick={() => { setSelectedCueId(ctxMenu.cueId); setPlayheadCueId(ctxMenu.cueId); setCtxMenu(null); }}>Move Playhead Here</button>
          <button className="ctx-item" onClick={() => { const c = getCueById(ctxMenu.cueId); if (c) updateCue(c.id, { disabled: !c.disabled }); setCtxMenu(null); }}>{getCueById(ctxMenu.cueId)?.disabled ? 'Enable Cue' : 'Disable Cue'}</button>
          <div className="ctx-sep" />
          <button className="ctx-item" onClick={() => { setSelectedCueId(ctxMenu.cueId); duplicateSelected(); setCtxMenu(null); }}>Duplicate</button>
          <div className="ctx-sep" />
          <button className="ctx-item danger" onClick={() => { removeCueById(ctxMenu.cueId); setCtxMenu(null); }}>Delete Cue</button>
        </div>
      )}

      {/* HIDDEN IMPORT */}
      <input ref={importRef} type="file" accept="application/json" style={{ display: 'none' }} onChange={(e) => { importShowfileFile(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}
