import * as THREE from 'three';
import type { HistoricalFrameMeta, HistoricalHandSnapshot, TimeSampleInfo } from '../types';

export interface HistoryBufferConfig {
  width: number;
  height: number;
  capacity: number;
  sampleFps: number;
  maskWidth: number;
  maskHeight: number;
}

/**
 * Fixed-size circular buffer storing real historical camera frames on GPU using
 * WebGL2 DataArrayTexture with selective single-layer texSubImage3D updates.
 * Never re-uploads the full texture array on frame capture.
 */
export class HistoryBuffer {
  public readonly width: number;
  public readonly height: number;
  public readonly capacity: number;
  public readonly sampleIntervalMs: number;
  public readonly maskWidth: number;
  public readonly maskHeight: number;

  public readonly texture: THREE.DataArrayTexture;
  public readonly maskTexture: THREE.DataArrayTexture;

  private readonly metadata: (HistoricalFrameMeta | null)[];
  private writeSlot = 0;
  private filledCount = 0;
  private sequenceCounter = 0;
  private lastSampleMs = -Infinity;

  // CPU backing for particle sampling (only one ring-slot read needed on demand)
  private readonly captureCanvas: HTMLCanvasElement;
  private readonly captureCtx: CanvasRenderingContext2D;
  private readonly uploadScratch: Uint8Array;
  private readonly maskScratch: Uint8Array;
  private readonly prevGray: Uint8Array;
  private hasPrevGray = false;

  // Small CPU ring snapshot for instant particle color/depth extraction without GPU readPixels stalls
  private readonly cpuSnapshotStride = 1; // keep every frame at half-res? Let's keep latest full slot + downsampled cache
  private readonly latestFrameRGBA: Uint8Array;
  private readonly cacheWidth: number;
  private readonly cacheHeight: number;
  private readonly cpuColorCache: Uint8Array[];

  private initialized = false;
  private glTextureRef: WebGLTexture | null = null;
  private glMaskTextureRef: WebGLTexture | null = null;

  constructor(config: HistoryBufferConfig) {
    this.width = config.width;
    this.height = config.height;
    this.capacity = config.capacity;
    this.sampleIntervalMs = 1000 / config.sampleFps;
    this.maskWidth = config.maskWidth;
    this.maskHeight = config.maskHeight;

    // Allocate GPU DataArrayTexture backing once (RGBA8)
    const emptyRGBA = new Uint8Array(this.width * this.height * 4 * this.capacity);
    this.texture = new THREE.DataArrayTexture(emptyRGBA, this.width, this.height, this.capacity);
    this.texture.format = THREE.RGBAFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.flipY = false;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;

    // Matching single-channel R8 segmentation mask array texture
    const emptyMask = new Uint8Array(this.maskWidth * this.maskHeight * this.capacity);
    this.maskTexture = new THREE.DataArrayTexture(
      emptyMask,
      this.maskWidth,
      this.maskHeight,
      this.capacity,
    );
    this.maskTexture.format = THREE.RedFormat;
    this.maskTexture.internalFormat = 'R8';
    this.maskTexture.type = THREE.UnsignedByteType;
    this.maskTexture.minFilter = THREE.LinearFilter;
    this.maskTexture.magFilter = THREE.LinearFilter;
    this.maskTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.maskTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.maskTexture.flipY = false;
    this.maskTexture.generateMipmaps = false;
    this.maskTexture.needsUpdate = true;

    this.metadata = new Array(this.capacity).fill(null);

    this.captureCanvas = document.createElement('canvas');
    this.captureCanvas.width = this.width;
    this.captureCanvas.height = this.height;
    const ctx = this.captureCanvas.getContext('2d', { willReadFrequently: true, alpha: false });
    if (!ctx) {
      throw new Error('Could not initialize 2D capture context for HistoryBuffer.');
    }
    this.captureCtx = ctx;

    this.uploadScratch = new Uint8Array(this.width * this.height * 4);
    this.maskScratch = new Uint8Array(this.maskWidth * this.maskHeight);
    this.prevGray = new Uint8Array(this.maskWidth * this.maskHeight);
    this.latestFrameRGBA = new Uint8Array(this.width * this.height * 4);

    // Lightweight 160x90 CPU ring cache for instant particle bursts & Freeze Reality (~5 MiB total)
    this.cacheWidth = 160;
    this.cacheHeight = 90;
    this.cpuColorCache = [];
    for (let i = 0; i < this.capacity; i++) {
      this.cpuColorCache.push(new Uint8Array(this.cacheWidth * this.cacheHeight * 4));
    }
    void this.cpuSnapshotStride;
  }

