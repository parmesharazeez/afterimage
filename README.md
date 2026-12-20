# AFTERIMAGE.

*a mirror with a memory.*

Created by **Parmeshar Azeez Singh Bawa**. An independent experiment by **Zyreon** (`zyreon.co`).

---

AFTERIMAGE turns a webcam into a real-time mirror backed by a rolling circular GPU history buffer. Using local hand tracking and custom WebGL2 shaders, time behaves like a tangible material that can be torn, stretched, echoed, collapsed, sculpted, and frozen — directly in the browser, with all camera processing staying on your device.

## Interactions

| Key | Mode | Description |
| --- | --- | --- |
| `1` | **Temporal Rupture** | Pinch and drag to tear open a luminous seam into ~5s ago (`P` to pin/release) |
| `2` | **Stretch The Past** | Two-hand pinch portal (or click & drag) scrubbing genuine frame age |
| `3` | **Meet Yourself (Echo)** | Delayed silhouette isolated from history with proximity high-five collision burst |
| `4` | **Gravity Collapse** | Hold closed fist (~700ms) to pull image-derived particles into a singularity; open to reconstruct |
| `5` | **Temporal Sculpture** | Velocity-painted time-slice field resembling a touchable long exposure |
| `6` | **Freeze Reality** | Crystallize a frame into an orbitable 3D point cloud (`Space` to toggle) |
| `O` | **The Observer** | Hidden 3D corridor of stored historical frame planes |
| `T` | **Time Rain** | Hidden falling vertical strips sampling distinct historical slices |

Additional controls: `G` guided 20s sequence · `C` capture still (`PNG`) or clip (`16:9` / `9:16`) · `M` mute · `F` fullscreen · `H` help & live diagnostics.

A clearly labeled **synthetic test feed** (`no camera? try synthetic demo`) is included for devices without cameras or for verifying temporal sampling with embedded frame numbers.

## Technical Overview

- **Stack**: React 19, TypeScript, Vite, Three.js, WebGL2 (`GLSL 300 es`), MediaPipe Tasks Vision, Web Audio API, `captureStream` / `MediaRecorder`
- **The Time Engine**: Circular GPU `THREE.DataArrayTexture` (`384×216 × 120` RGBA8 + matching `192×108 × 120` R8 mask array, ~40 MiB local GPU memory) updated strictly one slice per sample via `gl.texSubImage3D` at 15 Hz
- **Local Vision**: MediaPipe Hand Landmarker (2 hands) + lazy selfie Image Segmenter (with luminance/motion fallback) running locally and throttled separately from the 60 fps render loop; WASM binaries bundled under `public/mediapipe/wasm`
- **Privacy**: No webcam imagery leaves the browser; recordings remain local unless explicitly downloaded

## Development

```bash
npm install
npm run dev
```

Build and typecheck:

```bash
npm run build
```

## License

Independent experiment by Parmeshar Azeez Singh Bawa / Zyreon.
