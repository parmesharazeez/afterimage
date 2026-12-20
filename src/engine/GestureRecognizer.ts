import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { HandState, Vec2, Vec3 } from '../types';

interface TrackedMemory {
  landmarks: Vec3[];
  palmCenter: Vec2;
  palmScale: number;
  velocity: Vec2;
  isPinching: boolean;
  isOpenPalm: boolean;
  isClosedFist: boolean;
  fistHoldDuration: number;
  lastTimestampMs: number;
}

function dist2D(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

/**
 * Extracts normalized, temporally smoothed, hysteresis-stabilized hand gestures
 * from MediaPipe HandLandmarker output. All coordinates are mirrored horizontally
 * to match the natural mirror interaction space.
 */
export class GestureRecognizer {
  private memory: Map<number, TrackedMemory> = new Map();
  private lastHands: HandState[] = [];

  public getHands(): HandState[] {
    return this.lastHands;
  }

  public process(result: HandLandmarkerResult | null, nowMs: number): HandState[] {
    if (!result || !result.landmarks || result.landmarks.length === 0) {
      // Decay old memory gently after 280ms
      for (const [id, mem] of this.memory.entries()) {
        if (nowMs - mem.lastTimestampMs > 280) {
          this.memory.delete(id);
        }
      }
      this.lastHands = [];
      return this.lastHands;
    }

    const activeIds = new Set<number>();
    const hands: HandState[] = [];

    for (let i = 0; i < Math.min(2, result.landmarks.length); i++) {
      const raw = result.landmarks[i];
      const cat = result.handednesses?.[i]?.[0]?.categoryName;
      // Because camera is mirrored, swap MediaPipe's reported label for natural user perspective
      const handedness: 'Left' | 'Right' = cat === 'Left' ? 'Right' : 'Left';
      const id = i;
      activeIds.add(id);

      const prev = this.memory.get(id);
      const dtSec = prev ? Math.max(0.008, Math.min(0.2, (nowMs - prev.lastTimestampMs) * 0.001)) : 0.033;
      const alpha = 0.45;

      // Mirror X coordinate so tracked fingers match mirrored video pixels 1:1
      const landmarks: Vec3[] = raw.map((lm, idx) => {
        const mx = 1.0 - lm.x;
        const my = lm.y;
        const mz = lm.z;
        if (prev && prev.landmarks[idx]) {
          return {
            x: prev.landmarks[idx].x + (mx - prev.landmarks[idx].x) * alpha,
            y: prev.landmarks[idx].y + (my - prev.landmarks[idx].y) * alpha,
            z: prev.landmarks[idx].z + (mz - prev.landmarks[idx].z) * alpha,
          };
        }
        return { x: mx, y: my, z: mz };
      });

      const wrist = landmarks[0];
      const indexMCP = landmarks[5];
      const middleMCP = landmarks[9];
      const ringMCP = landmarks[13];
      const pinkyMCP = landmarks[17];

      const palmCenterRaw: Vec2 = {
        x: (wrist.x + indexMCP.x + middleMCP.x + ringMCP.x + pinkyMCP.x) / 5,
        y: (wrist.y + indexMCP.y + middleMCP.y + ringMCP.y + pinkyMCP.y) / 5,
      };
      const palmCenter: Vec2 = prev
        ? {
            x: prev.palmCenter.x + (palmCenterRaw.x - prev.palmCenter.x) * 0.52,
            y: prev.palmCenter.y + (palmCenterRaw.y - prev.palmCenter.y) * 0.52,
          }
        : palmCenterRaw;

      const rawPalmScale = Math.max(0.04, dist2D(wrist, middleMCP));
      const palmScale = prev ? prev.palmScale + (rawPalmScale - prev.palmScale) * 0.3 : rawPalmScale;

      const instVx = prev ? (palmCenter.x - prev.palmCenter.x) / dtSec : 0;
      const instVy = prev ? (palmCenter.y - prev.palmCenter.y) / dtSec : 0;
      const velocity: Vec2 = prev
        ? {
            x: prev.velocity.x + (instVx - prev.velocity.x) * 0.35,
            y: prev.velocity.y + (instVy - prev.velocity.y) * 0.35,
          }
        : { x: 0, y: 0 };

      const thumbTip: Vec2 = { x: landmarks[4].x, y: landmarks[4].y };
      const indexTip: Vec2 = { x: landmarks[8].x, y: landmarks[8].y };
      const middleTip: Vec2 = { x: landmarks[12].x, y: landmarks[12].y };
      const ringTip: Vec2 = { x: landmarks[16].x, y: landmarks[16].y };
      const pinkyTip: Vec2 = { x: landmarks[20].x, y: landmarks[20].y };

      const pinchDistance = dist2D(thumbTip, indexTip) / palmScale;
      const pinchPoint: Vec2 = {
        x: (thumbTip.x + indexTip.x) * 0.5,
        y: (thumbTip.y + indexTip.y) * 0.5,
      };

      // Hysteresis for pinch
      const wasPinching = prev?.isPinching ?? false;
      const isPinching = wasPinching ? pinchDistance < 0.52 : pinchDistance < 0.34;

      // Normalized finger extension check (distance tip->wrist vs pip->wrist)
      const isExtended = (tipIdx: number, pipIdx: number, margin: number): boolean => {
        const dTip = dist2D(landmarks[tipIdx], wrist);
        const dPip = dist2D(landmarks[pipIdx], wrist);
        return dTip > dPip * margin;
      };

      const extCount =
        (isExtended(8, 6, 1.14) ? 1 : 0) +
        (isExtended(12, 10, 1.14) ? 1 : 0) +
        (isExtended(16, 14, 1.12) ? 1 : 0) +
        (isExtended(20, 18, 1.12) ? 1 : 0);

      const avgTipToPalm =
        (dist2D(indexTip, palmCenter) +
          dist2D(middleTip, palmCenter) +
          dist2D(ringTip, palmCenter) +
          dist2D(pinkyTip, palmCenter)) /
        (4 * palmScale);

      // Hysteresis for open palm & closed fist
      const wasOpen = prev?.isOpenPalm ?? false;
      const isOpenPalm = wasOpen
        ? extCount >= 3 && avgTipToPalm > 1.25 && !isPinching
        : extCount >= 4 && avgTipToPalm > 1.4 && !isPinching;

      const wasFist = prev?.isClosedFist ?? false;
      const isClosedFist = wasFist
        ? extCount <= 1 && avgTipToPalm < 1.02
        : extCount === 0 && avgTipToPalm < 0.88 && !isPinching;

      const fistHoldDuration = isClosedFist ? (prev?.fistHoldDuration ?? 0) + dtSec : 0;

      const orientation = Math.atan2(middleMCP.y - wrist.y, middleMCP.x - wrist.x);
      const depthApprox = Math.max(0.2, Math.min(2.5, palmScale / 0.14));

      this.memory.set(id, {
        landmarks,
        palmCenter,
        palmScale,
        velocity,
        isPinching,
        isOpenPalm,
        isClosedFist,
        fistHoldDuration,
        lastTimestampMs: nowMs,
      });

      hands.push({
        id,
        handedness,
        landmarks,
        palmCenter,
        palmScale,
        velocity,
        speed: Math.hypot(velocity.x, velocity.y),
        depthApprox,
        orientation,
        thumbTip,
        indexTip,
        middleTip,
        ringTip,
        pinkyTip,
        pinchDistance,
        isPinching,
        isOpenPalm,
        isClosedFist,
        fistHoldDuration,
        pinchPoint,
      });
    }

    for (const id of this.memory.keys()) {
      if (!activeIds.has(id)) {
        this.memory.delete(id);
      }
    }

    this.lastHands = hands;
    return hands;
  }

  public clear(): void {
    this.memory.clear();
    this.lastHands = [];
  }
}