  public initGPU(renderer: THREE.WebGLRenderer): void {
    if (this.initialized) return;
    renderer.initTexture(this.texture);
    renderer.initTexture(this.maskTexture);
    const texProps = renderer.properties.get(this.texture) as { __webglTexture?: WebGLTexture };
    const maskProps = renderer.properties.get(this.maskTexture) as { __webglTexture?: WebGLTexture };
    this.glTextureRef = texProps.__webglTexture ?? null;
    this.glMaskTextureRef = maskProps.__webglTexture ?? null;
    this.initialized = true;
  }

  public getMemoryMiB(): number {
    const colorBytes = this.width * this.height * 4 * this.capacity;
    const maskBytes = this.maskWidth * this.maskHeight * this.capacity;
    return (colorBytes + maskBytes) / (1024 * 1024);
  }

  public getFilledCount(): number {
    return this.filledCount;
  }

  public getSequenceCounter(): number {
    return this.sequenceCounter;
  }

  public getMaxAvailableAgeSec(nowMs: number): number {
    if (this.filledCount <= 1) return 0;
    const oldestSlot = this.filledCount < this.capacity ? 0 : this.writeSlot;
    const meta = this.metadata[oldestSlot];
    if (!meta) return 0;
    return Math.max(0, (nowMs - meta.timestampMs) * 0.001);
  }

  public getLatestMetadata(): HistoricalFrameMeta | null {
    if (this.filledCount === 0) return null;
    const lastSlot = (this.writeSlot - 1 + this.capacity) % this.capacity;
    return this.metadata[lastSlot];
  }

  public getSlotMetadata(slot: number): HistoricalFrameMeta | null {
    const wrapped = ((slot % this.capacity) + this.capacity) % this.capacity;
    return this.metadata[wrapped];
  }

