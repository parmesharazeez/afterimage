import * as THREE from 'three';
import {
  MODE_META,
  type AppPhase,
  type EngineSnapshot,
  type HandState,
  type InteractionMode,
  type PointerState,
  type QualityTier,
  type RecordingAspect,
} from '../types';
import { AudioEngine } from './AudioEngine';
import { CameraManager } from './CameraManager';
import { GestureRecognizer } from './GestureRecognizer';
import { GestureStateMachine } from './GestureStateMachine';
import { HistoryBuffer } from './HistoryBuffer';
import { ObserverScene } from './ObserverScene';
import { ParticleSystem } from './ParticleSystem';
import { RecordingEngine, type RecordingResult } from './RecordingEngine';
import { FULLSCREEN_VERT, OPENING_FIELD_FRAG, TEMPORAL_MIRROR_FRAG } from './shaders';
import { VisionEngine } from './VisionEngine';

const MAX_TEAR_POINTS = 16;

function detectQualityTier(): QualityTier {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 8;
  const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  if (isMobile || mem <= 4 || cores <= 4) return 'medium';
  return 'high';
}

export class AfterimageEngine {
  private readonly container: HTMLElement;
  private readonly onSnapshot: (snap: EngineSnapshot) => void;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly canvas: HTMLCanvasElement;

  private readonly cameraMgr: CameraManager;
  private readonly history: HistoryBuffer;
  private readonly vision: VisionEngine;
  private readonly gestureRec: GestureRecognizer;
  private readonly gsm: GestureStateMachine;
  private readonly audio: AudioEngine;
  private readonly recorder: RecordingEngine;
  private readonly particles: ParticleSystem;
  private readonly observer: ObserverScene;

  // Render scenes
  private readonly quadGeo: THREE.PlaneGeometry;
  private readonly orthoCam: THREE.OrthographicCamera;
  private readonly openingScene: THREE.Scene;
  private readonly openingMat: THREE.ShaderMaterial;
  private readonly mainScene: THREE.Scene;
  private readonly mainMat: THREE.ShaderMaterial;

  // Live texture (VideoTexture or CanvasTexture depending on source)
  private liveTexture: THREE.Texture | null = null;
  private liveFlipY = 1;
  private mirrorLive = 1;

  // Sculpture time-slice velocity canvas
  private readonly sculpCanvas: HTMLCanvasElement;
  private readonly sculpCtx: CanvasRenderingContext2D;
  private readonly sculpTex: THREE.CanvasTexture;
  private sculpEnergy = 0;

  // Engine state
  private phase: AppPhase = 'opening';
  private rafId: number | null = null;
  private disposed = false;
  private lastFrameMs = 0;
  private sessionStartMs = 0;
  private entryMix = 0;
  private revealProgress = 0;
  private lastSnapshotMs = 0;
  private qualityTier: QualityTier;

  // Pointer / keyboard input
  private pointer: PointerState = {
    x: 0.5,
    y: 0.5,
    prevX: 0.5,
    prevY: 0.5,
    vx: 0,
    vy: 0,
    isDown: false,
    button: 0,
    active: false,
    lastMoveMs: 0,
  };
  private pointerDownDuration = 0;

  // Interaction A — Tear Time
  private tearPoints: THREE.Vector2[] = [];
  private tearStrength = 0;
  private tearPinned = false;
  private tearActiveNow = false;
  private didTearOnce = false;

  // Interaction B — Stretch The Past
  private stretchStrength = 0;
  private stretchCenter = new THREE.Vector2(0.5, 0.5);
  private stretchHalfSize = new THREE.Vector2(0.24, 0.24);
  private stretchTargetAgeSec = 3.5;
  private stretchActiveNow = false;

  // Interaction C — Meet Yourself (Echo)
  private echoRecording = false;
  private echoRecordStartMs = 0;
  private echoActive = false;
  private echoTargetAgeSec = 5.0;
  private echoSlowMoUntilMs = 0;
  private echoSlowMoFrozenAge = 5.0;
  private echoImpact = 0;
  private echoImpactAge = 0;
  private echoImpactUV = new THREE.Vector2(0.5, 0.5);
  private echoCooldownUntilMs = 0;
  private echoHighFiveReady = false;
  private didHighFiveOnce = false;
  private echoOffsetX = 0.0;
  private echoMirror = true;

  // Interaction D — Gravity Collapse
  private gravityCenter = new THREE.Vector2(0.5, 0.5);
  private gravityCharge = 0;
  private gravityCollapse = 0;
  private gravityCollapsed = false;
  private didCollapseAndReconstruct = false;

  // Interaction F — Freeze Reality
  private freezeActive = false;
  private freezeDim = 0;

  // Performance metrics
  private fpsSamples = 0;
  private fpsWindowStart = 0;
  private currentFps = 60;
  private lastFrameTimeMs = 16.6;
  private activeTimeOffsetSec = 0;
  private showTimeOffset = false;
  private cameraError: string | null = null;
  private shaderCompileOk = true;

  // Pre-allocated uniform arrays to avoid GC churn
  private readonly tipPositions: THREE.Vector2[];
  private readonly tipVelocities: number[];
  private readonly tearUniformPoints: THREE.Vector2[];

  private boundResize: () => void;
  private boundPointerMove: (e: PointerEvent) => void;
  private boundPointerDown: (e: PointerEvent) => void;
  private boundPointerUp: () => void;
  private boundWheel: (e: WheelEvent) => void;
  private boundVisibility: () => void;

