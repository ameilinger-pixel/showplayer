import React, { useEffect, useMemo, useRef, useState } from 'react';
import { decodeAudioFromUrl, makeWaveformPeaks } from './audioDecode';

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function secondsToX(seconds, duration, width) {
  if (!duration || duration <= 0) return 0;
  return (seconds / duration) * width;
}

function xToSeconds(x, duration, width) {
  if (!width || width <= 0) return 0;
  return (x / width) * duration;
}

export default function WaveformEditor({
  cue,
  onChangeCue,
  onSeek,
  playbackSeconds = null,
  followPlayback = false,
  disabled = false,
}) {
  const canvasRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [peaks, setPeaks] = useState(null);
  const [duration, setDuration] = useState(0);
  const [cursorSeconds, setCursorSeconds] = useState(0);
  const [selectedSliceIndex, setSelectedSliceIndex] = useState(-1);
  const [zoom, setZoom] = useState(1);
  const [viewStart, setViewStart] = useState(0);
  const [selectionRange, setSelectionRange] = useState(null); // {start,end}
  const [contextMenu, setContextMenu] = useState(null); // {x,y}
  const [proposedVamp, setProposedVamp] = useState(null); // {start,end,score} | null
  const dragRef = useRef(null);
  const rootRef = useRef(null);

  const trimIn = Number(cue?.trimIn || 0);
  const trimOut = Number(cue?.trimOut || 0);
  const vampEnabled = !!cue?.vampEnabled;
  const vampStart = Number(cue?.vampStart || 0);
  const vampEnd = Number(cue?.vampEnd || 0);
  const slices = useMemo(
    () => (cue?.slices || [])
      .map((s) => Number(s))
      .filter((s) => Number.isFinite(s))
      .sort((a, b) => a - b),
    [cue?.slices]
  );
  const slicePlayCounts = useMemo(
    () => (Array.isArray(cue?.slicePlayCounts) ? cue.slicePlayCounts : []),
    [cue?.slicePlayCounts]
  );
  const viewDuration = useMemo(() => {
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur) return 0;
    return dur / Math.max(1, zoom);
  }, [cue?.durationSeconds, duration, zoom]);
  const viewEnd = viewStart + viewDuration;

  const toViewX = (seconds, width) => ((seconds - viewStart) / Math.max(0.0001, viewDuration)) * width;
  const toSeconds = (x, width) => viewStart + xToSeconds(x, viewDuration, width);

  useEffect(() => {
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur || !viewDuration) return;
    setViewStart((prev) => clamp(prev, 0, Math.max(0, dur - viewDuration)));
  }, [cue?.durationSeconds, duration, viewDuration]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!cue?.fileUrl) {
        setPeaks(null);
        setDuration(0);
        return;
      }
      setLoading(true);
      try {
        const audioBuffer = await decodeAudioFromUrl(cue.fileUrl);
        if (cancelled) return;
        setDuration(audioBuffer.duration || 0);
        const p = makeWaveformPeaks(audioBuffer, 900);
        if (cancelled) return;
        setPeaks(p);
        onChangeCue?.({ durationSeconds: audioBuffer.duration || 0 });
      } catch (err) {
        console.warn('decode failed', err);
        if (!cancelled) {
          setPeaks(null);
          setDuration(0);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cue?.fileUrl]);

  const draw = useMemo(() => {
    return () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const cssWidth = canvas.clientWidth || 1;
      const cssHeight = canvas.clientHeight || 1;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(cssWidth * dpr);
      canvas.height = Math.floor(cssHeight * dpr);
      ctx.scale(dpr, dpr);

      ctx.clearRect(0, 0, cssWidth, cssHeight);
      ctx.fillStyle = '#0f1217';
      ctx.fillRect(0, 0, cssWidth, cssHeight);

      const dur = duration || Number(cue?.durationSeconds || 0) || 0;
      // waveform
      if (peaks && peaks.length) {
        ctx.strokeStyle = '#4c79ff';
        ctx.lineWidth = 1;
        const mid = cssHeight / 2;
        const maxH = cssHeight * 0.42;
        ctx.beginPath();
        for (let i = 0; i < peaks.length; i += 1) {
          if (!dur) break;
          const t = (i / Math.max(1, peaks.length - 1)) * dur;
          if (t < viewStart || t > viewEnd) continue;
          const x = toViewX(t, cssWidth);
          const h = peaks[i] * maxH;
          ctx.moveTo(x, mid - h);
          ctx.lineTo(x, mid + h);
        }
        ctx.stroke();
      } else {
        ctx.fillStyle = '#9aa3b2';
        ctx.font = '12px -apple-system, BlinkMacSystemFont, Segoe UI, Arial';
        ctx.fillText(loading ? 'Loading waveform…' : 'No waveform', 10, 20);
      }

      // trim/vamp overlays
      if (dur > 0) {
        const xTrimIn = toViewX(trimIn, cssWidth);
        const xTrimOut = toViewX(Math.max(0, dur - trimOut), cssWidth);

        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.fillRect(0, 0, xTrimIn, cssHeight);
        ctx.fillRect(xTrimOut, 0, cssWidth - xTrimOut, cssHeight);

        ctx.strokeStyle = '#f4f7ff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(xTrimIn, 0); ctx.lineTo(xTrimIn, cssHeight);
        ctx.moveTo(xTrimOut, 0); ctx.lineTo(xTrimOut, cssHeight);
        ctx.stroke();

        if (vampEnabled && vampEnd > vampStart) {
          const xs = toViewX(vampStart, cssWidth);
          const xe = toViewX(vampEnd, cssWidth);
          ctx.fillStyle = 'rgba(208,43,143,0.25)';
          ctx.fillRect(xs, 0, Math.max(0, xe - xs), cssHeight);
          ctx.strokeStyle = '#d02b8f';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(xs, 0); ctx.lineTo(xs, cssHeight);
          ctx.moveTo(xe, 0); ctx.lineTo(xe, cssHeight);
          ctx.stroke();
        }

        // slice markers and play-count labels
        const slicePoints = slices.filter((s) => s > trimIn && s < Math.max(trimIn, dur - trimOut));
        ctx.strokeStyle = '#65d06f';
        ctx.lineWidth = 2;
        slicePoints.forEach((sliceAt, i) => {
          if (sliceAt < viewStart || sliceAt > viewEnd) return;
          const x = toViewX(sliceAt, cssWidth);
          if (i === selectedSliceIndex) {
            ctx.strokeStyle = '#f7ff82';
            ctx.lineWidth = 3;
          } else {
            ctx.strokeStyle = '#65d06f';
            ctx.lineWidth = 2;
          }
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, cssHeight);
          ctx.stroke();
        });

        const segmentBounds = [trimIn, ...slicePoints, Math.max(trimIn, dur - trimOut)];
        ctx.font = '11px -apple-system, BlinkMacSystemFont, Segoe UI, Arial';
        segmentBounds.slice(0, -1).forEach((start, i) => {
          const end = segmentBounds[i + 1];
          const center = (toViewX(start, cssWidth) + toViewX(end, cssWidth)) / 2;
          const val = slicePlayCounts[i] !== undefined && slicePlayCounts[i] !== '' ? String(slicePlayCounts[i]) : '1';
          ctx.fillStyle = '#8df59a';
          ctx.fillText(val, center - 4, cssHeight - 8);
        });

        const cursorX = toViewX(cursorSeconds, cssWidth);
        if (cursorX >= 0 && cursorX <= cssWidth) {
          ctx.strokeStyle = '#ffcf5a';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cursorX, 0);
          ctx.lineTo(cursorX, cssHeight);
          ctx.stroke();
        }

        if (selectionRange) {
          const s = Math.min(selectionRange.start, selectionRange.end);
          const e = Math.max(selectionRange.start, selectionRange.end);
          const xs = toViewX(s, cssWidth);
          const xe = toViewX(e, cssWidth);
          ctx.fillStyle = 'rgba(255, 207, 90, 0.22)';
          ctx.fillRect(xs, 0, Math.max(0, xe - xs), cssHeight);
          ctx.strokeStyle = '#ffcf5a';
          ctx.lineWidth = 1;
          ctx.strokeRect(xs, 0, Math.max(0, xe - xs), cssHeight);
        }
        if (proposedVamp) {
          const xs = toViewX(proposedVamp.start, cssWidth);
          const xe = toViewX(proposedVamp.end, cssWidth);
          ctx.fillStyle = 'rgba(89, 215, 255, 0.20)';
          ctx.fillRect(xs, 0, Math.max(0, xe - xs), cssHeight);
          ctx.strokeStyle = '#59d7ff';
          ctx.lineWidth = 2;
          ctx.strokeRect(xs, 1, Math.max(0, xe - xs), cssHeight - 2);
        }
      }
    };
  }, [cue?.durationSeconds, cursorSeconds, duration, loading, peaks, proposedVamp, selectedSliceIndex, selectionRange, slicePlayCounts, slices, trimIn, trimOut, vampEnabled, vampEnd, vampStart, viewDuration, viewEnd, viewStart]);

  useEffect(() => {
    draw();
  }, [draw]);

  useEffect(() => {
    setProposedVamp(null);
  }, [cue?.id, cue?.fileUrl]);

  useEffect(() => {
    if (!followPlayback || !Number.isFinite(playbackSeconds) || dragRef.current) return;
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur) return;
    const clamped = clamp(Number(playbackSeconds), 0, dur);
    setCursorSeconds(clamped);
    if (clamped < viewStart || clamped > viewEnd) {
      const nextStart = clamp(clamped - (viewDuration * 0.5), 0, Math.max(0, dur - viewDuration));
      setViewStart(nextStart);
    }
  }, [playbackSeconds, followPlayback, duration, cue?.durationSeconds, viewStart, viewEnd, viewDuration]);

  function handlePointerDown(e) {
    if (disabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const w = rect.width || 1;
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur) return;

    const xTrimIn = toViewX(trimIn, w);
    const xTrimOut = toViewX(Math.max(0, dur - trimOut), w);
    const xVampStart = toViewX(vampStart, w);
    const xVampEnd = toViewX(vampEnd, w);

    const near = (a) => Math.abs(x - a) <= 8;
    let target = null;
    if (near(xTrimIn)) target = 'trimIn';
    else if (near(xTrimOut)) target = 'trimOut';
    else if (vampEnabled && vampEnd > vampStart && near(xVampStart)) target = 'vampStart';
    else if (vampEnabled && vampEnd > vampStart && near(xVampEnd)) target = 'vampEnd';
    if (!target) {
      const secs = clamp(toSeconds(x, w), 0, dur);
      dragRef.current = { target: 'selection', selectionStart: secs };
      setSelectionRange({ start: secs, end: secs });
      setContextMenu(null);
      canvas.setPointerCapture?.(e.pointerId);
      return;
    }

    dragRef.current = { target, startX: x, startValues: { trimIn, trimOut, vampStart, vampEnd } };
    canvas.setPointerCapture?.(e.pointerId);
  }

  function handleCanvasClick(e) {
    if (dragRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const w = rect.width || 1;
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur) return;
    const seconds = clamp(toSeconds(x, w), 0, dur);
    setCursorSeconds(seconds);

    const nearestIdx = slices.findIndex((sliceAt) => Math.abs(sliceAt - seconds) <= 0.05);
    setSelectedSliceIndex(nearestIdx);
    if (onSeek) onSeek(seconds);
  }

  function handleCanvasDoubleClick() {
    if (disabled) return;
    const bounds = getSelectionBounds();
    if (bounds) {
      onChangeCue?.({ vampEnabled: true, vampStart: bounds.start, vampEnd: bounds.end });
      return;
    }
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur) return;
    const start = clamp(cursorSeconds, 0, dur);
    const end = clamp(start + 2, start + 0.05, dur);
    onChangeCue?.({ vampEnabled: true, vampStart: start, vampEnd: end });
  }

  function getSelectionBounds() {
    if (!selectionRange) return null;
    const start = Math.min(selectionRange.start, selectionRange.end);
    const end = Math.max(selectionRange.start, selectionRange.end);
    if (end - start < 0.03) return null;
    return { start, end };
  }

  function applySelectionAsVamp() {
    if (disabled) return;
    const bounds = getSelectionBounds();
    if (bounds) {
      onChangeCue?.({ vampEnabled: true, vampStart: bounds.start, vampEnd: bounds.end });
      setContextMenu(null);
      return;
    }
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur) return;
    const start = clamp(cursorSeconds, 0, dur);
    const end = clamp(start + 2, start + 0.05, dur);
    onChangeCue?.({ vampEnabled: true, vampStart: start, vampEnd: end });
    setContextMenu(null);
  }

  function applySelectionAsTrim() {
    if (disabled) return;
    const bounds = getSelectionBounds();
    if (!bounds) return;
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    const trimOut = Math.max(0, dur - bounds.end);
    onChangeCue?.({ trimIn: bounds.start, trimOut });
    setContextMenu(null);
  }

  function addSlicesFromSelection() {
    if (disabled) return;
    const bounds = getSelectionBounds();
    if (!bounds) return;
    const nextSlices = [...slices, bounds.start, bounds.end]
      .sort((a, b) => a - b)
      .filter((s, i, arr) => i === 0 || Math.abs(s - arr[i - 1]) >= 0.05);
    onChangeCue?.({
      slices: nextSlices,
      slicePlayCounts: new Array(nextSlices.length + 1).fill('1'),
    });
    setContextMenu(null);
  }

  function addSliceAt(seconds) {
    if (disabled) return;
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur) return;
    const trimStart = Number(cue?.trimIn || 0);
    const trimEnd = Math.max(trimStart, dur - Number(cue?.trimOut || 0));
    const candidate = clamp(seconds, trimStart, trimEnd);
    const nextSlices = [...slices, candidate]
      .sort((a, b) => a - b)
      .filter((s, i, arr) => i === 0 || Math.abs(s - arr[i - 1]) >= 0.05);
    onChangeCue?.({
      slices: nextSlices,
      slicePlayCounts: new Array(nextSlices.length + 1).fill('1'),
    });
  }

  function autoVampFromAnalysis() {
    if (disabled) return;
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur || !peaks?.length) return;
    const trimStart = Number(cue?.trimIn || 0);
    const trimEnd = Math.max(trimStart + 0.2, dur - Number(cue?.trimOut || 0));
    const selection = getSelectionBounds();
    const baseStart = selection ? selection.start : clamp(cursorSeconds - 0.8, trimStart, trimEnd - 0.3);
    const baseEnd = selection ? selection.end : clamp(cursorSeconds + 0.8, baseStart + 0.3, trimEnd);

    const idxAt = (sec) => Math.max(0, Math.min(peaks.length - 1, Math.round((sec / dur) * (peaks.length - 1))));
    const valAt = (i) => Math.abs(peaks[Math.max(0, Math.min(peaks.length - 1, i))] || 0);
    const avgNear = (i, w = 6) => {
      let sum = 0;
      let n = 0;
      for (let x = i - w; x <= i + w; x += 1) {
        sum += valAt(x);
        n += 1;
      }
      return n ? sum / n : 0;
    };
    const windowDiff = (a, b, w = 14) => {
      let sum = 0;
      let n = 0;
      for (let d = -w; d <= w; d += 1) {
        sum += Math.abs(valAt(a + d) - valAt(b + d));
        n += 1;
      }
      return n ? sum / n : 0;
    };

    let best = null;
    const lenMin = Math.max(0.7, baseEnd - baseStart - 1.2);
    const lenMax = Math.min(6, baseEnd - baseStart + 1.4);
    for (let start = Math.max(trimStart, baseStart - 2.0); start <= Math.min(trimEnd - lenMin, baseStart + 2.0); start += 0.05) {
      for (let len = lenMin; len <= lenMax; len += 0.05) {
        const end = start + len;
        if (end > trimEnd) continue;
        const sIdx = idxAt(start);
        const eIdx = idxAt(end);
        const edgeMatch = windowDiff(sIdx, eIdx, 16);
        const edgeEnergyPenalty = (avgNear(sIdx, 4) + avgNear(eIdx, 4)) * 0.35;
        const beatBias = Math.abs(len - 2.0) * 0.03; // slight bias toward practical loop lengths
        const score = edgeMatch + edgeEnergyPenalty + beatBias;
        if (!best || score < best.score) best = { start, end, score };
      }
    }

    if (best) {
      setProposedVamp({
        start: Number(best.start.toFixed(3)),
        end: Number(best.end.toFixed(3)),
        score: best.score,
      });
    }
    setContextMenu(null);
  }

  function applyProposedVamp() {
    if (!proposedVamp) return;
    onChangeCue?.({
      vampEnabled: true,
      vampStart: proposedVamp.start,
      vampEnd: proposedVamp.end,
    });
    setSelectionRange({ start: proposedVamp.start, end: proposedVamp.end });
    setProposedVamp(null);
  }

  function rejectProposedVamp() {
    setProposedVamp(null);
  }

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onKeyDown = (e) => {
      if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        addSliceAt(cursorSeconds);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedSliceIndex >= 0) {
        e.preventDefault();
        const nextSlices = slices.filter((_, i) => i !== selectedSliceIndex);
        setSelectedSliceIndex(-1);
        onChangeCue?.({
          slices: nextSlices,
          slicePlayCounts: new Array(nextSlices.length + 1).fill('1'),
        });
      }
    };
    el.addEventListener('keydown', onKeyDown);
    return () => el.removeEventListener('keydown', onKeyDown);
  }, [cursorSeconds, onChangeCue, selectedSliceIndex, slices]);

  function handlePointerMove(e) {
    if (!dragRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const w = rect.width || 1;
    const dur = duration || Number(cue?.durationSeconds || 0) || 0;
    if (!dur) return;

    const s = dragRef.current.startValues;
    const target = dragRef.current.target;

    const secs = clamp(toSeconds(x, w), 0, dur);

    if (target === 'selection') {
      setSelectionRange({ start: dragRef.current.selectionStart, end: secs });
      return;
    }
    if (target === 'trimIn') {
      onChangeCue?.({ trimIn: secs });
    } else if (target === 'trimOut') {
      const newTrimOut = clamp(dur - secs, 0, dur);
      onChangeCue?.({ trimOut: newTrimOut });
    } else if (target === 'vampStart') {
      onChangeCue?.({ vampStart: secs, vampEnd: Math.max(secs, s.vampEnd) });
    } else if (target === 'vampEnd') {
      onChangeCue?.({ vampEnd: Math.max(s.vampStart, secs) });
    }
  }

  function handlePointerUp(e) {
    const canvas = canvasRef.current;
    const endedDrag = dragRef.current;
    dragRef.current = null;
    canvas?.releasePointerCapture?.(e.pointerId);
    if (endedDrag?.target === 'selection') {
      setSelectedSliceIndex(-1);
    }
  }

  function handleContextMenu(e) {
    e.preventDefault();
    if (disabled) return;
    const canvas = canvasRef.current;
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const w = rect.width || 1;
      const dur = duration || Number(cue?.durationSeconds || 0) || 0;
      if (dur) {
        const seconds = clamp(toSeconds(x, w), 0, dur);
        setCursorSeconds(seconds);
      }
    }
    const wrap = rootRef.current?.getBoundingClientRect();
    const menuWidth = 250;
    const menuHeight = 170;
    const localX = e.clientX - (wrap?.left || 0);
    const localY = e.clientY - (wrap?.top || 0);
    const wrapWidth = wrap?.width || 0;
    const wrapHeight = wrap?.height || 0;
    const x = Math.max(6, Math.min(localX, Math.max(6, wrapWidth - menuWidth - 6)));
    const y = Math.max(6, Math.min(localY, Math.max(6, wrapHeight - menuHeight - 6)));
    setContextMenu({ x, y });
  }

  return (
    <div className="waveformWrap" ref={rootRef} tabIndex={0}>
      <div className="sliceToolbar">
        <span>Slice cursor: {cursorSeconds.toFixed(3)}s</span>
        <span>Zoom: {zoom.toFixed(1)}x</span>
        <button type="button" onClick={() => setZoom((z) => clamp(Number((z / 1.5).toFixed(2)), 1, 40))}>-</button>
        <button type="button" onClick={() => setZoom((z) => clamp(Number((z * 1.5).toFixed(2)), 1, 40))}>+</button>
        <button type="button" onClick={() => { setZoom(1); setViewStart(0); }}>Fit</button>
        <button
          type="button"
          onClick={() => {
            const dur = duration || Number(cue?.durationSeconds || 0) || 0;
            if (!dur) return;
            const nextZoom = clamp(Number((zoom * 2).toFixed(2)), 1, 40);
            const nextViewDuration = dur / nextZoom;
            setZoom(nextZoom);
            setViewStart(clamp(cursorSeconds - (nextViewDuration / 2), 0, Math.max(0, dur - nextViewDuration)));
          }}
        >
          Zoom to Cursor
        </button>
        <button
          type="button"
          onClick={() => addSliceAt(cursorSeconds)}
        >
          Add Slice (M)
        </button>
        <button
          type="button"
          onClick={autoVampFromAnalysis}
          disabled={disabled || !peaks?.length}
        >
          Auto Vamp
        </button>
        {proposedVamp && (
          <>
            <button type="button" onClick={applyProposedVamp} disabled={disabled}>Apply Auto Vamp</button>
            <button type="button" onClick={rejectProposedVamp}>Cancel Auto Vamp</button>
            <span>Proposed {proposedVamp.start.toFixed(2)}s - {proposedVamp.end.toFixed(2)}s</span>
          </>
        )}
        <button
          type="button"
          disabled={selectedSliceIndex < 0}
          onClick={() => {
            if (selectedSliceIndex < 0) return;
            const nextSlices = slices.filter((_, i) => i !== selectedSliceIndex);
            setSelectedSliceIndex(-1);
            onChangeCue?.({
              slices: nextSlices,
              slicePlayCounts: new Array(nextSlices.length + 1).fill('1'),
            });
          }}
        >
          Delete Slice
        </button>
        <button
          type="button"
          onClick={() => onChangeCue?.({ slices: [], slicePlayCounts: ['1'] })}
        >
          Delete All
        </button>
        <span>Tip: drag-select waveform, right-click, then choose Vamp Selection.</span>
      </div>
      <canvas
        ref={canvasRef}
        className="waveform"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onClick={handleCanvasClick}
        onDoubleClick={handleCanvasDoubleClick}
        onContextMenu={handleContextMenu}
      />
      {contextMenu && (
        <div className="waveContextMenu" style={{ left: contextMenu.x, top: contextMenu.y }}>
          <button type="button" onClick={applySelectionAsVamp} disabled={disabled}>Vamp Selection</button>
          <button
            type="button"
            onClick={() => {
              const dur = duration || Number(cue?.durationSeconds || 0) || 0;
              if (!dur) return;
              const start = clamp(cursorSeconds, 0, dur);
              const end = clamp(start + 2, start + 0.05, dur);
              onChangeCue?.({ vampEnabled: true, vampStart: start, vampEnd: end });
              setContextMenu(null);
            }}
            disabled={disabled}
          >
            Vamp 2s at Cursor
          </button>
          <button type="button" onClick={applySelectionAsTrim} disabled={disabled || !getSelectionBounds()}>Trim to Selection</button>
          <button type="button" onClick={addSlicesFromSelection} disabled={disabled || !getSelectionBounds()}>Add Slice Markers at Selection</button>
          <button type="button" onClick={autoVampFromAnalysis} disabled={disabled || !peaks?.length}>Auto Vamp (Analyze)</button>
          {proposedVamp && <button type="button" onClick={applyProposedVamp} disabled={disabled}>Apply Proposed Auto Vamp</button>}
          <button type="button" onClick={() => setContextMenu(null)}>Cancel</button>
        </div>
      )}
      <div className="sliceCounts">
        {new Array((slices?.length || 0) + 1).fill(0).map((_, i) => (
          <label key={`slice-count-${i}`}>
            Slice {i + 1}
            <input
              value={slicePlayCounts[i] ?? '1'}
              onChange={(e) => {
                const val = e.target.value;
                const next = new Array((slices.length || 0) + 1).fill('1').map((__, idx) => String(slicePlayCounts[idx] ?? '1'));
                next[i] = val;
                onChangeCue?.({ slicePlayCounts: next });
              }}
              title="Use 0 to skip, number for repeat count, or any letter for infinite loop"
            />
          </label>
        ))}
      </div>
    </div>
  );
}

