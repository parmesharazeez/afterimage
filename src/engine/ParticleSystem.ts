import * as THREE from 'three';

const PARTICLE_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAlpha;

  varying vec3 vColor;
  varying float vAlpha;

  uniform float uPixelRatio;

  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(0.35, -mvPos.z);
    gl_PointSize = clamp(aSize * uPixelRatio * (2.6 / dist), 1.0, 14.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float soft = smoothstep(0.5, 0.06, d);
    gl_FragColor = vec4(vColor, soft * vAlpha);
  }
`;

/**
 * Manages all GPU particle systems for AFTERIMAGE:
 * 1. Opening typography dissolve ("afterimage.") into the live mirror.
 * 2. Gravity Collapse & coherent spring reconstruction (image-derived pixels).
 * 3. Temporal High-Five collision particle burst (image-derived pixels).
 * 4. Freeze Reality 3D sculpted point cloud (luminance + gradient + segmentation depth).
 */
export class ParticleSystem {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;

  private readonly maxParticles: number;
  private readonly positions: Float32Array;
  private readonly homePositions: Float32Array;
  private readonly velocities: Float32Array;
  private readonly colors: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly phases: Float32Array;

  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly points: THREE.Points;

  private activeMode: 'none' | 'intro' | 'gravity' | 'burst' | 'freeze' = 'none';
  private activeCount = 0;
  private introElapsed = 0;
  private burstElapsed = 0;
  private gravityCollapsed = false;
  private freezeRotX = 0;
  private freezeRotY = 0;
  private freezeTargetRotX = 0;
  private freezeTargetRotY = 0;
  private freezePinchUV = { x: 0.5, y: 0.5, active: false };
  private aspect = 16 / 9;

  constructor(maxParticles: number, pixelRatio: number) {
    this.maxParticles = maxParticles;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, this.aspect, 0.1, 30);
    this.camera.position.set(0, 0, 3.2);

    this.positions = new Float32Array(maxParticles * 3);
    this.homePositions = new Float32Array(maxParticles * 3);
    this.velocities = new Float32Array(maxParticles * 3);
    this.colors = new Float32Array(maxParticles * 3);
    this.sizes = new Float32Array(maxParticles);
    this.alphas = new Float32Array(maxParticles);
    this.phases = new Float32Array(maxParticles);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    this.geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      uniforms: {
        uPixelRatio: { value: Math.min(2, pixelRatio) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
  }

  public getActiveMode(): 'none' | 'intro' | 'gravity' | 'burst' | 'freeze' {
    return this.activeMode;
  }

  public getParticleCount(): number {
    return this.activeCount;
  }

  public setAspect(width: number, height: number, pixelRatio: number): void {
    this.aspect = width / Math.max(1, height);
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
    this.material.uniforms.uPixelRatio.value = Math.min(2, pixelRatio);
  }

  /** Converts screen UV [0..1] (y=0 top) to world plane at z=0 */
  private uvToWorld(u: number, v: number): { x: number; y: number } {
    const halfH = Math.tan((45 * Math.PI) / 360) * this.camera.position.z;
    const halfW = halfH * this.aspect;
    return {
      x: (u - 0.5) * 2 * halfW,
      y: (0.5 - v) * 2 * halfH,
    };
  }

  /**
   * Generates particle dissolve of the opening wordmark "afterimage."
   */
  public triggerIntroDissolve(): void {
    const off = document.createElement('canvas');
    off.width = 760;
    off.height = 180;
    const ctx = off.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, off.width, off.height);
    ctx.fillStyle = '#f1efe7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '300 124px "Cormorant Garamond", Georgia, serif';
    ctx.fillText('afterimage.', off.width / 2, off.height / 2);

    const img = ctx.getImageData(0, 0, off.width, off.height).data;
    let count = 0;
    const step = 3;
    for (let y = 0; y < off.height && count < this.maxParticles; y += step) {
      for (let x = 0; x < off.width && count < this.maxParticles; x += step) {
        const lum = img[(y * off.width + x) * 4];
        if (lum > 70) {
          const u = 0.5 + ((x - off.width / 2) / off.width) * 0.72;
          const v = 0.5 + ((y - off.height / 2) / off.height) * 0.24;
          const wp = this.uvToWorld(u, v);
          const i3 = count * 3;
          this.positions[i3] = wp.x;
          this.positions[i3 + 1] = wp.y;
          this.positions[i3 + 2] = (Math.random() - 0.5) * 0.08;
          this.homePositions[i3] = wp.x;
          this.homePositions[i3 + 1] = wp.y;
          this.homePositions[i3 + 2] = 0;
          const angle = Math.atan2(wp.y, wp.x) + (Math.random() - 0.5) * 0.8;
          const speed = 0.35 + Math.random() * 1.45;
          this.velocities[i3] = Math.cos(angle) * speed;
          this.velocities[i3 + 1] = Math.sin(angle) * speed;
          this.velocities[i3 + 2] = (Math.random() - 0.25) * 2.2;
          this.colors[i3] = 0.945;
          this.colors[i3 + 1] = 0.937;
          this.colors[i3 + 2] = 0.906;
          this.sizes[count] = 1.6 + Math.random() * 2.2;
          this.alphas[count] = 0.9;
          this.phases[count] = Math.random();
          count++;
        }
      }
    }

    this.activeCount = count;
    this.activeMode = 'intro';
    this.introElapsed = 0;
    this.material.blending = THREE.AdditiveBlending;
    this.syncGeometry();
  }

  /**
   * Builds image-derived particles for Gravity Collapse from genuine captured frame pixels.
   */
  public startGravityCollapse(frameData: Uint8Array, fw: number, fh: number): void {
    const gridW = Math.min(fw, Math.floor(Math.sqrt((this.maxParticles * fw) / fh)));
    const gridH = Math.min(fh, Math.floor(this.maxParticles / Math.max(1, gridW)));

    let count = 0;
    for (let gy = 0; gy < gridH && count < this.maxParticles; gy++) {
      const v = (gy + 0.5) / gridH;
      const sy = Math.min(fh - 1, Math.floor(v * fh));
      for (let gx = 0; gx < gridW && count < this.maxParticles; gx++) {
        const u = (gx + 0.5) / gridW;
        const sx = Math.min(fw - 1, Math.floor(u * fw));
        const p = (sy * fw + sx) * 4;
        const r = frameData[p] / 255;
        const g = frameData[p + 1] / 255;
        const b = frameData[p + 2] / 255;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;

        const wp = this.uvToWorld(u, v);
        const i3 = count * 3;
        this.positions[i3] = wp.x;
        this.positions[i3 + 1] = wp.y;
        this.positions[i3 + 2] = (lum - 0.5) * 0.25;

        this.homePositions[i3] = wp.x;
        this.homePositions[i3 + 1] = wp.y;
        this.homePositions[i3 + 2] = 0;

        this.velocities[i3] = (Math.random() - 0.5) * 0.08;
        this.velocities[i3 + 1] = (Math.random() - 0.5) * 0.08;
        this.velocities[i3 + 2] = (Math.random() - 0.5) * 0.2;

        // Subtle monochrome-warm archival color inherited from real pixel
        const m = 0.2 + lum * 0.8;
        this.colors[i3] = r * 0.28 + m * 0.72 * 0.945;
        this.colors[i3 + 1] = g * 0.28 + m * 0.72 * 0.937;
        this.colors[i3 + 2] = b * 0.28 + m * 0.72 * 0.906;

        this.sizes[count] = 1.6 + lum * 2.2;
        this.alphas[count] = 0.85;
        this.phases[count] = Math.random();
        count++;
      }
    }

    this.activeCount = count;
    this.activeMode = 'gravity';
    this.gravityCollapsed = true;
    this.material.blending = THREE.NormalBlending;
    this.syncGeometry();
  }

  public releaseGravity(): void {
    this.gravityCollapsed = false;
  }

  /**
   * Explodes image-derived particles from the genuine palm-to-palm high-five collision point.
   */
  public triggerHighFiveBurst(
    collisionUV: { x: number; y: number },
    frameData: Uint8Array,
    fw: number,
    fh: number,
  ): void {
    const center = this.uvToWorld(collisionUV.x, collisionUV.y);
    const count = Math.min(this.maxParticles, 7200);

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const u = Math.max(0, Math.min(0.999, collisionUV.x + (Math.random() - 0.5) * 0.45));
      const v = Math.max(0, Math.min(0.999, collisionUV.y + (Math.random() - 0.5) * 0.55));
      const sx = Math.floor(u * fw);
      const sy = Math.floor(v * fh);
      const p = (sy * fw + sx) * 4;
      const lum =
        (0.2126 * frameData[p] + 0.7152 * frameData[p + 1] + 0.0722 * frameData[p + 2]) / 255;

      const angle = Math.random() * Math.PI * 2;
      const speed = 0.35 + Math.pow(Math.random(), 0.65) * 3.1;
      const jitter = Math.random() * 0.08;

      this.positions[i3] = center.x + Math.cos(angle) * jitter;
      this.positions[i3 + 1] = center.y + Math.sin(angle) * jitter;
      this.positions[i3 + 2] = (Math.random() - 0.5) * 0.25;

      this.velocities[i3] = Math.cos(angle) * speed;
      this.velocities[i3 + 1] = Math.sin(angle) * speed;
      this.velocities[i3 + 2] = (Math.random() - 0.35) * 1.9;

      const isSpark = Math.random() > 0.96;
      if (isSpark) {
        this.colors[i3] = 1.0;
        this.colors[i3 + 1] = 0.21;
        this.colors[i3 + 2] = 0.18;
      } else {
        const c = 0.5 + lum * 0.5;
        this.colors[i3] = 0.945 * c;
        this.colors[i3 + 1] = 0.937 * c;
        this.colors[i3 + 2] = 0.906 * c;
      }
      this.sizes[i] = 1.4 + Math.random() * 2.8;
      this.alphas[i] = 0.95;
      this.phases[i] = Math.random();
    }

    this.activeCount = count;
    this.activeMode = 'burst';
    this.burstElapsed = 0;
    this.material.blending = THREE.AdditiveBlending;
    this.syncGeometry();
  }

  /**
   * Transforms a single frozen webcam frame into an artistic 3D point cloud
   * using estimated depth from luminance + image gradient + segmentation mask.
   */
  public freezeFrameToPointCloud(frameData: Uint8Array, fw: number, fh: number): void {
    const gridW = Math.min(fw, Math.floor(Math.sqrt((this.maxParticles * fw) / fh)));
    const gridH = Math.min(fh, Math.floor(this.maxParticles / Math.max(1, gridW)));

    let count = 0;
    for (let gy = 0; gy < gridH && count < this.maxParticles; gy++) {
      const v = (gy + 0.5) / gridH;
      const sy = Math.min(fh - 1, Math.floor(v * fh));
      for (let gx = 0; gx < gridW && count < this.maxParticles; gx++) {
        const u = (gx + 0.5) / gridW;
        const sx = Math.min(fw - 1, Math.floor(u * fw));
        const p = (sy * fw + sx) * 4;
        const r = frameData[p] / 255;
        const g = frameData[p + 1] / 255;
        const b = frameData[p + 2] / 255;
        const mask = frameData[p + 3] / 255;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;

        // Horizontal/vertical image gradient for sculptural edge depth
        const pR = (sy * fw + Math.min(fw - 1, sx + 1)) * 4;
        const pD = (Math.min(fh - 1, sy + 1) * fw + sx) * 4;
        const lumR = (0.2126 * frameData[pR] + 0.7152 * frameData[pR + 1] + 0.0722 * frameData[pR + 2]) / 255;
        const lumD = (0.2126 * frameData[pD] + 0.7152 * frameData[pD + 1] + 0.0722 * frameData[pD + 2]) / 255;
        const grad = Math.hypot(lumR - lum, lumD - lum);

        const depthEst = (lum * 0.62 + mask * 0.52 + grad * 0.38 - 0.52) * 1.45;
        const wp = this.uvToWorld(u, v);

        const i3 = count * 3;
        this.homePositions[i3] = wp.x;
        this.homePositions[i3 + 1] = wp.y;
        this.homePositions[i3 + 2] = depthEst;

        this.positions[i3] = wp.x;
        this.positions[i3 + 1] = wp.y;
        this.positions[i3 + 2] = 0;

        this.velocities[i3] = 0;
        this.velocities[i3 + 1] = 0;
        this.velocities[i3 + 2] = 0;

        const m = 0.14 + lum * 0.86;
        this.colors[i3] = m * 0.945;
        this.colors[i3 + 1] = m * 0.937;
        this.colors[i3 + 2] = m * 0.906;
        this.sizes[count] = 1.65 + grad * 3.8 + mask * 1.1;
        this.alphas[count] = 0.3 + lum * 0.68;
        this.phases[count] = Math.random();
        count++;
      }
    }

    this.activeCount = count;
    this.activeMode = 'freeze';
    this.freezeRotX = 0;
    this.freezeRotY = 0;
    this.freezeTargetRotX = 0;
    this.freezeTargetRotY = 0;
    this.material.blending = THREE.NormalBlending;
    this.syncGeometry();
  }

  public setFreezeControl(
    rotX: number,
    rotY: number,
    pinchX: number,
    pinchY: number,
    pinchActive: boolean,
  ): void {
    this.freezeTargetRotX = rotX;
    this.freezeTargetRotY = rotY;
    this.freezePinchUV = { x: pinchX, y: pinchY, active: pinchActive };
  }

  public clear(): void {
    this.activeMode = 'none';
    this.activeCount = 0;
    this.points.rotation.set(0, 0, 0);
    this.geometry.setDrawRange(0, 0);
  }

  public update(dt: number, singularityUV: { x: number; y: number }): boolean {
    if (this.activeMode === 'none' || this.activeCount === 0) return false;

    const clampedDt = Math.min(0.05, Math.max(0.004, dt));

    if (this.activeMode === 'intro') {
      this.introElapsed += clampedDt;
      const t = this.introElapsed;
      for (let i = 0; i < this.activeCount; i++) {
        const i3 = i * 3;
        this.positions[i3] += this.velocities[i3] * clampedDt;
        this.positions[i3 + 1] += this.velocities[i3 + 1] * clampedDt;
        this.positions[i3 + 2] += this.velocities[i3 + 2] * clampedDt;
        // Subtle swirl drag
        this.velocities[i3] *= 0.965;
        this.velocities[i3 + 1] *= 0.965;
        this.alphas[i] = Math.max(0, 0.92 * (1 - Math.pow(t / 1.45, 1.35)));
      }
      this.syncGeometry();
      if (t >= 1.5) {
        this.clear();
        return false;
      }
      return true;
    }

    if (this.activeMode === 'burst') {
      this.burstElapsed += clampedDt;
      const t = this.burstElapsed;
      for (let i = 0; i < this.activeCount; i++) {
        const i3 = i * 3;
        this.positions[i3] += this.velocities[i3] * clampedDt;
        this.positions[i3 + 1] += this.velocities[i3 + 1] * clampedDt;
        this.positions[i3 + 2] += this.velocities[i3 + 2] * clampedDt;
        this.velocities[i3] *= 0.945;
        this.velocities[i3 + 1] *= 0.945;
        this.velocities[i3 + 2] *= 0.945;
        this.alphas[i] = Math.max(0, 0.95 * (1 - t / 2.2));
      }
      this.syncGeometry();
      if (t >= 2.25) {
        this.clear();
        return false;
      }
      return true;
    }

    if (this.activeMode === 'gravity') {
      const target = this.uvToWorld(singularityUV.x, singularityUV.y);
      let settledCount = 0;

      for (let i = 0; i < this.activeCount; i++) {
        const i3 = i * 3;
        const px = this.positions[i3];
        const py = this.positions[i3 + 1];
        const pz = this.positions[i3 + 2];

        if (this.gravityCollapsed) {
          const dx = target.x - px;
          const dy = target.y - py;
          const dz = -pz;
          const distSq = dx * dx + dy * dy + 0.015;
          const dist = Math.sqrt(distSq);

          // Gravitational attraction + angular momentum swirl
          const force = Math.min(8.5, 2.2 / distSq);
          const tx = -dy / dist;
          const ty = dx / dist;
          const swirl = 2.6 / (dist + 0.25);

          this.velocities[i3] += (dx / dist) * force * clampedDt + tx * swirl * clampedDt;
          this.velocities[i3 + 1] += (dy / dist) * force * clampedDt + ty * swirl * clampedDt;
          this.velocities[i3 + 2] += (dz * 1.4 + (this.phases[i] - 0.5) * 1.2) * clampedDt;

          // Event horizon darkening near core
          this.alphas[i] = dist < 0.24 ? Math.max(0.08, dist / 0.24) : 0.9;

          this.velocities[i3] *= 0.955;
          this.velocities[i3 + 1] *= 0.955;
          this.velocities[i3 + 2] *= 0.94;
        } else {
          // Spring reconstruction back to exact original pixel coordinate
          const hx = this.homePositions[i3];
          const hy = this.homePositions[i3 + 1];
          const hz = this.homePositions[i3 + 2];
          const sx = (hx - px) * 18.0;
          const sy = (hy - py) * 18.0;
          const sz = (hz - pz) * 18.0;
          this.velocities[i3] = (this.velocities[i3] + sx * clampedDt) * 0.84;
          this.velocities[i3 + 1] = (this.velocities[i3 + 1] + sy * clampedDt) * 0.84;
          this.velocities[i3 + 2] = (this.velocities[i3 + 2] + sz * clampedDt) * 0.84;
          this.alphas[i] = Math.min(0.95, this.alphas[i] + clampedDt * 2.5);
          if (Math.abs(hx - px) < 0.015 && Math.abs(hy - py) < 0.015) {
            settledCount++;
          }
        }

        this.positions[i3] += this.velocities[i3] * clampedDt;
        this.positions[i3 + 1] += this.velocities[i3 + 1] * clampedDt;
        this.positions[i3 + 2] += this.velocities[i3 + 2] * clampedDt;
      }

      this.syncGeometry();
      if (!this.gravityCollapsed && settledCount > this.activeCount * 0.92) {
        this.clear();
        return false;
      }
      return true;
    }

    if (this.activeMode === 'freeze') {
      this.freezeRotX += (this.freezeTargetRotX - this.freezeRotX) * 0.12;
      this.freezeRotY += (this.freezeTargetRotY - this.freezeRotY) * 0.12;
      this.points.rotation.x = this.freezeRotX;
      this.points.rotation.y = this.freezeRotY;

      const pinchWorld = this.uvToWorld(this.freezePinchUV.x, this.freezePinchUV.y);
      for (let i = 0; i < this.activeCount; i++) {
        const i3 = i * 3;
        const hx = this.homePositions[i3];
        const hy = this.homePositions[i3 + 1];
        let tz = this.homePositions[i3 + 2];
        if (this.freezePinchUV.active) {
          const d = Math.hypot(hx - pinchWorld.x, hy - pinchWorld.y);
          tz += Math.exp(-d * d * 2.8) * 1.15;
        }
        this.positions[i3] += (hx - this.positions[i3]) * 0.14;
        this.positions[i3 + 1] += (hy - this.positions[i3 + 1]) * 0.14;
        this.positions[i3 + 2] += (tz - this.positions[i3 + 2]) * 0.14;
      }
      this.syncGeometry();
      return true;
    }

    return false;
  }

  private syncGeometry(): void {
    this.geometry.setDrawRange(0, this.activeCount);
    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
