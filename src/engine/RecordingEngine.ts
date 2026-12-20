import type { RecordingAspect } from '../types';

export interface RecordingResult {
  blob: Blob;
  url: string;
  mimeType: string;
  extension: string;
  aspect: RecordingAspect;
  durationSec: number;
}

/**
 * Local-only recording & still-snapshot system.
 * Uses captureStream + MediaRecorder with MIME-type probing for Chrome & Safari.
 * Supports both Landscape and Vertical 9:16 (Instagram Reels) framing plus optional end title card.
 * Nothing is ever uploaded automatically.
 */
export class RecordingEngine {
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private compCanvas: HTMLCanvasElement;
  private compCtx: CanvasRenderingContext2D;
  private drawLoopId: number | null = null;
  private activeSource: HTMLCanvasElement | null = null;
  private startMs = 0;
  private aspect: RecordingAspect = 'landscape';
  private includeEndTitle = true;
  private mimeType = 'video/webm';
  private extension = 'webm';
  private isRecording = false;
  private endingCardActive = false;
  private endingCardStartMs = 0;
  private onComplete: ((res: RecordingResult) => void) | null = null;

  constructor() {
    this.compCanvas = document.createElement('canvas');
    this.compCanvas.width = 1280;
    this.compCanvas.height = 720;
    const ctx = this.compCanvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Could not initialize recording composition canvas.');
    }
    this.compCtx = ctx;
  }

  public static pickSupportedMimeType(): { mimeType: string; extension: string } | null {
    if (typeof MediaRecorder === 'undefined') return null;
    const candidates: Array<{ mimeType: string; extension: string }> = [
      { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
      { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
      { mimeType: 'video/webm', extension: 'webm' },
      { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
      { mimeType: 'video/mp4', extension: 'mp4' },
    ];
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.mimeType)) {
        return c;
      }
    }
    return { mimeType: '', extension: 'webm' };
  }

  public getIsRecording(): boolean {
    return this.isRecording;
  }

  public getElapsedSec(nowMs = performance.now()): number {
    if (!this.isRecording) return 0;
    return Math.max(0, (nowMs - this.startMs) * 0.001);
  }

  /** Instant local PNG still capture respecting requested aspect framing */
  public captureStill(
    sourceCanvas: HTMLCanvasElement,
    aspect: RecordingAspect,
  ): { url: string; blob: Promise<Blob | null>; filename: string } {
    const out = document.createElement('canvas');
    if (aspect === 'portrait') {
      out.width = 1080;
      out.height = 1920;
    } else {
      out.width = Math.max(1280, sourceCanvas.width);
      out.height = Math.max(720, sourceCanvas.height);
    }
    const ctx = out.getContext('2d');
    if (ctx) {
      this.drawCover(ctx, sourceCanvas, out.width, out.height);
      ctx.fillStyle = 'rgba(241, 239, 231, 0.72)';
      ctx.font = '300 22px "IBM Plex Mono", monospace';
      ctx.fillText('AFTERIMAGE.', 36, out.height - 38);
    }
    const url = out.toDataURL('image/png');
    const blob = new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return { url, blob, filename: `afterimage-${aspect}-${stamp}.png` };
  }

  public start(
    sourceCanvas: HTMLCanvasElement,
    audioTrack: MediaStreamTrack | null,
    aspect: RecordingAspect,
    includeEndTitle: boolean,
    onComplete: (res: RecordingResult) => void,
  ): { ok: boolean; error?: string } {
    if (this.isRecording) return { ok: false, error: 'Recording already active.' };
    const chosen = RecordingEngine.pickSupportedMimeType();
    if (!chosen) {
      return { ok: false, error: 'MediaRecorder is not supported in this browser.' };
    }

    this.aspect = aspect;
    this.includeEndTitle = includeEndTitle;
    this.activeSource = sourceCanvas;
    this.onComplete = onComplete;
    this.mimeType = chosen.mimeType;
    this.extension = chosen.extension;
    this.chunks = [];
    this.endingCardActive = false;

    if (aspect === 'portrait') {
      this.compCanvas.width = 720;
      this.compCanvas.height = 1280;
    } else {
      this.compCanvas.width = 1280;
      this.compCanvas.height = 720;
    }

    const drawFrame = () => {
      if (!this.isRecording && !this.endingCardActive) return;
      const ctx = this.compCtx;
      const w = this.compCanvas.width;
      const h = this.compCanvas.height;

      if (this.endingCardActive) {
        const elapsed = (performance.now() - this.endingCardStartMs) * 0.001;
        ctx.fillStyle = '#050505';
        ctx.fillRect(0, 0, w, h);
        const a = Math.min(1, elapsed / 0.45);
        ctx.fillStyle = `rgba(241, 239, 231, ${a})`;
        ctx.textAlign = 'center';
        ctx.font = '300 68px "Cormorant Garamond", Georgia, serif';
        ctx.fillText('AFTERIMAGE.', w / 2, h / 2 - 22);
        ctx.font = 'italic 300 26px "Cormorant Garamond", Georgia, serif';
        ctx.fillStyle = `rgba(241, 239, 231, ${a * 0.72})`;
        ctx.fillText('a mirror with a memory.', w / 2, h / 2 + 24);
        ctx.font = '300 16px "IBM Plex Mono", monospace';
        ctx.fillStyle = `rgba(152, 152, 152, ${a * 0.85})`;
        ctx.fillText('built by parmeshar.', w / 2, h / 2 + 78);
        ctx.textAlign = 'left';
      } else if (this.activeSource) {
        this.drawCover(ctx, this.activeSource, w, h);
      }

      this.drawLoopId = requestAnimationFrame(drawFrame);
    };

    try {
      const stream = this.compCanvas.captureStream(30);
      if (audioTrack && audioTrack.readyState === 'live') {
        stream.addTrack(audioTrack);
      }

      const options: MediaRecorderOptions = chosen.mimeType
        ? { mimeType: chosen.mimeType, videoBitsPerSecond: 4_500_000 }
        : { videoBitsPerSecond: 4_500_000 };
      const recorder = new MediaRecorder(stream, options);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.chunks.push(ev.data);
        }
      };

      recorder.onstop = () => {
        if (this.drawLoopId !== null) {
          cancelAnimationFrame(this.drawLoopId);
          this.drawLoopId = null;
        }
        const type = this.mimeType || 'video/webm';
        const blob = new Blob(this.chunks, { type });
        const url = URL.createObjectURL(blob);
        const durationSec = Math.max(0.2, (performance.now() - this.startMs) * 0.001);
        this.isRecording = false;
        this.endingCardActive = false;
        this.onComplete?.({
          blob,
          url,
          mimeType: type,
          extension: this.extension,
          aspect: this.aspect,
          durationSec,
        });
      };

      this.mediaRecorder = recorder;
      this.startMs = performance.now();
      this.isRecording = true;
      drawFrame();
      recorder.start(250);
      return { ok: true };
    } catch {
      this.isRecording = false;
      return { ok: false, error: 'Could not start recording on this device.' };
    }
  }

  public stop(): void {
    if (!this.isRecording || !this.mediaRecorder) return;
    if (this.includeEndTitle) {
      this.endingCardActive = true;
      this.endingCardStartMs = performance.now();
      window.setTimeout(() => {
        try {
          if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
            this.mediaRecorder.stop();
          }
        } catch {
          // ignore
        }
      }, 1550);
    } else {
      try {
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        }
      } catch {
        // ignore
      }
    }
  }

  private drawCover(
    ctx: CanvasRenderingContext2D,
    src: HTMLCanvasElement,
    dw: number,
    dh: number,
  ): void {
    const sw = src.width;
    const sh = src.height;
    if (sw === 0 || sh === 0) return;
    const srcRatio = sw / sh;
    const dstRatio = dw / dh;
    let sx = 0;
    let sy = 0;
    let cropW = sw;
    let cropH = sh;
    if (srcRatio > dstRatio) {
      cropW = sh * dstRatio;
      sx = (sw - cropW) * 0.5;
    } else {
      cropH = sw / dstRatio;
      sy = (sh - cropH) * 0.5;
    }
    ctx.drawImage(src, sx, sy, cropW, cropH, 0, 0, dw, dh);
  }

  public dispose(): void {
    if (this.drawLoopId !== null) {
      cancelAnimationFrame(this.drawLoopId);
      this.drawLoopId = null;
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        // ignore
      }
    }
    this.isRecording = false;
    this.endingCardActive = false;
  }
}