  constructor(container: HTMLElement, onSnapshot: (snap: EngineSnapshot) => void) {
    this.container = container;
    this.onSnapshot = onSnapshot;
    this.qualityTier = detectQualityTier();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    const pr = Math.min(this.qualityTier === 'high' ? 2 : 1.5, window.devicePixelRatio || 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true, // needed for crisp still snapshots & canvas capture
      alpha: false,
    });
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height, false);
    this.renderer.setClearColor('#050505', 1);
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'experience-canvas';
    this.container.appendChild(this.canvas);

    // Pre-allocate uniform arrays
    this.tipPositions = Array.from({ length: 10 }, () => new THREE.Vector2(-10, -10));
    this.tipVelocities = new Array(10).fill(0);
    this.tearUniformPoints = Array.from({ length: MAX_TEAR_POINTS }, () => new THREE.Vector2(0.5, 0.5));

    // Adaptive history configuration (~38 MiB high/med, ~17 MiB low)
    const histW = this.qualityTier === 'low' ? 256 : 384;
    const histH = this.qualityTier === 'low' ? 144 : 216;
    const maskW = this.qualityTier === 'low' ? 128 : 192;
    const maskH = this.qualityTier === 'low' ? 72 : 108;
    const particleBudget = this.qualityTier === 'high' ? 26000 : this.qualityTier === 'medium' ? 16000 : 10000;

    this.cameraMgr = new CameraManager();
    this.history = new HistoryBuffer({
      width: histW,
      height: histH,
      capacity: 120,
      sampleFps: 15,
      maskWidth: maskW,
      maskHeight: maskH,
    });
    this.vision = new VisionEngine();
    this.gestureRec = new GestureRecognizer();
    this.gsm = new GestureStateMachine();
    this.audio = new AudioEngine();
    this.recorder = new RecordingEngine();
    this.particles = new ParticleSystem(particleBudget, pr);
    this.particles.setAspect(width, height, pr);
    this.observer = new ObserverScene(this.history);
    this.observer.setAspect(width, height);

    // Sculpture velocity/time-slice offscreen texture
    this.sculpCanvas = document.createElement('canvas');
    this.sculpCanvas.width = 160;
    this.sculpCanvas.height = 90;
    const sCtx = this.sculpCanvas.getContext('2d', { alpha: false });
    if (!sCtx) throw new Error('Could not create sculpture field canvas.');
    this.sculpCtx = sCtx;
    this.sculpCtx.fillStyle = '#000000';
    this.sculpCtx.fillRect(0, 0, this.sculpCanvas.width, this.sculpCanvas.height);
    this.sculpTex = new THREE.CanvasTexture(this.sculpCanvas);
    this.sculpTex.minFilter = THREE.LinearFilter;
    this.sculpTex.magFilter = THREE.LinearFilter;

    // Shared fullscreen quad
    this.quadGeo = new THREE.PlaneGeometry(2, 2);
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    // Opening procedural obsidian field
    this.openingScene = new THREE.Scene();
    this.openingMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: OPENING_FIELD_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(width * pr, height * pr) },
        uPointer: { value: new THREE.Vector2(0.5, 0.5) },
        uPointerEnergy: { value: 0 },
        uReveal: { value: 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.openingScene.add(new THREE.Mesh(this.quadGeo, this.openingMat));

    // Main temporal mirror scene
    this.mainScene = new THREE.Scene();
    const dummyTex = new THREE.DataTexture(new Uint8Array([5, 5, 5, 255]), 1, 1);
    dummyTex.needsUpdate = true;

    this.mainMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: TEMPORAL_MIRROR_FRAG,
      uniforms: {
        uLiveTex: { value: dummyTex },
        uHistoryTex: { value: this.history.texture },
        uSegHistoryTex: { value: this.history.maskTexture },
        uSculptureTex: { value: this.sculpTex },
        uResolution: { value: new THREE.Vector2(width * pr, height * pr) },
        uSourceResolution: { value: new THREE.Vector2(1280, 720) },
        uTime: { value: 0 },
        uLiveFlipY: { value: 1 },
        uMirrorLive: { value: 1 },
        uHistoryFilled: { value: 0 },
        uHistoryCapacity: { value: this.history.capacity },
        uHistoryNewestSlot: { value: 0 },
        uHistoryMaxAgeSec: { value: 0 },
        uEntryMix: { value: 0 },
        uMode: { value: 0 },
        uTearCount: { value: 0 },
        uTearPoints: { value: this.tearUniformPoints },
        uTearStrength: { value: 0 },
        uTearWidth: { value: 0.085 },
        uTearLayerA: { value: 0 },
        uTearLayerB: { value: 0 },
        uTearFrac: { value: 0 },
        uStretchStrength: { value: 0 },
        uStretchCenter: { value: this.stretchCenter },
        uStretchHalfSize: { value: this.stretchHalfSize },
        uStretchLayerA: { value: 0 },
        uStretchLayerB: { value: 0 },
        uStretchFrac: { value: 0 },
        uEchoActive: { value: 0 },
        uEchoLayerA: { value: 0 },
        uEchoLayerB: { value: 0 },
        uEchoFrac: { value: 0 },
        uEchoTrailLayerA: { value: 0 },
        uEchoTrailLayerB: { value: 0 },
        uEchoTrailFrac: { value: 0 },
        uEchoOffsetX: { value: 0 },
        uEchoMirror: { value: 1 },
        uEchoPalmUV: { value: new THREE.Vector2(0.5, 0.5) },
        uLivePalmUV: { value: new THREE.Vector2(0.5, 0.5) },
        uEchoHasPalm: { value: 0 },
        uEchoHighFiveReady: { value: 0 },
        uEchoImpact: { value: 0 },
        uEchoImpactUV: { value: this.echoImpactUV },
        uEchoImpactAge: { value: 0 },
        uGravityCenter: { value: this.gravityCenter },
        uGravityCharge: { value: 0 },
        uGravityCollapse: { value: 0 },
        uFreezeDim: { value: 0 },
        uTipCount: { value: 0 },
        uTips: { value: this.tipPositions },
        uTipVelocity: { value: this.tipVelocities },
        uPointerUV: { value: new THREE.Vector2(0.5, 0.5) },
        uPointerVel: { value: new THREE.Vector2(0, 0) },
        uGrainAmount: { value: 0.036 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.mainScene.add(new THREE.Mesh(this.quadGeo, this.mainMat));

    // Pre-initialize WebGL2 3D texture array once
    this.history.initGPU(this.renderer);

    // Bind events
    this.boundResize = this.handleResize.bind(this);
    this.boundPointerMove = this.handlePointerMove.bind(this);
    this.boundPointerDown = this.handlePointerDown.bind(this);
    this.boundPointerUp = this.handlePointerUp.bind(this);
    this.boundWheel = this.handleWheel.bind(this);
    this.boundVisibility = this.handleVisibility.bind(this);

    window.addEventListener('resize', this.boundResize);
    window.addEventListener('pointermove', this.boundPointerMove, { passive: true });
    this.canvas.addEventListener('pointerdown', this.boundPointerDown);
    window.addEventListener('pointerup', this.boundPointerUp);
    window.addEventListener('pointercancel', this.boundPointerUp);
    this.canvas.addEventListener('wheel', this.boundWheel, { passive: false });
    document.addEventListener('visibilitychange', this.boundVisibility);

    // Expose read-only verification hook for automated testing (zero UX impact)
    (window as unknown as Record<string, unknown>).__AFTERIMAGE_VERIFY__ = {
      getState: () => ({
        phase: this.phase,
        mode: this.gsm.getMode(),
        sourceType: this.cameraMgr.getSourceType(),
        historyFilled: this.history.getFilledCount(),
        historyCapacity: this.history.capacity,
        historySeq: this.history.getSequenceCounter(),
        historyMaxAgeSec: this.history.getMaxAvailableAgeSec(performance.now()),
        memoryMiB: Number(this.history.getMemoryMiB().toFixed(2)),
        fps: this.currentFps,
        shaderCompileOk: this.shaderCompileOk,
        syntheticFrame: this.cameraMgr.getSyntheticFrameCount(),
        tearActive: this.tearStrength > 0.05,
        echoActive: this.echoActive,
      }),
      enterSyntheticDemo: () => this.enterMirror(true),
      setMode: (m: InteractionMode) => this.setMode(m),
      injectTearDemo: () => {
        this.setMode('tear');
        this.tearPoints = [
          new THREE.Vector2(0.32, 0.34),
          new THREE.Vector2(0.45, 0.44),
          new THREE.Vector2(0.56, 0.56),
          new THREE.Vector2(0.66, 0.65),
        ];
        this.tearPinned = true;
        this.tearStrength = 1.0;
      },
      triggerEchoNow: () => {
        this.setMode('echo');
        this.echoRecording = false;
        this.echoActive = true;
        this.echoTargetAgeSec = Math.min(5.0, Math.max(0.5, this.history.getMaxAvailableAgeSec(performance.now())));
      },
      triggerFreezeNow: () => {
        this.setMode('freeze');
        this.toggleFreeze();
      },
    };

    // Start render loop immediately for the living obsidian opening field
    this.lastFrameMs = performance.now();
    this.fpsWindowStart = this.lastFrameMs;
    this.emitSnapshot(this.lastFrameMs);
    this.loop(this.lastFrameMs);
  }

  public async enterMirror(useSynthetic = false): Promise<void> {
    if (this.phase === 'transitioning' || this.phase === 'active') return;
    this.audio.start();
    this.phase = 'transitioning';
    this.cameraError = null;
    this.particles.triggerIntroDissolve();
    this.revealProgress = 0;
    this.entryMix = 0;
    this.sessionStartMs = performance.now();
    this.history.clear();
    this.gestureRec.clear();

    this.emitSnapshot(performance.now());

    const result = useSynthetic
      ? this.cameraMgr.startSynthetic()
      : await this.cameraMgr.startWebcam();

    if (!result.ok) {
      this.phase = 'denied';
      this.cameraError = result.error;
      this.emitSnapshot(performance.now());
      return;
    }

    this.attachLiveTexture(result.sourceType, result.width, result.height);
    this.phase = 'active';

    // Load local MediaPipe models lazily only for live webcam mode
    if (result.sourceType === 'webcam') {
      void this.vision.init();
    }

    this.emitSnapshot(performance.now());
  }

  public async switchToSyntheticDemo(): Promise<void> {
    this.audio.start();
    this.cameraError = null;
    this.history.clear();
    const res = this.cameraMgr.startSynthetic();
    this.attachLiveTexture(res.sourceType, res.width, res.height);
    this.sessionStartMs = performance.now();
    this.phase = 'active';
    this.entryMix = 1;
    this.revealProgress = 1;
    this.emitSnapshot(performance.now());
  }

  public async retryWebcam(): Promise<void> {
    this.history.clear();
    const res = await this.cameraMgr.startWebcam();
    if (!res.ok) {
      this.cameraError = res.error;
      this.phase = 'denied';
      this.emitSnapshot(performance.now());
      return;
    }
    this.cameraError = null;
    this.attachLiveTexture(res.sourceType, res.width, res.height);
    this.sessionStartMs = performance.now();
    this.phase = 'active';
    this.entryMix = 1;
    this.revealProgress = 1;
    void this.vision.init();
    this.emitSnapshot(performance.now());
  }

  public stopCamera(): void {
    this.cameraMgr.stop();
    this.history.clear();
    this.gestureRec.clear();
    this.particles.clear();
    this.echoActive = false;
    this.echoRecording = false;
    this.freezeActive = false;
    this.gravityCollapsed = false;
    this.tearPoints = [];
    this.tearStrength = 0;
    this.phase = 'denied';
    this.cameraError = 'Camera stopped.';
    this.emitSnapshot(performance.now());
  }

  private attachLiveTexture(sourceType: 'webcam' | 'synthetic' | 'none', width: number, height: number): void {
    if (this.liveTexture) {
      this.liveTexture.dispose();
      this.liveTexture = null;
    }
    const drawable = this.cameraMgr.getDrawable();
    if (!drawable) return;

    if (sourceType === 'webcam' && drawable instanceof HTMLVideoElement) {
      const vt = new THREE.VideoTexture(drawable);
      vt.minFilter = THREE.LinearFilter;
      vt.magFilter = THREE.LinearFilter;
      vt.colorSpace = THREE.NoColorSpace;
      vt.flipY = false;
      this.liveTexture = vt;
      this.liveFlipY = 0;
      this.mirrorLive = 1;
    } else if (drawable instanceof HTMLCanvasElement) {
      const ct = new THREE.CanvasTexture(drawable);
      ct.minFilter = THREE.LinearFilter;
      ct.magFilter = THREE.LinearFilter;
      ct.colorSpace = THREE.NoColorSpace;
      ct.flipY = false;
      this.liveTexture = ct;
      this.liveFlipY = 0;
      this.mirrorLive = 0;
    }

    if (this.liveTexture) {
      this.mainMat.uniforms.uLiveTex.value = this.liveTexture;
      this.mainMat.uniforms.uLiveFlipY.value = this.liveFlipY;
      this.mainMat.uniforms.uMirrorLive.value = this.mirrorLive;
      this.mainMat.uniforms.uSourceResolution.value.set(width, height);
    }
  }

  public setMode(mode: InteractionMode): void {
    const now = performance.now();
    this.gsm.setMode(mode, now, true);
    this.tearPinned = false;
    if (mode !== 'freeze' && this.freezeActive) {
      this.freezeActive = false;
      this.particles.clear();
    }
    if (mode !== 'gravity' && this.gravityCollapsed) {
      this.gravityCollapsed = false;
      this.particles.releaseGravity();
    }
    if (mode === 'echo') {
      this.echoRecording = false;
      this.echoActive = false;
      this.echoHighFiveReady = false;
    }
    if (mode === 'sculpture') {
      this.sculpCtx.fillStyle = '#000000';
      this.sculpCtx.fillRect(0, 0, this.sculpCanvas.width, this.sculpCanvas.height);
    }
    this.emitSnapshot(now);
  }

  public toggleTearPin(): void {
    if (this.gsm.getMode() === 'tear' && this.tearPoints.length > 0) {
      this.tearPinned = !this.tearPinned;
      this.emitSnapshot(performance.now());
    }
  }

  public triggerEchoRecording(): void {
    const now = performance.now();
    this.gsm.setMode('echo', now, true);
    this.echoRecording = true;
    this.echoRecordStartMs = now;
    this.echoActive = false;
    this.echoHighFiveReady = false;
    this.emitSnapshot(now);
  }

  public toggleFreeze(): void {
    const now = performance.now();
    if (this.gsm.getMode() !== 'freeze') {
      this.gsm.setMode('freeze', now, true);
    }
    if (this.freezeActive) {
      this.freezeActive = false;
      this.particles.clear();
      this.audio.playReconstructionChime();
    } else {
      const frame = this.history.getLatestFullFrame();
      // Build downsampled 160x90 RGBA + mask array from HistoryBuffer CPU cache
      const { newestSlot } = this.history.getSlotCountAndNewest();
      const cpu = this.history.getCPUFrame(newestSlot);
      if (cpu.data.length > 0 && this.history.getFilledCount() > 0) {
        this.particles.freezeFrameToPointCloud(cpu.data, cpu.width, cpu.height);
        this.freezeActive = true;
        this.audio.playEchoReveal();
      } else if (frame.data.length > 0) {
        this.particles.freezeFrameToPointCloud(frame.data, frame.width, frame.height);
        this.freezeActive = true;
      }
    }
    this.emitSnapshot(now);
  }

  public startGuidedSequence(): void {
    this.audio.start();
    const startMode = this.gsm.startGuided();
    this.didTearOnce = false;
    this.didHighFiveOnce = false;
    this.didCollapseAndReconstruct = false;
    this.setMode(startMode);
  }

  public stopGuidedSequence(): void {
    this.gsm.stopGuided();
    this.emitSnapshot(performance.now());
  }

  public toggleMute(): void {
    this.audio.start();
    this.audio.setMuted(!this.audio.isMuted());
    this.emitSnapshot(performance.now());
  }

  public setVolume(vol: number): void {
    this.audio.start();
    this.audio.setVolume(vol);
    this.emitSnapshot(performance.now());
  }

  public captureStill(aspect: RecordingAspect) {
    return this.recorder.captureStill(this.canvas, aspect);
  }

  public startRecording(
    aspect: RecordingAspect,
    includeEndTitle: boolean,
    onComplete: (res: RecordingResult) => void,
  ): { ok: boolean; error?: string } {
    this.audio.start();
    return this.recorder.start(
      this.canvas,
      this.audio.getAudioStreamTrack(),
      aspect,
      includeEndTitle,
      (res) => {
        this.emitSnapshot(performance.now());
        onComplete(res);
      },
    );
  }

  public stopRecording(): void {
    this.recorder.stop();
    this.emitSnapshot(performance.now());
  }

  public toggleFullscreen(): void {
    if (!document.fullscreenElement) {
      void this.container.requestFullscreen?.();
    } else {
      void document.exitFullscreen?.();
    }
  }

  private handleResize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const pr = Math.min(this.qualityTier === 'high' ? 2 : 1.5, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.openingMat.uniforms.uResolution.value.set(w * pr, h * pr);
    this.mainMat.uniforms.uResolution.value.set(w * pr, h * pr);
    this.particles.setAspect(w, h, pr);
    this.observer.setAspect(w, h);
  }

  private handlePointerMove(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const now = performance.now();
    const dt = Math.max(0.008, (now - this.pointer.lastMoveMs) * 0.001);
    this.pointer.prevX = this.pointer.x;
    this.pointer.prevY = this.pointer.y;
    this.pointer.x = nx;
    this.pointer.y = ny;
    this.pointer.vx = (nx - this.pointer.prevX) / dt;
    this.pointer.vy = (ny - this.pointer.prevY) / dt;
    this.pointer.active = true;
    this.pointer.lastMoveMs = now;

    // Add tear ribbon point while dragging mouse in Tear mode
    if (this.phase === 'active' && this.gsm.getMode() === 'tear' && this.pointer.isDown) {
      this.appendTearPoint(nx, ny);
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    this.audio.start();
    this.pointer.isDown = true;
    this.pointer.button = e.button;
    this.pointerDownDuration = 0;
    const rect = this.canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    this.pointer.x = nx;
    this.pointer.y = ny;

    if (this.phase !== 'active') return;
    const mode = this.gsm.getMode();

    if (mode === 'tear') {
      if (!this.tearPinned) {
        this.tearPoints = [new THREE.Vector2(nx, ny)];
      } else {
        this.appendTearPoint(nx, ny);
      }
      this.didTearOnce = true;
    } else if (mode === 'echo') {
      if (!this.echoActive && !this.echoRecording) {
        this.triggerEchoRecording();
      } else if (this.echoActive) {
        // Clicking near echo silhouette/target palm performs mouse-assisted high-five
        this.triggerHighFive({ x: nx, y: ny }, performance.now());
      }
    } else if (mode === 'freeze') {
      this.toggleFreeze();
    } else if (mode === 'observer') {
      const picked = this.observer.pickAt(nx, ny);
      if (picked) {
        this.audio.playEchoReveal();
      }
      this.emitSnapshot(performance.now());
    }
  }

  private handlePointerUp(): void {
    this.pointer.isDown = false;
    this.pointerDownDuration = 0;
    if (this.gsm.getMode() === 'gravity' && this.gravityCollapsed) {
      this.gravityCollapsed = false;
      this.particles.releaseGravity();
      this.audio.playReconstructionChime();
      this.didCollapseAndReconstruct = true;
    }
  }

  private handleWheel(e: WheelEvent): void {
    if (this.gsm.getMode() === 'observer') {
      e.preventDefault();
      this.observer.addScroll(e.deltaY * 0.0045);
    } else if (this.gsm.getMode() === 'stretch') {
      e.preventDefault();
      this.stretchTargetAgeSec = Math.max(
        0.2,
        Math.min(8.0, this.stretchTargetAgeSec + e.deltaY * 0.004),
      );
    }
  }

  private handleVisibility(): void {
    if (!document.hidden) {
      this.lastFrameMs = performance.now();
    }
  }

  private appendTearPoint(x: number, y: number): void {
    const last = this.tearPoints[this.tearPoints.length - 1];
    if (!last || Math.hypot(x - last.x, y - last.y) > 0.025) {
      this.tearPoints.push(new THREE.Vector2(x, y));
      if (this.tearPoints.length > MAX_TEAR_POINTS) {
        this.tearPoints.shift();
      }
    }
  }

  private triggerHighFive(point: { x: number; y: number }, nowMs: number): void {
    if (nowMs < this.echoCooldownUntilMs) return;
    this.echoCooldownUntilMs = nowMs + 1400;
    this.echoImpact = 1.0;
    this.echoImpactAge = 0;
    this.echoImpactUV.set(point.x, point.y);
    this.echoSlowMoUntilMs = nowMs + 950;
    this.echoSlowMoFrozenAge = this.echoTargetAgeSec;
    this.didHighFiveOnce = true;
    this.audio.playHighFiveImpact();

    const { newestSlot } = this.history.getSlotCountAndNewest();
    const cpu = this.history.getCPUFrame(newestSlot);
    if (cpu.data.length > 0) {
      this.particles.triggerHighFiveBurst(point, cpu.data, cpu.width, cpu.height);
    }
    this.emitSnapshot(nowMs);
  }

  private paintSculptureField(hands: HandState[], dt: number): void {
    const ctx = this.sculpCtx;
    const w = this.sculpCanvas.width;
    const h = this.sculpCanvas.height;

    // Gentle decay back into present
    ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.18, dt * 1.15)})`;
    ctx.fillRect(0, 0, w, h);

    let maxEnergy = 0;
    const paintSweep = (xNorm: number, yNorm: number, speed: number) => {
      if (speed < 0.08) return;
      const strength = Math.min(1, speed * 0.42);
      maxEnergy = Math.max(maxEnergy, strength);
      const px = xNorm * w;
      const py = yNorm * h;
      const radiusX = 10 + strength * 22;
      const radiusY = h * 0.65;
      const rCol = Math.min(255, Math.round(strength * 245));
      const gCol = Math.min(255, Math.round(Math.min(1, speed * 0.5) * 255));
      const grad = ctx.createRadialGradient(px, py, 2, px, py, radiusX);
      grad.addColorStop(0, `rgb(${rCol}, ${gCol}, 0)`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(px - radiusX, py - radiusY * 0.5, radiusX * 2, radiusY);
    };

    for (const hand of hands) {
      paintSweep(hand.palmCenter.x, hand.palmCenter.y, hand.speed);
    }
    const ptrSpeed = Math.hypot(this.pointer.vx, this.pointer.vy);
    if (this.pointer.active && ptrSpeed > 0.12) {
      paintSweep(this.pointer.x, this.pointer.y, ptrSpeed);
    }

    this.sculpEnergy = this.sculpEnergy * 0.9 + maxEnergy * 0.1;
    this.sculpTex.needsUpdate = true;
  }

  private loop = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    if (document.hidden) return;

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) * 0.001));
    this.lastFrameMs = nowMs;
    this.lastFrameTimeMs = dt * 1000;

    // Measure actual render FPS
    this.fpsSamples += 1;
    if (nowMs - this.fpsWindowStart >= 1000) {
      this.currentFps = Math.round((this.fpsSamples * 1000) / (nowMs - this.fpsWindowStart));
      this.fpsSamples = 0;
      this.fpsWindowStart = nowMs;
    }

    // Decay pointer velocity gently when idle
    this.pointer.vx *= 0.88;
    this.pointer.vy *= 0.88;
    if (this.pointer.isDown) {
      this.pointerDownDuration += dt;
    }

    // 1. Opening screen procedural field
    if (this.phase === 'opening' || this.phase === 'transitioning' || this.phase === 'denied') {
      const ptrEnergy = Math.min(1, Math.hypot(this.pointer.vx, this.pointer.vy) * 0.55);
      this.openingMat.uniforms.uTime.value = nowMs * 0.001;
      this.openingMat.uniforms.uPointer.value.set(this.pointer.x, 1.0 - this.pointer.y);
      this.openingMat.uniforms.uPointerEnergy.value =
        this.openingMat.uniforms.uPointerEnergy.value * 0.9 + ptrEnergy * 0.1;

      if (this.phase === 'transitioning') {
        this.revealProgress = Math.min(1, this.revealProgress + dt * 0.95);
      }
      this.openingMat.uniforms.uReveal.value = this.revealProgress;

      this.renderer.autoClear = true;
      this.renderer.render(this.openingScene, this.orthoCam);

      if (this.particles.update(dt, this.gravityCenter)) {
        this.renderer.autoClear = false;
        this.renderer.render(this.particles.scene, this.particles.camera);
        this.renderer.autoClear = true;
      }

      if (nowMs - this.lastSnapshotMs > 200) {
        this.emitSnapshot(nowMs);
      }
      return;
    }

    // 2. Active experience — advance camera & vision independently
    this.entryMix = Math.min(1, this.entryMix + dt * 1.15);
    this.revealProgress = Math.min(1, this.revealProgress + dt * 1.2);

    const frameReady = this.cameraMgr.consumeFrameReady(nowMs);
    if (frameReady && this.liveTexture instanceof THREE.CanvasTexture) {
      this.liveTexture.needsUpdate = true;
    }

    const mode = this.gsm.getMode();
    const runSeg = mode === 'echo' || mode === 'freeze';
    let hands = this.gestureRec.getHands();
    let segMask: Uint8Array | null = null;
    let segW = 0;
    let segH = 0;

    if (this.cameraMgr.getSourceType() === 'webcam') {
      const visionOut = this.vision.detect(this.cameraMgr.getVideoElement(), nowMs, runSeg);
      if (visionOut) {
        hands = this.gestureRec.process(visionOut.handResult, nowMs);
        segMask = visionOut.segmentationMask;
        segW = visionOut.maskWidth;
        segH = visionOut.maskHeight;
      }
    } else {
      hands = [];
    }

    // Sample genuine historical frame into circular DataArrayTexture at 15 Hz
    const drawable = this.cameraMgr.getDrawable();
    if (drawable) {
      this.history.maybeCapture(
        this.renderer,
        drawable,
        this.mirrorLive === 1,
        nowMs,
        hands.map((h) => ({
          palmCenter: h.palmCenter,
          isOpenPalm: h.isOpenPalm,
          palmScale: h.palmScale,
          landmarks: h.landmarks.map((l) => ({ x: l.x, y: l.y })),
        })),
        segMask,
        segW,
        segH,
      );
    }

    const maxAvailableAge = this.history.getMaxAvailableAgeSec(nowMs);

    // 3. Update active interaction state
    this.activeTimeOffsetSec = 0;
    this.showTimeOffset = false;

    // --- TEAR TIME ---
    this.tearActiveNow = false;
    if (mode === 'tear') {
      const pinchHand = hands.find((h) => h.isPinching);
      if (pinchHand) {
        this.tearActiveNow = true;
        this.didTearOnce = true;
        this.appendTearPoint(pinchHand.pinchPoint.x, pinchHand.pinchPoint.y);
      } else if (this.pointer.isDown) {
        this.tearActiveNow = true;
      }

      if (this.tearActiveNow || this.tearPinned) {
        this.tearStrength = Math.min(1, this.tearStrength + dt * 4.8);
      } else {
        this.tearStrength = Math.max(0, this.tearStrength - dt * 1.45);
        if (this.tearStrength < 0.01 && !this.tearPinned) {
          this.tearPoints = [];
        }
      }
    } else {
      this.tearStrength = Math.max(0, this.tearStrength - dt * 3.0);
    }

    const tearSample = this.history.getSampleForAge(Math.min(5.0, maxAvailableAge), nowMs);
    if (this.tearStrength > 0.05 && mode === 'tear') {
      this.activeTimeOffsetSec = tearSample.actualAgeSec;
      this.showTimeOffset = true;
    }

    // --- STRETCH THE PAST ---
    this.stretchActiveNow = false;
    if (mode === 'stretch') {
      if (hands.length >= 2 && hands[0].isPinching && hands[1].isPinching) {
        this.stretchActiveNow = true;
        const a = hands[0].pinchPoint;
        const b = hands[1].pinchPoint;
        this.stretchCenter.set((a.x + b.x) * 0.5, (a.y + b.y) * 0.5);
        const spanX = Math.max(0.12, Math.abs(a.x - b.x) * 0.56);
        const spanY = Math.max(0.12, Math.abs(a.y - b.y) * 0.55 + spanX * 0.55);
        // Dramatic expansion into full screen when hands separate wide
        const expand = spanX > 0.34 ? 1.0 : spanX;
        this.stretchHalfSize.set(expand, spanX > 0.34 ? 1.0 : spanY);
        const avgY = (a.y + b.y) * 0.5;
        // Moving upwards travels further into the past
        this.stretchTargetAgeSec = (1.0 - Math.max(0, Math.min(1, avgY))) * Math.max(0.2, maxAvailableAge);
      } else if (this.pointer.isDown) {
        this.stretchActiveNow = true;
        this.stretchCenter.set(0.5, 0.5);
        const distX = Math.abs(this.pointer.x - 0.5);
        const halfW = distX > 0.36 ? 0.6 : Math.max(0.16, distX + 0.14);
        this.stretchHalfSize.set(halfW, distX > 0.36 ? 0.6 : Math.max(0.16, halfW * 0.72));
        this.stretchTargetAgeSec = (1.0 - this.pointer.y) * Math.max(0.2, maxAvailableAge);
      }

      if (this.stretchActiveNow) {
        this.stretchStrength = Math.min(1, this.stretchStrength + dt * 4.5);
      } else {
        this.stretchStrength = Math.max(0, this.stretchStrength - dt * 1.8);
      }
    } else {
      this.stretchStrength = Math.max(0, this.stretchStrength - dt * 3.0);
    }

    const stretchSample = this.history.getSampleForAge(this.stretchTargetAgeSec, nowMs);
    if (this.stretchStrength > 0.08 && mode === 'stretch') {
      this.activeTimeOffsetSec = stretchSample.actualAgeSec;
      this.showTimeOffset = true;
    }

    // --- MEET YOURSELF (ECHO) ---
    let echoPalmX = 0.5;
    let echoPalmY = 0.5;
    let echoHasPalm = 0;
    this.echoHighFiveReady = false;

    if (mode === 'echo') {
      const openHand = hands.find((h) => h.isOpenPalm);
      if (!this.echoRecording && !this.echoActive && openHand) {
        this.echoRecording = true;
        this.echoRecordStartMs = nowMs;
        this.audio.playEchoReveal();
      }
      if (this.echoRecording) {
        const waited = (nowMs - this.echoRecordStartMs) * 0.001;
        if (waited >= 5.0 || (this.cameraMgr.getSourceType() === 'synthetic' && waited >= 2.5)) {
          this.echoRecording = false;
          this.echoActive = true;
          this.echoTargetAgeSec = Math.min(5.0, Math.max(0.5, maxAvailableAge));
          this.audio.playEchoReveal();
        }
      }
    }

    const effectiveEchoAge =
      nowMs < this.echoSlowMoUntilMs ? this.echoSlowMoFrozenAge : Math.min(this.echoTargetAgeSec, maxAvailableAge);
    const echoSample = this.history.getSampleForAge(effectiveEchoAge, nowMs);
    const echoTrailSample = this.history.getSampleForAge(Math.min(effectiveEchoAge + 0.35, maxAvailableAge), nowMs);

    if (this.echoActive && mode === 'echo') {
      this.activeTimeOffsetSec = echoSample.actualAgeSec;
      this.showTimeOffset = true;

      const histMeta = this.history.getSlotMetadata(echoSample.layerA);
      const histHand = histMeta?.hands.find((h) => h.isOpenPalm) ?? histMeta?.hands[0];
      if (histHand) {
        echoHasPalm = 1;
        let hx = histHand.palmCenter.x + this.echoOffsetX;
        if (this.echoMirror) hx = 1.0 - hx;
        echoPalmX = hx;
        echoPalmY = histHand.palmCenter.y;
      } else if (this.cameraMgr.getSourceType() === 'synthetic') {
        // Synthetic demo shows clear pulsing palm alignment target
        echoHasPalm = 1;
        echoPalmX = 0.38;
        echoPalmY = 0.44;
      }

      // Check real tracked palm-to-palm proximity for temporal high-five
      const livePalm = hands.find((h) => h.isOpenPalm);
      if (livePalm && echoHasPalm > 0.5) {
        const dist = Math.hypot(livePalm.palmCenter.x - echoPalmX, livePalm.palmCenter.y - echoPalmY);
        this.echoHighFiveReady = dist < 0.14;
        if (dist < 0.085 && (livePalm.speed > 0.12 || dist < 0.055)) {
          this.triggerHighFive(
            {
              x: (livePalm.palmCenter.x + echoPalmX) * 0.5,
              y: (livePalm.palmCenter.y + echoPalmY) * 0.5,
            },
            nowMs,
          );
        }
      }
    }

    if (this.echoImpact > 0) {
      this.echoImpactAge += dt;
      this.echoImpact = Math.max(0, 1.0 - this.echoImpactAge / 0.42);
    }

    // --- GRAVITY COLLAPSE ---
    if (mode === 'gravity') {
      const fistHand = hands.find((h) => h.isClosedFist);
      const openHand = hands.find((h) => h.isOpenPalm);
      if (fistHand) {
        this.gravityCenter.set(fistHand.palmCenter.x, fistHand.palmCenter.y);
        this.gravityCharge = Math.min(1, fistHand.fistHoldDuration / 0.7);
        if (this.gravityCharge >= 1.0 && !this.gravityCollapsed) {
          this.triggerGravityCollapse();
        }
      } else if (this.pointer.isDown) {
        this.gravityCenter.set(this.pointer.x, this.pointer.y);
        this.gravityCharge = Math.min(1, this.pointerDownDuration / 0.7);
        if (this.gravityCharge >= 1.0 && !this.gravityCollapsed) {
          this.triggerGravityCollapse();
        }
      } else {
        this.gravityCharge = Math.max(0, this.gravityCharge - dt * 2.5);
        if (this.gravityCollapsed && openHand) {
          this.gravityCollapsed = false;
          this.particles.releaseGravity();
          this.audio.playReconstructionChime();
          this.didCollapseAndReconstruct = true;
        }
      }
      this.gravityCollapse = this.gravityCollapsed
        ? Math.min(1, this.gravityCollapse + dt * 2.8)
        : Math.max(0, this.gravityCollapse - dt * 2.2);
    } else {
      this.gravityCharge = Math.max(0, this.gravityCharge - dt * 3.0);
      this.gravityCollapse = Math.max(0, this.gravityCollapse - dt * 3.0);
    }

    // --- TEMPORAL SCULPTURE ---
    if (mode === 'sculpture') {
      this.paintSculptureField(hands, dt);
    }

    // --- FREEZE REALITY ---
    if (mode === 'freeze' && this.freezeActive) {
      this.freezeDim = Math.min(1, this.freezeDim + dt * 3.2);
      const hand = hands[0];
      const rx = hand ? (hand.palmCenter.y - 0.5) * 0.9 : (this.pointer.y - 0.5) * 0.8;
      const ry = hand ? (hand.palmCenter.x - 0.5) * 1.15 : (this.pointer.x - 0.5) * 1.1;
      const pinch = hand ? hand.isPinching : false;
      const px = hand ? hand.pinchPoint.x : this.pointer.x;
      const py = hand ? hand.pinchPoint.y : this.pointer.y;
      this.particles.setFreezeControl(rx, ry, px, py, pinch);
    } else {
      this.freezeDim = Math.max(0, this.freezeDim - dt * 3.2);
    }

    // --- GUIDED 20-SECOND SEQUENCE ---
    const guidedUpdate = this.gsm.updateGuided(
      dt,
      maxAvailableAge,
      this.didTearOnce,
      this.echoActive,
      this.didHighFiveOnce,
      this.didCollapseAndReconstruct,
    );
    if (guidedUpdate.switchedMode) {
      this.setMode(guidedUpdate.switchedMode);
    }

    // 4. Update fingertip subtle reality disturbances (no skeletons!)
    let tipIdx = 0;
    for (const h of hands) {
      const tips = [h.thumbTip, h.indexTip, h.middleTip, h.ringTip, h.pinkyTip];
      for (const tip of tips) {
        if (tipIdx >= 10) break;
        this.tipPositions[tipIdx].set(tip.x, tip.y);
        this.tipVelocities[tipIdx] = h.speed;
        tipIdx++;
      }
    }

    // 5. Continuous procedural audio modulation
    this.audio.updateContinuous({
      tearStrength: this.tearStrength,
      timeOffsetSec: this.activeTimeOffsetSec,
      pointerX: hands[0]?.palmCenter.x ?? this.pointer.x,
      pointerSpeed: hands[0]?.speed ?? Math.hypot(this.pointer.vx, this.pointer.vy),
      gravityLevel: Math.max(this.gravityCharge * 0.5, this.gravityCollapse),
      sculptureEnergy: mode === 'sculpture' ? this.sculpEnergy : 0,
    });

    // 6. Render either Secret Mode THE OBSERVER (3D corridor) or Main Temporal Mirror
    if (mode === 'observer') {
      this.observer.setParallax(hands[0]?.palmCenter.x ?? this.pointer.x, hands[0]?.palmCenter.y ?? this.pointer.y);
      this.observer.update(this.history, nowMs, dt);
      this.renderer.autoClear = true;
      this.renderer.render(this.observer.scene, this.observer.camera);
    } else {
      const { newestSlot } = this.history.getSlotCountAndNewest();
      const modeInt =
        mode === 'tear'
          ? 0
          : mode === 'stretch'
            ? 1
            : mode === 'echo'
              ? 2
              : mode === 'gravity'
                ? 3
                : mode === 'sculpture'
                  ? 4
                  : mode === 'freeze'
                    ? 5
                    : 7;

      // Sync tear spline uniform array
      const tCount = Math.min(MAX_TEAR_POINTS, this.tearPoints.length);
      for (let i = 0; i < tCount; i++) {
        this.tearUniformPoints[i].copy(this.tearPoints[i]);
      }

      const u = this.mainMat.uniforms;
      u.uTime.value = nowMs * 0.001;
      u.uHistoryFilled.value = this.history.getFilledCount();
      u.uHistoryNewestSlot.value = newestSlot;
      u.uHistoryMaxAgeSec.value = maxAvailableAge;
      u.uEntryMix.value = this.entryMix;
      u.uMode.value = modeInt;

      u.uTearCount.value = tCount;
      u.uTearStrength.value = this.tearStrength;
      u.uTearLayerA.value = tearSample.layerA;
      u.uTearLayerB.value = tearSample.layerB;
      u.uTearFrac.value = tearSample.frac;

      u.uStretchStrength.value = this.stretchStrength;
      u.uStretchLayerA.value = stretchSample.layerA;
      u.uStretchLayerB.value = stretchSample.layerB;
      u.uStretchFrac.value = stretchSample.frac;

      u.uEchoActive.value = this.echoActive && mode === 'echo' ? 1.0 : 0.0;
      u.uEchoLayerA.value = echoSample.layerA;
      u.uEchoLayerB.value = echoSample.layerB;
      u.uEchoFrac.value = echoSample.frac;
      u.uEchoTrailLayerA.value = echoTrailSample.layerA;
      u.uEchoTrailLayerB.value = echoTrailSample.layerB;
      u.uEchoTrailFrac.value = echoTrailSample.frac;
      u.uEchoOffsetX.value = this.echoOffsetX;
      u.uEchoMirror.value = this.echoMirror ? 1.0 : 0.0;
      u.uEchoPalmUV.value.set(echoPalmX, echoPalmY);
      u.uEchoHasPalm.value = echoHasPalm;
      u.uEchoHighFiveReady.value = this.echoHighFiveReady ? 1.0 : 0.0;
      u.uEchoImpact.value = this.echoImpact;
      u.uEchoImpactAge.value = this.echoImpactAge;

      u.uGravityCharge.value = this.gravityCharge;
      u.uGravityCollapse.value = this.gravityCollapse;
      u.uFreezeDim.value = this.freezeDim;
      u.uTipCount.value = tipIdx;
      u.uPointerUV.value.set(this.pointer.x, this.pointer.y);
      u.uPointerVel.value.set(this.pointer.vx, this.pointer.vy);

      this.renderer.autoClear = true;
      this.renderer.render(this.mainScene, this.orthoCam);

      // Particle overlay (entry dissolve, gravity collapse, high-five burst, freeze point cloud)
      if (this.particles.update(dt, this.gravityCenter)) {
        this.renderer.autoClear = false;
        this.renderer.render(this.particles.scene, this.particles.camera);
        this.renderer.autoClear = true;
      }
    }

    // Throttled UI state snapshot (~8 Hz, never every frame)
    if (nowMs - this.lastSnapshotMs > 125) {
      this.emitSnapshot(nowMs);
    }
  };

  private triggerGravityCollapse(): void {
    const { newestSlot } = this.history.getSlotCountAndNewest();
    const cpu = this.history.getCPUFrame(newestSlot);
    if (cpu.data.length > 0 && this.history.getFilledCount() > 0) {
      this.particles.startGravityCollapse(cpu.data, cpu.width, cpu.height);
      this.gravityCollapsed = true;
      this.audio.playEchoReveal();
    }
  }

  private emitSnapshot(nowMs: number): void {
    this.lastSnapshotMs = nowMs;
    const mode = this.gsm.getMode();
    const meta = MODE_META[mode];
    const echoCountdown = this.echoRecording
      ? Math.max(0, 5.0 - (nowMs - this.echoRecordStartMs) * 0.001)
      : 0;
    const selectedObs = mode === 'observer' ? this.observer.getSelectedInfo() : null;
    const sourceType = this.cameraMgr.getSourceType();
    const hands = this.gestureRec.getHands();

    const instruction = this.gsm.resolveInstruction(hands, {
      tearActive: this.tearActiveNow,
      tearPinned: this.tearPinned,
      stretchActive: this.stretchActiveNow,
      echoRecording: this.echoRecording,
      echoCountdown,
      echoActive: this.echoActive,
      echoHighFiveReady: this.echoHighFiveReady,
      gravityCharge: this.gravityCharge,
      gravityCollapsed: this.gravityCollapsed,
      freezeActive: this.freezeActive,
      observerSelectedAge: selectedObs?.ageSec ?? null,
      sourceType,
    });

    this.onSnapshot({
      phase: this.phase,
      mode,
      modeLabel: meta.label,
      modeNumber: meta.number,
      instruction,
      sourceType,
      elapsedSec: this.sessionStartMs > 0 ? Math.max(0, (nowMs - this.sessionStartMs) * 0.001) : 0,
      activeTimeOffsetSec: this.activeTimeOffsetSec,
      showTimeOffset: this.showTimeOffset,
      echoRecording: this.echoRecording,
      echoCountdownSec: echoCountdown,
      echoActive: this.echoActive,
      echoHighFiveReady: this.echoHighFiveReady,
      echoImpactFlash: this.echoImpact > 0.2,
      gravityCharge: this.gravityCharge,
      gravityCollapsed: this.gravityCollapsed,
      tearPinned: this.tearPinned,
      freezeActive: this.freezeActive,
      observerSelectedAgeSec: selectedObs?.ageSec ?? null,
      observerSelectedFrame: selectedObs?.frame ?? null,
      isRecording: this.recorder.getIsRecording(),
      recordingElapsedSec: this.recorder.getElapsedSec(nowMs),
      isMuted: this.audio.isMuted(),
      volume: this.audio.getVolume(),
      visionStatus: this.vision.getStatus(),
      cameraError: this.cameraError,
      guided: { ...this.gsm.getGuidedState() },
      perf: {
        fps: this.currentFps,
        frameTimeMs: this.lastFrameTimeMs,
        visionFps: this.vision.getVisionFps(),
        historyFilledSlots: this.history.getFilledCount(),
        historyCapacity: this.history.capacity,
        historyMaxAgeSec: this.history.getMaxAvailableAgeSec(nowMs),
        historyResolution: `${this.history.width}×${this.history.height}`,
        historyMemoryMiB: Number(this.history.getMemoryMiB().toFixed(1)),
        particleCount: this.particles.getParticleCount(),
        qualityTier: this.qualityTier,
        handsDetected: hands.length,
        hasSegmentation: this.vision.hasSegmentation(),
      },
    });
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('resize', this.boundResize);
    window.removeEventListener('pointermove', this.boundPointerMove);
    this.canvas.removeEventListener('pointerdown', this.boundPointerDown);
    window.removeEventListener('pointerup', this.boundPointerUp);
    window.removeEventListener('pointercancel', this.boundPointerUp);
    this.canvas.removeEventListener('wheel', this.boundWheel);
    document.removeEventListener('visibilitychange', this.boundVisibility);

    this.recorder.dispose();
    this.audio.dispose();
    this.vision.dispose();
    this.cameraMgr.stop();
    this.history.dispose();
    this.particles.dispose();
    this.observer.dispose();
    this.liveTexture?.dispose();
    this.sculpTex.dispose();
    this.quadGeo.dispose();
    this.openingMat.dispose();
    this.mainMat.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
