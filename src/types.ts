export type AppPhase = 'opening' | 'transitioning' | 'active' | 'denied';

export type InteractionMode =
  | 'tear'
  | 'stretch'
  | 'echo'
  | 'gravity'
  | 'sculpture'
  | 'freeze'
  | 'observer'
  | 'timerain';

export type RecordingAspect = 'landscape' | 'portrait';

export type CameraSourceType = 'webcam' | 'synthetic' | 'none';

export type QualityTier = 'high' | 'medium' | 'low';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface HandState {
  id: number;
  handedness: 'Left' | 'Right';
  landmarks: Vec3[]; // mirrored screen coords: x,y in [0,1], y=0 top, z relative depth
  palmCenter: Vec2;
  palmScale: number; // distance wrist to middle MCP in normalized units
  velocity: Vec2; // normalized units per second
  speed: number;
  depthApprox: number; // derived from palm scale
  orientation: number; // radians
  thumbTip: Vec2;
  indexTip: Vec2;
  middleTip: Vec2;
  ringTip: Vec2;
  pinkyTip: Vec2;
  pinchDistance: number; // normalized to palmScale
  isPinching: boolean;
  isOpenPalm: boolean;
  isClosedFist: boolean;
  fistHoldDuration: number; // seconds
  pinchPoint: Vec2;
}

export interface HistoricalHandSnapshot {
  palmCenter: Vec2;
  isOpenPalm: boolean;
  palmScale: number;
  landmarks: Vec2[];
}

export interface HistoricalFrameMeta {
  slot: number;
  sequenceNumber: number;
  timestampMs: number;
  hasMask: boolean;
  hands: HistoricalHandSnapshot[];
}

export interface TimeSampleInfo {
  layerA: number;
  layerB: number;
  frac: number;
  actualAgeSec: number;
  maxAvailableAgeSec: number;
  valid: boolean;
  sequenceNumber: number;
}

export interface PointerState {
  x: number; // normalized [0,1], y=0 top
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  isDown: boolean;
  button: number;
  active: boolean;
  lastMoveMs: number;
}

export interface PerfStats {
  fps: number;
  frameTimeMs: number;
  visionFps: number;
  historyFilledSlots: number;
  historyCapacity: number;
  historyMaxAgeSec: number;
  historyResolution: string;
  historyMemoryMiB: number;
  particleCount: number;
  qualityTier: QualityTier;
  handsDetected: number;
  hasSegmentation: boolean;
}

export interface GuidedState {
  active: boolean;
  step: number; // 0..4
  elapsedSec: number;
  prompt: string;
  waitingForGesture: boolean;
  completed: boolean;
}

export interface EngineSnapshot {
  phase: AppPhase;
  mode: InteractionMode;
  modeLabel: string;
  modeNumber: string;
  instruction: string;
  sourceType: CameraSourceType;
  elapsedSec: number;
  activeTimeOffsetSec: number;
  showTimeOffset: boolean;
  echoRecording: boolean;
  echoCountdownSec: number;
  echoActive: boolean;
  echoHighFiveReady: boolean;
  echoImpactFlash: boolean;
  gravityCharge: number; // 0..1
  gravityCollapsed: boolean;
  tearPinned: boolean;
  freezeActive: boolean;
  observerSelectedAgeSec: number | null;
  observerSelectedFrame: number | null;
  isRecording: boolean;
  recordingElapsedSec: number;
  isMuted: boolean;
  volume: number;
  visionStatus: 'idle' | 'loading' | 'ready' | 'unavailable';
  cameraError: string | null;
  guided: GuidedState;
  perf: PerfStats;
}

export const MODE_META: Record<
  InteractionMode,
  { number: string; label: string; shortLabel: string; defaultInstruction: string; key: string }
> = {
  tear: {
    number: '01',
    label: 'TEMPORAL RUPTURE',
    shortLabel: 'tear',
    defaultInstruction: 'pinch the air. pull gently.',
    key: '1',
  },
  stretch: {
    number: '02',
    label: 'STRETCH THE PAST',
    shortLabel: 'stretch',
    defaultInstruction: 'pinch with both hands. move up to travel back.',
    key: '2',
  },
  echo: {
    number: '03',
    label: 'MEET YOURSELF',
    shortLabel: 'echo',
    defaultInstruction: 'raise an open palm. wait five seconds.',
    key: '3',
  },
  gravity: {
    number: '04',
    label: 'GRAVITY COLLAPSE',
    shortLabel: 'gravity',
    defaultInstruction: 'close your fist. hold until reality bends.',
    key: '4',
  },
  sculpture: {
    number: '05',
    label: 'TEMPORAL SCULPTURE',
    shortLabel: 'sculpture',
    defaultInstruction: 'sweep your hand across time.',
    key: '5',
  },
  freeze: {
    number: '06',
    label: 'FREEZE REALITY',
    shortLabel: 'freeze',
    defaultInstruction: 'click or press space to crystallize a frame.',
    key: '6',
  },
  observer: {
    number: '07',
    label: 'THE OBSERVER',
    shortLabel: 'observer',
    defaultInstruction: 'scroll or move to walk through memory.',
    key: 'O',
  },
  timerain: {
    number: '08',
    label: 'TIME RAIN',
    shortLabel: 'rain',
    defaultInstruction: 'move to bend falling moments.',
    key: 'T',
  },
};
