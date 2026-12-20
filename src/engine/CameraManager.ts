import type { CameraSourceType } from '../types';

export interface CameraResult {
  ok: boolean;
  sourceType: CameraSourceType;
  width: number;
  height: number;
  error: string | null;
}

/**
 * Manages the user's front-facing camera (strictly local, mirrored in render pipeline)
 * plus a synthetic moving test pattern generator with embedded frame numbers for
 * environments without a webcam and for verifiable temporal sampling tests.
 */
export class CameraManager {
  private video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private sourceType: CameraSourceType = 'none';
  private width = 1280;
  private height = 720;

  // Synthetic camera state
  private synthCanvas: HTMLCanvasElement;
  private synthCtx: CanvasRenderingContext2D;
  private synthFrame = 0;
  private synthStartMs = 0;
  private hasVideoFrameCallback = false;
  private vfcHandle: number | null = null;
  private pendingNewFrame = false;

  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('webkit-playsinline', '');

    this.synthCanvas = document.createElement('canvas');
    this.synthCanvas.width = 640;
    this.synthCanvas.height = 360;
    const ctx = this.synthCanvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Could not initialize 2D context for synthetic test camera.');
    }
    this.synthCtx = ctx;
  }

  public getSourceType(): CameraSourceType {
    return this.sourceType;
  }

  public getDimensions(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  public getDrawable(): HTMLVideoElement | HTMLCanvasElement | null {
    if (this.sourceType === 'webcam' && this.video.readyState >= 2) {
      return this.video;
    }
    if (this.sourceType === 'synthetic') {
      return this.synthCanvas;
    }
    return null;
  }

  public getVideoElement(): HTMLVideoElement | null {
    return this.sourceType === 'webcam' ? this.video : null;
  }

  public getSyntheticFrameCount(): number {
    return this.synthFrame;
  }

  public async startWebcam(): Promise<CameraResult> {
    this.stop();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return {
        ok: false,
        sourceType: 'none',
        width: 0,
        height: 0,
        error: 'Camera access is not available in this browser.',
      };
    }

    try {
      const constraints: MediaStreamConstraints = {
        video: {
          facingMode: 'user',
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      };

      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
      this.video.srcObject = this.stream;
      await this.video.play();

      await new Promise<void>((resolve) => {
        if (this.video.readyState >= 2 && this.video.videoWidth > 0) {
          resolve();
          return;
        }
        const onLoaded = () => {
          this.video.removeEventListener('loadeddata', onLoaded);
          resolve();
        };
        this.video.addEventListener('loadeddata', onLoaded);
        window.setTimeout(resolve, 1500);
      });

      this.width = this.video.videoWidth || 1280;
      this.height = this.video.videoHeight || 720;
      this.sourceType = 'webcam';
      this.attachVideoFrameCallback();

      return {
        ok: true,
        sourceType: 'webcam',
        width: this.width,
        height: this.height,
        error: null,
      };
    } catch (err) {
      this.stop();
      const message =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Camera permission was declined.'
          : err instanceof DOMException && err.name === 'NotFoundError'
            ? 'No camera device was detected.'
            : 'Unable to open the camera on this device.';
      return {
        ok: false,
        sourceType: 'none',
        width: 0,
        height: 0,
        error: message,
      };
    }
  }

  public startSynthetic(): CameraResult {
    this.stop();
    this.width = this.synthCanvas.width;
    this.height = this.synthCanvas.height;
    this.sourceType = 'synthetic';
    this.synthFrame = 0;
    this.synthStartMs = performance.now();
    this.renderSyntheticFrame(this.synthStartMs);

    return {
      ok: true,
      sourceType: 'synthetic',
      width: this.width,
      height: this.height,
      error: null,
    };
  }

  private attachVideoFrameCallback(): void {
    const vid = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };
    if (typeof vid.requestVideoFrameCallback !== 'function') {
      this.hasVideoFrameCallback = false;
      return;
    }
    this.hasVideoFrameCallback = true;
    const onFrame = () => {
      if (this.sourceType !== 'webcam') return;
      this.pendingNewFrame = true;
      this.vfcHandle = vid.requestVideoFrameCallback!(onFrame);
    };
    this.vfcHandle = vid.requestVideoFrameCallback(onFrame);
  }

  /**
   * Advances synthetic frame if in demo mode and returns whether a new source frame is ready.
   */
  public consumeFrameReady(nowMs: number): boolean {
    if (this.sourceType === 'synthetic') {
      this.renderSyntheticFrame(nowMs);
      return true;
    }
    if (this.sourceType === 'webcam' && this.video.readyState >= 2) {
      if (this.hasVideoFrameCallback) {
        if (this.pendingNewFrame) {
          this.pendingNewFrame = false;
          return true;
        }
        return false;
      }
      return true;
    }
    return false;
  }

  /**
   * Draws a high-contrast monochrome editorial moving test scene with embedded
   * real frame numbers & timestamps so temporal displacement is unmistakably verifiable.
   */
  private renderSyntheticFrame(nowMs: number): void {
    const ctx = this.synthCtx;
    const w = this.synthCanvas.width;
    const h = this.synthCanvas.height;
    const t = (nowMs - this.synthStartMs) * 0.001;
    this.synthFrame += 1;

    // Deep obsidian studio gradient
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, 20, w * 0.5, h * 0.5, w * 0.65);
    bg.addColorStop(0, '#1e1e1c');
    bg.addColorStop(0.55, '#0d0d0c');
    bg.addColorStop(1, '#040404');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle drifting light bars (reveals temporal tears and slices clearly)
    ctx.save();
    ctx.strokeStyle = 'rgba(241, 239, 231, 0.08)';
    ctx.lineWidth = 1;
    const gridSpacing = 40;
    const drift = (t * 28) % gridSpacing;
    for (let x = -gridSpacing + drift; x < w + gridSpacing; x += gridSpacing) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += 60) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();

    // Sweeping orbital pendulum markers
    const cx = w * 0.5 + Math.sin(t * 0.72) * w * 0.16;
    const cy = h * 0.48 + Math.cos(t * 0.54) * h * 0.08;

    // Subtle portrait silhouette (human figure for Echo / Freeze / Gravity tests)
    ctx.save();
    ctx.translate(cx, cy);

    // Soft rim glow behind figure
    const rim = ctx.createRadialGradient(0, -18, 22, 0, 10, 145);
    rim.addColorStop(0, 'rgba(241, 239, 231, 0.24)');
    rim.addColorStop(0.6, 'rgba(241, 239, 231, 0.04)');
    rim.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(0, 0, 145, 0, Math.PI * 2);
    ctx.fill();

    // Shoulders / torso
    const torsoGrad = ctx.createLinearGradient(-72, 10, 72, 140);
    torsoGrad.addColorStop(0, '#c9c6bc');
    torsoGrad.addColorStop(0.45, '#595854');
    torsoGrad.addColorStop(1, '#141412');
    ctx.fillStyle = torsoGrad;
    ctx.beginPath();
    ctx.ellipse(0, 112, 74, 92, 0, Math.PI, 0, false);
    ctx.lineTo(84, h);
    ctx.lineTo(-84, h);
    ctx.closePath();
    ctx.fill();

    // Neck
    ctx.fillStyle = '#3b3a36';
    ctx.fillRect(-16, 12, 32, 32);

    // Head with directional lighting
    const headGrad = ctx.createRadialGradient(-16, -42, 6, 0, -28, 52);
    headGrad.addColorStop(0, '#f1efe7');
    headGrad.addColorStop(0.55, '#8f8d85');
    headGrad.addColorStop(1, '#1b1b19');
    ctx.fillStyle = headGrad;
    ctx.beginPath();
    ctx.ellipse(0, -28, 38, 48, 0, 0, Math.PI * 2);
    ctx.fill();

    // Minimalist moving raised hand arc (simulates waving / gesturing in front of mirror)
    const armPhase = Math.sin(t * 1.15);
    const handX = 95 + Math.cos(t * 1.4) * 32;
    const handY = -20 + armPhase * 56;
    ctx.strokeStyle = 'rgba(241, 239, 231, 0.72)';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(52, 56);
    ctx.quadraticCurveTo(88, 22, handX, handY);
    ctx.stroke();

    // Palm highlight
    ctx.fillStyle = '#f1efe7';
    ctx.beginPath();
    ctx.arc(handX, handY, 13, 0, Math.PI * 2);
    ctx.fill();

    // Left secondary hand wave
    const handLX = -98 + Math.sin(t * 0.95) * 24;
    const handLY = 10 - Math.cos(t * 1.1) * 44;
    ctx.strokeStyle = 'rgba(210, 206, 196, 0.52)';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(-54, 58);
    ctx.quadraticCurveTo(-84, 34, handLX, handLY);
    ctx.stroke();
    ctx.fillStyle = 'rgba(241, 239, 231, 0.8)';
    ctx.beginPath();
    ctx.arc(handLX, handLY, 10, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    // Clockwise sweeping horizon dial (makes time differences instantly readable)
    const dialAngle = t * 1.15;
    const rx = w * 0.5 + Math.cos(dialAngle) * (w * 0.37);
    const ry = h * 0.5 + Math.sin(dialAngle) * (h * 0.35);
    ctx.strokeStyle = 'rgba(241, 239, 231, 0.25)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.5, w * 0.37, h * 0.35, 0, dialAngle - 0.85, dialAngle);
    ctx.stroke();

    ctx.fillStyle = '#f1efe7';
    ctx.beginPath();
    ctx.arc(rx, ry, 5, 0, Math.PI * 2);
    ctx.fill();

    // Embedded frame number & real timestamp placed cleanly in mid-left safe band
    // so they never overlap corner HUD typography and stay clearly readable inside tears
    ctx.fillStyle = 'rgba(241, 239, 231, 0.56)';
    ctx.font = '400 13px "IBM Plex Mono", monospace';
    const seqStr = `F:${String(this.synthFrame).padStart(5, '0')}`;
    const timeStr = `T:${t.toFixed(2).padStart(6, '0')}s`;
    ctx.fillText(seqStr, 26, h * 0.48 - 10);
    ctx.fillText(timeStr, 26, h * 0.48 + 10);

    // Subtle top-center calibration mark (completely clear of all HUD corners)
    ctx.fillStyle = 'rgba(241, 239, 231, 0.28)';
    ctx.font = '300 9px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('SYNTHETIC TEST FEED', w * 0.5, 22);
    ctx.textAlign = 'left';
  }

  public stop(): void {
    if (this.vfcHandle !== null) {
      const vid = this.video as HTMLVideoElement & {
        cancelVideoFrameCallback?: (id: number) => void;
      };
      if (typeof vid.cancelVideoFrameCallback === 'function') {
        try {
          vid.cancelVideoFrameCallback(this.vfcHandle);
        } catch {
          // ignore
        }
      }
      this.vfcHandle = null;
    }
    this.pendingNewFrame = false;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
    this.sourceType = 'none';
  }
}
