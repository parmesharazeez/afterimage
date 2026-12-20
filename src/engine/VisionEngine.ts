import {
  FilesetResolver,
  HandLandmarker,
  ImageSegmenter,
  type HandLandmarkerResult,
} from '@mediapipe/tasks-vision';

export interface VisionOutput {
  handResult: HandLandmarkerResult | null;
  segmentationMask: Uint8Array | null;
  maskWidth: number;
  maskHeight: number;
  visionFps: number;
}

const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const SEG_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite';
const WASM_CDN_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';

/**
 * Local MediaPipe Tasks Vision runner.
 * Runs throttled independently of the 60fps WebGL loop so rendering never stalls.
 * No camera imagery ever leaves the device.
 */
export class VisionEngine {
  private handLandmarker: HandLandmarker | null = null;
  private segmenter: ImageSegmenter | null = null;
  private status: 'idle' | 'loading' | 'ready' | 'unavailable' = 'idle';
  private lastVideoTime = -1;
  private lastInferMs = 0;
  private targetIntervalMs = 38; // ~26 Hz adaptive
  private segIntervalCounter = 0;
  private maskBuffer: Uint8Array | null = null;
  private maskWidth = 0;
  private maskHeight = 0;
  private visionFps = 0;
  private fpsSamples = 0;
  private fpsWindowStart = 0;
  private disposed = false;

  public getStatus(): 'idle' | 'loading' | 'ready' | 'unavailable' {
    return this.status;
  }

  public hasSegmentation(): boolean {
    return this.segmenter !== null;
  }

  public getVisionFps(): number {
    return this.visionFps;
  }

  public setTargetFrequency(hz: number): void {
    this.targetIntervalMs = Math.max(25, 1000 / Math.max(5, hz));
  }

  public async init(): Promise<void> {
    if (this.status === 'loading' || this.status === 'ready') return;
    this.status = 'loading';

    try {
      let vision;
      try {
        vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      } catch {
        vision = await FilesetResolver.forVisionTasks(WASM_CDN_URL);
      }
      if (this.disposed) return;

      // Try GPU delegate first, gracefully fall back to CPU
      try {
        this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.5,
        });
      } catch {
        this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.5,
        });
      }

      if (this.disposed) {
        this.dispose();
        return;
      }

      this.status = 'ready';

      // Load person segmentation lazily so hand tracking starts immediately
      void this.initSegmenter(vision);
    } catch {
      this.status = 'unavailable';
    }
  }

  private async initSegmenter(vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>): Promise<void> {
    try {
      const seg = await ImageSegmenter.createFromOptions(vision, {
        baseOptions: { modelAssetPath: SEG_MODEL_URL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      });
      if (this.disposed) {
        seg.close();
        return;
      }
      this.segmenter = seg;
    } catch {
      // Non-fatal: HistoryBuffer includes a genuine luminance/motion silhouette fallback
      this.segmenter = null;
    }
  }

  public detect(
    video: HTMLVideoElement | null,
    nowMs: number,
    runSegmentation: boolean,
  ): VisionOutput | null {
    if (!video || this.status !== 'ready' || !this.handLandmarker) return null;
    if (video.readyState < 2 || video.videoWidth === 0) return null;
    if (nowMs - this.lastInferMs < this.targetIntervalMs) return null;
    if (video.currentTime === this.lastVideoTime) return null;

    this.lastVideoTime = video.currentTime;
    this.lastInferMs = nowMs;

    let handResult: HandLandmarkerResult | null = null;
    try {
      handResult = this.handLandmarker.detectForVideo(video, nowMs);
    } catch {
      return null;
    }

    // Run segmentation every 2nd inference step when needed to preserve 60fps rendering
    if (runSegmentation && this.segmenter && ++this.segIntervalCounter % 2 === 0) {
      try {
        this.segmenter.segmentForVideo(video, nowMs, (result) => {
          const conf = result.confidenceMasks?.[0];
          if (conf) {
            const w = conf.width;
            const h = conf.height;
            const floats = conf.getAsFloat32Array();
            if (!this.maskBuffer || this.maskBuffer.length !== w * h) {
              this.maskBuffer = new Uint8Array(w * h);
            }
            this.maskWidth = w;
            this.maskHeight = h;
            for (let i = 0; i < w * h; i++) {
              this.maskBuffer[i] = Math.min(255, Math.max(0, Math.round(floats[i] * 255)));
            }
          }
          result.close();
        });
      } catch {
        // ignore transient segmentation failures
      }
    }

    // Measure actual inference frequency
    if (this.fpsWindowStart === 0) this.fpsWindowStart = nowMs;
    this.fpsSamples += 1;
    const elapsed = nowMs - this.fpsWindowStart;
    if (elapsed >= 1000) {
      this.visionFps = Math.round((this.fpsSamples * 1000) / elapsed);
      this.fpsSamples = 0;
      this.fpsWindowStart = nowMs;
    }

    return {
      handResult,
      segmentationMask: this.maskBuffer,
      maskWidth: this.maskWidth,
      maskHeight: this.maskHeight,
      visionFps: this.visionFps,
    };
  }

  public dispose(): void {
    this.disposed = true;
    try {
      this.handLandmarker?.close();
    } catch {
      // ignore
    }
    try {
      this.segmenter?.close();
    } catch {
      // ignore
    }
    this.handLandmarker = null;
    this.segmenter = null;
    this.maskBuffer = null;
  }
}
