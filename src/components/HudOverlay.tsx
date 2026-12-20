import React, { useEffect, useState } from 'react';
import {
  MODE_META,
  type EngineSnapshot,
  type InteractionMode,
  type RecordingAspect,
} from '../types';
import type { RecordingResult } from '../engine/RecordingEngine';

interface HudOverlayProps {
  snap: EngineSnapshot;
  onSelectMode: (mode: InteractionMode) => void;
  onToggleMute: () => void;
  onVolumeChange: (v: number) => void;
  onToggleFullscreen: () => void;
  onStopCamera: () => void;
  onStartGuided: () => void;
  onStopGuided: () => void;
  onCaptureStill: (aspect: RecordingAspect) => { url: string; filename: string };
  onStartRecording: (
    aspect: RecordingAspect,
    includeEndTitle: boolean,
    onDone: (res: RecordingResult) => void,
  ) => { ok: boolean; error?: string };
  onStopRecording: () => void;
  showHelp: boolean;
  setShowHelp: (v: boolean) => void;
  showCapture: boolean;
  setShowCapture: (v: boolean) => void;
}

const PRIMARY_MODES: InteractionMode[] = ['tear', 'stretch', 'echo', 'gravity', 'sculpture', 'freeze'];

function formatClock(sec: number): string {
  const total = Math.max(0, sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const cs = Math.floor((total % 1) * 100);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export const HudOverlay: React.FC<HudOverlayProps> = ({
  snap,
  onSelectMode,
  onToggleMute,
  onVolumeChange,
  onToggleFullscreen,
  onStopCamera,
  onStartGuided,
  onStopGuided,
  onCaptureStill,
  onStartRecording,
  onStopRecording,
  showHelp,
  setShowHelp,
  showCapture,
  setShowCapture,
}) => {
  const [idle, setIdle] = useState(false);
  const [showVolume, setShowVolume] = useState(false);
  const [aspect, setAspect] = useState<RecordingAspect>('landscape');
  const [includeEndTitle, setIncludeEndTitle] = useState(true);
  const [stillPreview, setStillPreview] = useState<{ url: string; filename: string } | null>(null);
  const [clipResult, setClipResult] = useState<RecordingResult | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);

  useEffect(() => {
    let timer = window.setTimeout(() => setIdle(true), 4200);
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 4200);
    };
    window.addEventListener('pointermove', wake, { passive: true });
    window.addEventListener('pointerdown', wake, { passive: true });
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, []);

  // Revoke object URLs on unmount/reset
  useEffect(() => {
    return () => {
      if (clipResult?.url) URL.revokeObjectURL(clipResult.url);
    };
  }, [clipResult]);

  if (snap.phase !== 'active') return null;

  const bufferRatio = snap.perf.historyCapacity > 0 ? snap.perf.historyFilledSlots / snap.perf.historyCapacity : 0;
  const isDemo = snap.sourceType === 'synthetic';

  const handleTakeStill = () => {
    const res = onCaptureStill(aspect);
    setClipResult(null);
    setStillPreview(res);
    setRecordError(null);
  };

  const handleToggleRec = () => {
    if (snap.isRecording) {
      onStopRecording();
      return;
    }
    setStillPreview(null);
    if (clipResult?.url) URL.revokeObjectURL(clipResult.url);
    setClipResult(null);
    const started = onStartRecording(aspect, includeEndTitle, (res) => {
      setClipResult(res);
      setShowCapture(true);
    });
    if (!started.ok) {
      setRecordError(started.error ?? 'Recording unavailable.');
    } else {
      setRecordError(null);
      setShowCapture(false);
    }
  };

  return (
    <>
      {/* Floating genuine timestamp when manipulating time */}
      {snap.showTimeOffset && snap.activeTimeOffsetSec > 0.05 && (
        <div className="hud-time-offset">−{snap.activeTimeOffsetSec.toFixed(2)}s</div>
      )}

      {/* Guided sequence prompt */}
      {snap.guided.active && (
        <div className="hud-guided-banner">
          <div className="hud-guided-label">
            guided sequence · {snap.guided.step + 1}/5
            <button
              type="button"
              className="hud-ctrl-btn"
              style={{ marginLeft: 12 }}
              onClick={onStopGuided}
            >
              [ exit ]
            </button>
          </div>
          <div className="hud-guided-text">{snap.guided.prompt}</div>
        </div>
      )}

      {/* Echo recording indicator */}
      {snap.echoRecording && (
        <div className="hud-echo-badge">
          <span className="hud-dot recording" />
          <span>capturing echo · {snap.echoCountdownSec.toFixed(1)}s</span>
        </div>
      )}

      {/* Observer selected memory frame indicator */}
      {snap.mode === 'observer' && snap.observerSelectedAgeSec !== null && (
        <div className="hud-echo-badge">
          <span>
            frame #{snap.observerSelectedFrame} · −{snap.observerSelectedAgeSec.toFixed(2)}s
          </span>
        </div>
      )}

      <div className={`hud-layer${idle && !showHelp && !showCapture && !snap.isRecording ? ' idle' : ''}`}>
        {/* Top Row */}
        <div className="hud-row">
          <div className="hud-top-left">
            <span className="hud-brand">AFTERIMAGE.</span>
            <span className="hud-mode-label">
              {snap.modeNumber} / {snap.modeLabel}
            </span>
          </div>

          <div className="hud-top-right">
            <div className="hud-live-row">
              {snap.isRecording ? (
                <>
                  <span className="hud-dot recording" />
                  <span style={{ color: 'var(--signal-red)' }}>
                    REC {formatClock(snap.recordingElapsedSec)}
                  </span>
                </>
              ) : (
                <>
                  <span className={`hud-dot${isDemo ? ' demo' : ''}`} />
                  <span>{isDemo ? 'DEMO' : 'LIVE'}</span>
                  <span>{formatClock(snap.elapsedSec)}</span>
                </>
              )}
            </div>
            <div className="hud-buffer-track" title="Historical frame memory buffer">
              <div
                className="hud-buffer-fill"
                style={{ transform: `scaleX(${Math.max(0.02, bufferRatio)})` }}
              />
            </div>
            <span className="hud-sub-status">
              {snap.perf.historyMaxAgeSec.toFixed(1)}s memory
              {snap.visionStatus === 'loading' ? ' · loading vision' : ''}
              {snap.visionStatus === 'ready' ? ` · ${snap.perf.handsDetected}h` : ''}
            </span>
          </div>
        </div>

        {/* Bottom Row */}
        <div className="hud-row bottom">
          <div className="hud-bottom-left">
            <span className="hud-interaction-title">
              {MODE_META[snap.mode].label}
              {snap.tearPinned && snap.mode === 'tear' ? ' · pinned' : ''}
            </span>
            <p className="hud-instruction">{snap.instruction}</p>
            <div className="hud-mode-strip" role="tablist" aria-label="Interactions">
              {PRIMARY_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={snap.mode === m}
                  className={`hud-mode-btn${snap.mode === m ? ' active' : ''}`}
                  onClick={() => onSelectMode(m)}
                >
                  {MODE_META[m].shortLabel}
                </button>
              ))}
              <button
                type="button"
                className={`hud-mode-btn${snap.guided.active ? ' active' : ''}`}
                onClick={snap.guided.active ? onStopGuided : onStartGuided}
              >
                {snap.guided.active ? 'stop guide' : 'guided 20s'}
              </button>
            </div>
          </div>

          <div className="hud-bottom-right">
            {showVolume && (
              <div className="hud-volume-row">
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={snap.isMuted ? 0 : snap.volume}
                  onChange={(e) => onVolumeChange(Number(e.target.value))}
                  className="hud-volume-slider"
                  aria-label="Audio volume"
                />
              </div>
            )}
            <div className="hud-controls">
              <button
                type="button"
                className="hud-ctrl-btn"
                onClick={() => {
                  onToggleMute();
                  setShowVolume(true);
                }}
              >
                {snap.isMuted ? 'sound off' : 'sound'}
              </button>
              <button
                type="button"
                className={`hud-ctrl-btn${snap.isRecording ? ' active' : ''}`}
                onClick={() => (snap.isRecording ? onStopRecording() : setShowCapture(true))}
              >
                {snap.isRecording ? 'stop rec' : 'capture'}
              </button>
              <button type="button" className="hud-ctrl-btn" onClick={onToggleFullscreen}>
                fullscreen
              </button>
              <button type="button" className="hud-ctrl-btn" onClick={() => setShowHelp(true)}>
                help
              </button>
              {!isDemo && (
                <button type="button" className="hud-ctrl-btn" onClick={onStopCamera}>
                  stop cam
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Capture / Recording Modal */}
      {showCapture && (
        <div className="modal-backdrop" onClick={() => setShowCapture(false)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">capture memory</h2>
              <button type="button" className="modal-close" onClick={() => setShowCapture(false)}>
                [ close ]
              </button>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="modal-btn"
                style={aspect === 'landscape' ? { background: 'var(--ivory)', color: 'var(--obsidian)' } : undefined}
                onClick={() => setAspect('landscape')}
              >
                landscape 16:9
              </button>
              <button
                type="button"
                className="modal-btn"
                style={aspect === 'portrait' ? { background: 'var(--ivory)', color: 'var(--obsidian)' } : undefined}
                onClick={() => setAspect('portrait')}
              >
                vertical 9:16
              </button>
            </div>

            <label className="toggle-label">
              <input
                type="checkbox"
                checked={includeEndTitle}
                onChange={(e) => setIncludeEndTitle(e.target.checked)}
              />
              append minimal end title card to video clip
            </label>

            {recordError && (
              <p className="modal-note" style={{ color: 'var(--signal-red)' }}>
                {recordError}
              </p>
            )}

            <div className="modal-actions">
              <button type="button" className="modal-btn" onClick={handleTakeStill}>
                save still frame
              </button>
              <button
                type="button"
                className={`modal-btn${snap.isRecording ? ' danger' : ''}`}
                onClick={handleToggleRec}
              >
                {snap.isRecording ? 'stop recording' : 'record clip'}
              </button>
            </div>

            {stillPreview && (
              <>
                <img src={stillPreview.url} alt="Captured AFTERIMAGE still" className="modal-preview" />
                <div className="modal-actions">
                  <a href={stillPreview.url} download={stillPreview.filename} className="modal-btn" style={{ textDecoration: 'none' }}>
                    download png
                  </a>
                </div>
              </>
            )}

            {clipResult && (
              <>
                <video src={clipResult.url} controls playsInline className="modal-preview" />
                <div className="modal-actions">
                  <a
                    href={clipResult.url}
                    download={`afterimage-${clipResult.aspect}.${clipResult.extension}`}
                    className="modal-btn"
                    style={{ textDecoration: 'none' }}
                  >
                    download {clipResult.extension} ({clipResult.durationSec.toFixed(1)}s)
                  </a>
                </div>
              </>
            )}

            <p className="modal-note">
              recordings stay entirely on your device until you explicitly download them.
            </p>
          </div>
        </div>
      )}

      {/* Help & Real Instrument Diagnostics Modal */}
      {showHelp && (
        <div className="modal-backdrop" onClick={() => setShowHelp(false)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">instruments & gestures</h2>
              <button type="button" className="modal-close" onClick={() => setShowHelp(false)}>
                [ close ]
              </button>
            </div>

            <div className="modal-grid">
              <div className="modal-grid-row">
                <span className="modal-grid-key">1 · tear time</span>
                <span className="modal-grid-val">pinch & drag / p pin</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">2 · stretch past</span>
                <span className="modal-grid-val">two-hand pinch / drag</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">3 · meet yourself</span>
                <span className="modal-grid-val">open palm → wait 5s</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">4 · gravity collapse</span>
                <span className="modal-grid-val">hold fist 700ms</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">5 · sculpture</span>
                <span className="modal-grid-val">sweep across screen</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">6 · freeze reality</span>
                <span className="modal-grid-val">space / click point cloud</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">O · the observer</span>
                <span className="modal-grid-val">hidden 3d memory corridor</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">T · time rain</span>
                <span className="modal-grid-val">hidden temporal strips</span>
              </div>
            </div>

            <div className="modal-grid" style={{ borderTop: '1px solid rgba(241,239,231,0.1)', paddingTop: 14 }}>
              <div className="modal-grid-row">
                <span className="modal-grid-key">render rate</span>
                <span className="modal-grid-val">{snap.perf.fps} fps ({snap.perf.frameTimeMs.toFixed(1)} ms)</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">vision rate</span>
                <span className="modal-grid-val">{snap.perf.visionFps} hz ({snap.perf.qualityTier})</span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">ring buffer</span>
                <span className="modal-grid-val">
                  {snap.perf.historyFilledSlots}/{snap.perf.historyCapacity} · {snap.perf.historyResolution}
                </span>
              </div>
              <div className="modal-grid-row">
                <span className="modal-grid-key">memory array</span>
                <span className="modal-grid-val">{snap.perf.historyMemoryMiB.toFixed(1)} MiB (local GPU)</span>
              </div>
            </div>

            <p className="modal-note">
              estimated 3d depth in freeze mode is artistic (luminance, gradient, and mask). all camera processing executes locally on your device. created by parmeshar azeez singh bawa · zyreon.co.
            </p>
          </div>
        </div>
      )}
    </>
  );
};