  /**
   * Samples the live frame into the next circular slot when sampleIntervalMs has elapsed.
   * Performs a selective texSubImage3D upload of ONLY that single slice.
   */
  public maybeCapture(
    renderer: THREE.WebGLRenderer,
    source: HTMLVideoElement | HTMLCanvasElement,
    mirrorX: boolean,
    nowMs: number,
    hands: HistoricalHandSnapshot[],
    segmentationMask: Uint8Array | null,
    segMaskWidth: number,
    segMaskHeight: number,
  ): boolean {
    if (nowMs - this.lastSampleMs < this.sampleIntervalMs) {
      return false;
    }
    this.lastSampleMs = nowMs;

    if (!this.initialized) {
      this.initGPU(renderer);
    }

    const ctx = this.captureCtx;
    ctx.save();
    if (mirrorX) {
      ctx.translate(this.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(source, 0, 0, this.width, this.height);
    ctx.restore();

    const imageData = ctx.getImageData(0, 0, this.width, this.height);
    this.uploadScratch.set(imageData.data);
    this.latestFrameRGBA.set(imageData.data);

    const slot = this.writeSlot;
    const seq = ++this.sequenceCounter;

    // Upload only this single Z-slice via WebGL2 texSubImage3D
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (!this.glTextureRef) {
      const texProps = renderer.properties.get(this.texture) as { __webglTexture?: WebGLTexture };
      this.glTextureRef = texProps.__webglTexture ?? null;
    }

    if (this.glTextureRef && typeof gl.texSubImage3D === 'function') {
      const prevFlipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
      const prevPremul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
      const prevAlign = gl.getParameter(gl.UNPACK_ALIGNMENT);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.glTextureRef);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        0,
        0,
        slot,
        this.width,
        this.height,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        this.uploadScratch,
      );
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlipY);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, prevPremul);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign);
    }

    // Build / resample segmentation mask (or luminance+motion silhouette fallback when segmenter unavailable)
    let hasMask = false;
    if (segmentationMask && segMaskWidth > 0 && segMaskHeight > 0) {
      hasMask = true;
      for (let y = 0; y < this.maskHeight; y++) {
        const sy = Math.min(segMaskHeight - 1, Math.floor((y / this.maskHeight) * segMaskHeight));
        for (let x = 0; x < this.maskWidth; x++) {
          // Match mirrored coordinate space
          const srcXNorm = mirrorX ? 1 - (x + 0.5) / this.maskWidth : (x + 0.5) / this.maskWidth;
          const sx = Math.min(segMaskWidth - 1, Math.max(0, Math.floor(srcXNorm * segMaskWidth)));
          this.maskScratch[y * this.maskWidth + x] = segmentationMask[sy * segMaskWidth + sx];
        }
      }
    } else {
      // Genuine luminance-and-motion fallback mask so Echo still isolates moving subjects cleanly
      for (let y = 0; y < this.maskHeight; y++) {
        const sy = Math.min(this.height - 1, Math.floor((y / this.maskHeight) * this.height));
        for (let x = 0; x < this.maskWidth; x++) {
          const sx = Math.min(this.width - 1, Math.floor((x / this.maskWidth) * this.width));
          const p = (sy * this.width + sx) * 4;
          const lum =
            0.2126 * this.uploadScratch[p] +
            0.7152 * this.uploadScratch[p + 1] +
            0.0722 * this.uploadScratch[p + 2];
          const idx = y * this.maskWidth + x;
          const diff = this.hasPrevGray ? Math.abs(lum - this.prevGray[idx]) : 0;
          this.prevGray[idx] = lum;
          // Combine soft foreground brightness + radial studio center + motion energy
          const nx = (x / this.maskWidth - 0.5) * 2.0;
          const ny = (y / this.maskHeight - 0.52) * 1.85;
          const centerWeight = Math.max(0, 1.0 - (nx * nx * 1.15 + ny * ny * 0.72));
          const score = Math.min(255, Math.max(0, lum * 0.85 * centerWeight + diff * 3.4));
          this.maskScratch[idx] = score;
        }
      }
      this.hasPrevGray = true;
    }

    if (!this.glMaskTextureRef) {
      const maskProps = renderer.properties.get(this.maskTexture) as { __webglTexture?: WebGLTexture };
      this.glMaskTextureRef = maskProps.__webglTexture ?? null;
    }

    if (this.glMaskTextureRef && typeof gl.texSubImage3D === 'function') {
      const prevFlipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
      const prevPremul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
      const prevAlign = gl.getParameter(gl.UNPACK_ALIGNMENT);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.glMaskTextureRef);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        0,
        0,
        slot,
        this.maskWidth,
        this.maskHeight,
        1,
        gl.RED,
        gl.UNSIGNED_BYTE,
        this.maskScratch,
      );
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlipY);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, prevPremul);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign);
    }

    // Store downsampled CPU color snapshot for instant particle/point-cloud creation
    const dst = this.cpuColorCache[slot];
    for (let y = 0; y < this.cacheHeight; y++) {
      const sy = Math.floor((y / this.cacheHeight) * this.height);
      for (let x = 0; x < this.cacheWidth; x++) {
        const sx = Math.floor((x / this.cacheWidth) * this.width);
        const sp = (sy * this.width + sx) * 4;
        const dp = (y * this.cacheWidth + x) * 4;
        dst[dp] = this.uploadScratch[sp];
        dst[dp + 1] = this.uploadScratch[sp + 1];
        dst[dp + 2] = this.uploadScratch[sp + 2];
        dst[dp + 3] = this.maskScratch[
          Math.floor((y / this.cacheHeight) * this.maskHeight) * this.maskWidth +
            Math.floor((x / this.cacheWidth) * this.maskWidth)
        ];
      }
    }

    this.metadata[slot] = {
      slot,
      sequenceNumber: seq,
      timestampMs: nowMs,
      hasMask,
      hands: hands.map((h) => ({
        palmCenter: { x: h.palmCenter.x, y: h.palmCenter.y },
        isOpenPalm: h.isOpenPalm,
        palmScale: h.palmScale,
        landmarks: h.landmarks.map((l) => ({ x: l.x, y: l.y })),
      })),
    };

    this.writeSlot = (this.writeSlot + 1) % this.capacity;
    if (this.filledCount < this.capacity) {
      this.filledCount += 1;
    }

    return true;
  }

  /**
   * Resolves the exact two adjacent historical slots for smooth linear interpolation.
   * Strictly clamped to the genuine populated time range.
   */
  public getSampleForAge(desiredAgeSec: number, nowMs: number): TimeSampleInfo {
    const maxAge = this.getMaxAvailableAgeSec(nowMs);
    if (this.filledCount === 0) {
      return {
        layerA: 0,
        layerB: 0,
        frac: 0,
        actualAgeSec: 0,
        maxAvailableAgeSec: 0,
        valid: false,
        sequenceNumber: 0,
      };
    }

    if (this.filledCount === 1) {
      const onlySlot = (this.writeSlot - 1 + this.capacity) % this.capacity;
      const meta = this.metadata[onlySlot];
      return {
        layerA: onlySlot,
        layerB: onlySlot,
        frac: 0,
        actualAgeSec: meta ? Math.max(0, (nowMs - meta.timestampMs) * 0.001) : 0,
        maxAvailableAgeSec: 0,
        valid: true,
        sequenceNumber: meta?.sequenceNumber ?? 0,
      };
    }

    const clampedAge = Math.max(0, Math.min(desiredAgeSec, maxAge));
    const targetMs = nowMs - clampedAge * 1000;

    // Walk backward from newest slot to oldest slot (O(capacity) <= 120 integer ops, zero allocations)
    let newerSlot = (this.writeSlot - 1 + this.capacity) % this.capacity;
    let newerMeta = this.metadata[newerSlot]!;
    let olderSlot = newerSlot;
    let olderMeta = newerMeta;

    for (let i = 1; i < this.filledCount; i++) {
      const slot = (this.writeSlot - 1 - i + this.capacity) % this.capacity;
      const meta = this.metadata[slot];
      if (!meta) break;
      if (meta.timestampMs <= targetMs) {
        olderSlot = slot;
        olderMeta = meta;
        break;
      }
      newerSlot = slot;
      newerMeta = meta;
      olderSlot = slot;
      olderMeta = meta;
    }

    const span = newerMeta.timestampMs - olderMeta.timestampMs;
    const frac = span > 0.001 ? Math.max(0, Math.min(1, (newerMeta.timestampMs - targetMs) / span)) : 0;
    const interpMs = newerMeta.timestampMs + (olderMeta.timestampMs - newerMeta.timestampMs) * frac;

    return {
      layerA: newerSlot,
      layerB: olderSlot,
      frac,
      actualAgeSec: Math.max(0, (nowMs - interpMs) * 0.001),
      maxAvailableAgeSec: maxAge,
      valid: true,
      sequenceNumber: frac < 0.5 ? newerMeta.sequenceNumber : olderMeta.sequenceNumber,
    };
  }

  /**
   * Returns a chronological list of valid historical slots from newest to oldest
   * (used by The Observer 3D memory corridor and Time Rain).
   */
  public getSlotCountAndNewest(): { count: number; newestSlot: number } {
    return {
      count: this.filledCount,
      newestSlot: (this.writeSlot - 1 + this.capacity) % this.capacity,
    };
  }

  public getCPUFrame(slot: number): { width: number; height: number; data: Uint8Array } {
    const wrapped = ((slot % this.capacity) + this.capacity) % this.capacity;
    return {
      width: this.cacheWidth,
      height: this.cacheHeight,
      data: this.cpuColorCache[wrapped],
    };
  }

  public getLatestFullFrame(): { width: number; height: number; data: Uint8Array } {
    return {
      width: this.width,
      height: this.height,
      data: this.latestFrameRGBA,
    };
  }

  public clear(): void {
    this.metadata.fill(null);
    this.writeSlot = 0;
    this.filledCount = 0;
    this.hasPrevGray = false;
    this.lastSampleMs = -Infinity;
  }

  public dispose(): void {
    this.texture.dispose();
    this.maskTexture.dispose();
    this.glTextureRef = null;
    this.glMaskTextureRef = null;
  }
}
