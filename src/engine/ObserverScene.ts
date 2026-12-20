import * as THREE from 'three';
import type { HistoryBuffer } from './HistoryBuffer';

const SLICE_VERT = /* glsl */ `
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SLICE_FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;

  in vec2 vUv;
  out vec4 fragColor;

  uniform sampler2DArray uHistoryTex;
  uniform float uLayer;
  uniform float uOpacity;
  uniform float uSelected;

  void main() {
    // vUv.y=1 is top in plane geometry, history row 0 is top
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
    vec3 rgb = texture(uHistoryTex, vec3(uv, uLayer)).rgb;
    float lum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    // Gentle lift so dim studio scenes read with gallery clarity in depth
    float lifted = pow(max(lum, 0.0), 0.78);
    vec3 col = mix(vec3(0.035, 0.035, 0.038), vec3(0.945, 0.937, 0.906), smoothstep(0.02, 0.92, lifted));

    // Hairline museum-slide border around each memory plane
    float bx = step(vUv.x, 0.008) + step(0.992, vUv.x);
    float by = step(vUv.y, 0.012) + step(0.988, vUv.y);
    float border = clamp(bx + by, 0.0, 1.0);
    vec3 borderCol = mix(vec3(0.945, 0.937, 0.906) * 0.65, vec3(1.0, 0.208, 0.180), uSelected);
    col = mix(col, borderCol, border * (0.55 + 0.45 * uSelected));

    fragColor = vec4(col, uOpacity);
  }
`;

interface SliceMesh {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  slotIndex: number;
  ageSec: number;
  seq: number;
}

/**
 * Secret Mode: THE OBSERVER (activated with key O).
 * 3D spatial corridor of genuinely stored historical webcam frames extending into depth.
 */
export class ObserverScene {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  private readonly planeCount = 28;
  private readonly spacing = 0.85;
  private readonly slices: SliceMesh[] = [];
  private readonly geometry: THREE.PlaneGeometry;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNDC = new THREE.Vector2();

  private scrollDepth = 0; // 0 = present front, positive = walk backward in time
  private targetScrollDepth = 0;
  private parallaxX = 0;
  private parallaxY = 0;
  private selectedPlaneIndex: number | null = null;

  constructor(history: HistoryBuffer) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#050505');
    this.camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.05, 60);
    this.camera.position.set(0, 0.15, 2.8);

    this.geometry = new THREE.PlaneGeometry(3.2, 1.8);

    for (let i = 0; i < this.planeCount; i++) {
      const material = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: SLICE_VERT,
        fragmentShader: SLICE_FRAG,
        uniforms: {
          uHistoryTex: { value: history.texture },
          uLayer: { value: 0 },
          uOpacity: { value: 0 },
          uSelected: { value: 0 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(this.geometry, material);
      mesh.position.set(0, 0, -i * this.spacing);
      this.scene.add(mesh);
      this.slices.push({ mesh, material, slotIndex: 0, ageSec: 0, seq: 0 });
    }
  }

  public setAspect(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  public addScroll(delta: number): void {
    const maxZ = (this.planeCount - 1) * this.spacing;
    this.targetScrollDepth = Math.max(0, Math.min(maxZ, this.targetScrollDepth + delta));
  }

  public setParallax(normX: number, normY: number): void {
    this.parallaxX = (normX - 0.5) * 1.4;
    this.parallaxY = (0.5 - normY) * 0.65;
  }

  public pickAt(normX: number, normY: number): { ageSec: number; frame: number } | null {
    this.pointerNDC.set(normX * 2 - 1, -(normY * 2 - 1));
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const visibleMeshes = this.slices.filter((s) => s.mesh.visible).map((s) => s.mesh);
    const hits = this.raycaster.intersectObjects(visibleMeshes, false);
    if (hits.length === 0) {
      this.selectedPlaneIndex = null;
      return null;
    }
    const hitMesh = hits[0].object;
    const idx = this.slices.findIndex((s) => s.mesh === hitMesh);
    if (idx >= 0) {
      if (this.selectedPlaneIndex === idx) {
        this.selectedPlaneIndex = null;
        return null;
      }
      this.selectedPlaneIndex = idx;
      this.targetScrollDepth = Math.max(0, idx * this.spacing - 0.5);
      return {
        ageSec: this.slices[idx].ageSec,
        frame: this.slices[idx].seq,
      };
    }
    return null;
  }

  public getSelectedInfo(): { ageSec: number; frame: number } | null {
    if (this.selectedPlaneIndex === null) return null;
    const slice = this.slices[this.selectedPlaneIndex];
    if (!slice || !slice.mesh.visible) return null;
    return { ageSec: slice.ageSec, frame: slice.seq };
  }

  public update(history: HistoryBuffer, nowMs: number, dt: number): void {
    const { count, newestSlot } = history.getSlotCountAndNewest();
    const cap = history.capacity;

    this.scrollDepth += (this.targetScrollDepth - this.scrollDepth) * Math.min(1, dt * 8);
    const camZ = 2.8 - this.scrollDepth;
    this.camera.position.x += (this.parallaxX - this.camera.position.x) * Math.min(1, dt * 5);
    this.camera.position.y += (this.parallaxY + 0.1 - this.camera.position.y) * Math.min(1, dt * 5);
    this.camera.position.z = camZ;
    this.camera.lookAt(this.camera.position.x * 0.25, this.camera.position.y * 0.25, camZ - 5.0);

    for (let i = 0; i < this.planeCount; i++) {
      const slice = this.slices[i];
      if (count <= 0) {
        slice.mesh.visible = false;
        continue;
      }
      const stride = Math.max(1, Math.floor(count / this.planeCount));
      const offset = Math.min(count - 1, i * stride);
      if (i > 0 && offset === Math.min(count - 1, (i - 1) * stride)) {
        slice.mesh.visible = false;
        continue;
      }

      const slot = (newestSlot - offset + cap) % cap;
      const meta = history.getSlotMetadata(slot);
      if (!meta) {
        slice.mesh.visible = false;
        continue;
      }

      slice.mesh.visible = true;
      slice.slotIndex = slot;
      slice.ageSec = Math.max(0, (nowMs - meta.timestampMs) * 0.001);
      slice.seq = meta.sequenceNumber;

      const z = -i * this.spacing;
      const dist = Math.abs(camZ - z);
      const isSelected = this.selectedPlaneIndex === i;

      slice.mesh.position.set(isSelected ? 0 : Math.sin(i * 0.4) * 0.18, isSelected ? 0 : Math.cos(i * 0.35) * 0.08, z);
      slice.mesh.scale.setScalar(isSelected ? 1.08 : 1.0);

      const alpha = isSelected
        ? 0.98
        : Math.max(0.06, Math.min(0.68, 1.0 - dist / 14.0)) * (camZ > z - 0.15 ? 1.0 : 0.12);

      slice.material.uniforms.uLayer.value = slot;
      slice.material.uniforms.uOpacity.value = alpha;
      slice.material.uniforms.uSelected.value = isSelected ? 1.0 : 0.0;
    }
  }

  public dispose(): void {
    this.geometry.dispose();
    for (const s of this.slices) {
      s.material.dispose();
    }
  }
}
