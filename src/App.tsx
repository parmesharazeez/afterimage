import React, { useEffect, useRef, useState } from 'react';
import { HudOverlay } from './components/HudOverlay';
import { OpeningScreen } from './components/OpeningScreen';
import { AfterimageEngine } from './engine/AfterimageEngine';
import type { EngineSnapshot, InteractionMode } from './types';

function supportsWebGL2(): boolean {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2'));
  } catch {
    return false;
  }
}

const INITIAL_SNAPSHOT: EngineSnapshot = {
  phase: 'opening',
  mode: 'tear',
  modeLabel: 'TEMPORAL RUPTURE',
  modeNumber: '01',
  instruction: 'pinch the air. pull gently.',
  sourceType: 'none',
  elapsedSec: 0,
  activeTimeOffsetSec: 0,
  showTimeOffset: false,
  echoRecording: false,
  echoCountdownSec: 0,
  echoActive: false,
  echoHighFiveReady: false,
  echoImpactFlash: false,
  gravityCharge: 0,
  gravityCollapsed: false,
  tearPinned: false,
  freezeActive: false,
  observerSelectedAgeSec: null,
  observerSelectedFrame: null,
  isRecording: false,
  recordingElapsedSec: 0,
  isMuted: false,
  volume: 0.45,
  visionStatus: 'idle',
  cameraError: null,
  guided: {
    active: false,
    step: 0,
    elapsedSec: 0,
    prompt: '',
    waitingForGesture: false,
    completed: false,
  },
  perf: {
    fps: 0,
    frameTimeMs: 0,
    visionFps: 0,
    historyFilledSlots: 0,
    historyCapacity: 120,
    historyMaxAgeSec: 0,
    historyResolution: '384×216',
    historyMemoryMiB: 38,
    particleCount: 0,
    qualityTier: 'high',
    handsDetected: 0,
    hasSegmentation: false,
  },
};

export const App: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AfterimageEngine | null>(null);
  const [snap, setSnap] = useState<EngineSnapshot>(INITIAL_SNAPSHOT);
  const [webglOk] = useState<boolean>(() => supportsWebGL2());
  const [showHelp, setShowHelp] = useState(false);
  const [showCapture, setShowCapture] = useState(false);

  useEffect(() => {
    if (!webglOk || !containerRef.current) return;
    const engine = new AfterimageEngine(containerRef.current, (next) => {
      setSnap(next);
    });
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [webglOk]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const engine = engineRef.current;
      if (!engine) return;
      const key = e.key.toLowerCase();

      if (key === 'escape') {
        setShowHelp(false);
        setShowCapture(false);
        return;
      }

      if (snap.phase !== 'active') return;

      const modeMap: Record<string, InteractionMode> = {
        '1': 'tear',
        '2': 'stretch',
        '3': 'echo',
        '4': 'gravity',
        '5': 'sculpture',
        '6': 'freeze',
      };
      if (modeMap[key]) {
        engine.setMode(modeMap[key]);
      } else if (key === 'o') {
        engine.setMode(snap.mode === 'observer' ? 'tear' : 'observer');
      } else if (key === 't') {
        engine.setMode(snap.mode === 'timerain' ? 'tear' : 'timerain');
      } else if (key === 'p') {
        engine.toggleTearPin();
      } else if (key === ' ') {
        e.preventDefault();
        if (snap.mode === 'freeze') {
          engine.toggleFreeze();
        } else if (snap.mode === 'echo') {
          engine.triggerEchoRecording();
        } else {
          engine.toggleFreeze();
        }
      } else if (key === 'm') {
        engine.toggleMute();
      } else if (key === 'f') {
        engine.toggleFullscreen();
      } else if (key === 'h' || key === '?') {
        setShowHelp((v) => !v);
      } else if (key === 'c') {
        setShowCapture((v) => !v);
      } else if (key === 'g') {
        if (snap.guided.active) engine.stopGuidedSequence();
        else engine.startGuidedSequence();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [snap.phase, snap.mode, snap.guided.active]);

  if (!webglOk) {
    return (
      <div className="fallback-screen">
        <h1 className="opening-wordmark" style={{ fontSize: '3.2rem' }}>
          afterimage.
        </h1>
        <p className="opening-subtitle">a mirror with a memory.</p>
        <p className="opening-privacy" style={{ maxWidth: 420, lineHeight: 1.7 }}>
          this experiment requires WebGL2 to manipulate historical camera frames in real time.
          please open in a current version of Chrome, Safari, or Edge.
        </p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="afterimage-root">
      <OpeningScreen
        phase={snap.phase}
        cameraError={snap.cameraError}
        onEnter={() => void engineRef.current?.enterMirror(false)}
        onEnterDemo={() => void engineRef.current?.enterMirror(true)}
        onRetryCamera={() => void engineRef.current?.retryWebcam()}
      />

      <HudOverlay
        snap={snap}
        onSelectMode={(m) => engineRef.current?.setMode(m)}
        onToggleMute={() => engineRef.current?.toggleMute()}
        onVolumeChange={(v) => engineRef.current?.setVolume(v)}
        onToggleFullscreen={() => engineRef.current?.toggleFullscreen()}
        onStopCamera={() => engineRef.current?.stopCamera()}
        onStartGuided={() => engineRef.current?.startGuidedSequence()}
        onStopGuided={() => engineRef.current?.stopGuidedSequence()}
        onCaptureStill={(aspect) => {
          const r = engineRef.current?.captureStill(aspect);
          return r ? { url: r.url, filename: r.filename } : { url: '', filename: 'afterimage.png' };
        }}
        onStartRecording={(aspect, includeEndTitle, onDone) =>
          engineRef.current?.startRecording(aspect, includeEndTitle, onDone) ?? {
            ok: false,
            error: 'Engine unavailable.',
          }
        }
        onStopRecording={() => engineRef.current?.stopRecording()}
        showHelp={showHelp}
        setShowHelp={setShowHelp}
        showCapture={showCapture}
        setShowCapture={setShowCapture}
      />
    </div>
  );
};

export default App;
