export const FULLSCREEN_VERT = /* glsl */ `
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Opening screen procedural obsidian field (#050505) with subtle film grain
 * and faint domain-warped ripple distortion responding continuously to pointer movement.
 */
export const OPENING_FIELD_FRAG = /* glsl */ `
  precision highp float;

  in vec2 vUv;
  out vec4 fragColor;

  uniform float uTime;
  uniform vec2 uResolution;
  uniform vec2 uPointer; // normalized [0,1], y=0 bottom
  uniform float uPointerEnergy;
  uniform float uReveal; // 0 opening, 1 dissolved into mirror

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.02;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uResolution.x / max(1.0, uResolution.y);
    vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
    vec2 ptr = (uPointer - 0.5) * vec2(aspect, 1.0);

    float dPtr = length(p - ptr);
    float ripple = sin(dPtr * 22.0 - uTime * 2.6) * exp(-dPtr * 3.8) * (0.35 + uPointerEnergy * 0.65);

    vec2 q = vec2(
      fbm(p * 1.9 + vec2(uTime * 0.07, -uTime * 0.04) + ripple * 0.14),
      fbm(p * 1.9 + vec2(4.2, 1.7) + vec2(-uTime * 0.05, uTime * 0.06))
    );
    float field = fbm(p * 2.4 + q * 1.65 + uTime * 0.03);

    // Extremely subtle obsidian luminance modulation (#050505 base)
    vec3 base = vec3(0.0196, 0.0196, 0.0196); // #050505
    float veil = smoothstep(0.32, 0.92, field) * 0.075;
    float lensGlow = exp(-dPtr * 4.5) * (0.045 + uPointerEnergy * 0.06);
    float ring = smoothstep(0.012, 0.0, abs(dPtr - 0.14 - 0.03 * sin(uTime * 0.9))) * 0.03 * (0.4 + uPointerEnergy);

    // Delicate diagonal light memory crease
    float crease = exp(-pow(p.x * 0.6 + p.y * 0.9 + (q.x - 0.5) * 0.35, 2.0) * 18.0) * 0.028;

    vec3 ivory = vec3(0.945, 0.937, 0.906);
    vec3 col = base + ivory * (veil + lensGlow + ring + crease);

    // Procedural analog film grain
    float grain = (hash(uv * uResolution + fract(uTime * 19.7) * 200.0) - 0.5) * 0.038;
    col += grain;

    // Gentle vignette
    float vig = smoothstep(1.25, 0.25, length(p * vec2(0.85, 1.0)));
    col *= mix(0.65, 1.0, vig);

    // Fade out as particles carry typography into the live mirror
    float alpha = 1.0 - smoothstep(0.25, 0.95, uReveal);
    fragColor = vec4(max(col, vec3(0.0)), alpha);
  }
`;

/**
 * Main WebGL2 Temporal Mirror composite shader.
 * Directly samples the live high-res feed and the genuine historical DataArrayTexture
 * (with zero fake/simulated time layers).
 */
export const TEMPORAL_MIRROR_FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;

  in vec2 vUv;
  out vec4 fragColor;

  uniform sampler2D uLiveTex;
  uniform sampler2DArray uHistoryTex;
  uniform sampler2DArray uSegHistoryTex;
  uniform sampler2D uSculptureTex; // R=time offset [0..1], G=direction/energy

  uniform vec2 uResolution;
  uniform vec2 uSourceResolution;
  uniform float uTime;
  uniform int uLiveFlipY;
  uniform int uMirrorLive;
  uniform int uHistoryFilled;
  uniform int uHistoryCapacity;
  uniform int uHistoryNewestSlot;
  uniform float uHistoryMaxAgeSec;
  uniform float uEntryMix; // 0->1 reveal from obsidian into live mirror

  // Mode flags (0=tear, 1=stretch, 2=echo, 3=gravity, 4=sculpture, 5=freeze, 7=timerain)
  uniform int uMode;

  // TEAR TIME (ribbon SDF points in screen UV: x,y in [0,1], y=0 top)
  uniform int uTearCount;
  uniform vec2 uTearPoints[16];
  uniform float uTearStrength; // 0..1
  uniform float uTearWidth;
  uniform float uTearLayerA;
  uniform float uTearLayerB;
  uniform float uTearFrac;

  // STRETCH THE PAST (two-hand portal)
  uniform float uStretchStrength; // 0..1
  uniform vec2 uStretchCenter; // screen UV y=0 top
  uniform vec2 uStretchHalfSize;
  uniform float uStretchLayerA;
  uniform float uStretchLayerB;
  uniform float uStretchFrac;

  // MEET YOURSELF (ECHO)
  uniform float uEchoActive; // 0..1
  uniform float uEchoLayerA;
  uniform float uEchoLayerB;
  uniform float uEchoFrac;
  uniform float uEchoTrailLayerA;
  uniform float uEchoTrailLayerB;
  uniform float uEchoTrailFrac;
  uniform float uEchoOffsetX;
  uniform float uEchoMirror; // 0 or 1
  uniform vec2 uEchoPalmUV; // screen UV y=0 top
  uniform vec2 uLivePalmUV;
  uniform float uEchoHasPalm;
  uniform float uEchoHighFiveReady;
  uniform float uEchoImpact; // 0..1 decays after collision
  uniform vec2 uEchoImpactUV;
  uniform float uEchoImpactAge; // seconds since collision

  // GRAVITY COLLAPSE
  uniform vec2 uGravityCenter; // screen UV y=0 top
  uniform float uGravityCharge; // 0..1 buildup
  uniform float uGravityCollapse; // 0..1 singularity active

  // FREEZE fade
  uniform float uFreezeDim; // 0..1 dims live backdrop while 3D point cloud takes stage

  // Fingertip subtle reality disturbances (up to 10 fingertips, screen UV y=0 top)
  uniform int uTipCount;
  uniform vec2 uTips[10];
  uniform float uTipVelocity[10];

  // Pointer/hand influence for Time Rain
  uniform vec2 uPointerUV; // screen UV y=0 top
  uniform vec2 uPointerVel;

  // Optional restrained visual polish
  uniform float uGrainAmount;

  const vec3 OBSIDIAN = vec3(0.0196, 0.0196, 0.0196);
  const vec3 IVORY = vec3(0.945, 0.937, 0.906);
  const vec3 SIGNAL_RED = vec3(1.0, 0.208, 0.180);

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      v += a * noise(p);
      p *= 2.05;
      a *= 0.5;
    }
    return v;
  }

  // Aspect-cover UV mapping: maps viewport screenUV (0,0 top-left .. 1,1 bottom-right)
  // into source image UV (0,0 top-left .. 1,1 bottom-right) without stretching.
  vec2 coverUV(vec2 screenUV) {
    float viewAspect = uResolution.x / max(1.0, uResolution.y);
    float srcAspect = uSourceResolution.x / max(1.0, uSourceResolution.y);
    vec2 uv = screenUV - 0.5;
    if (viewAspect > srcAspect) {
      uv.y *= srcAspect / viewAspect;
    } else {
      uv.x *= viewAspect / srcAspect;
    }
    return clamp(uv + 0.5, vec2(0.0), vec2(1.0));
  }

  vec3 sampleLive(vec2 screenUV) {
    vec2 uv = coverUV(screenUV);
    if (uMirrorLive == 1) {
      uv.x = 1.0 - uv.x;
    }
    if (uLiveFlipY == 1) {
      uv.y = 1.0 - uv.y;
    }
    return texture(uLiveTex, uv).rgb;
  }

  // History texture is stored mirrored with row 0 = top (flipY = false)
  vec3 sampleHistoryLayers(vec2 screenUV, float layerA, float layerB, float frac) {
    if (uHistoryFilled <= 0) {
      return sampleLive(screenUV);
    }
    vec2 uv = coverUV(screenUV);
    vec3 a = texture(uHistoryTex, vec3(uv, layerA)).rgb;
    vec3 b = texture(uHistoryTex, vec3(uv, layerB)).rgb;
    return mix(a, b, frac);
  }

  // Sample by normalized historical age [0 = newest, 1 = oldest filled]
  vec3 sampleHistoryAgeNorm(vec2 screenUV, float ageNorm) {
    if (uHistoryFilled <= 1) {
      return sampleLive(screenUV);
    }
    float idx = clamp(ageNorm, 0.0, 1.0) * float(uHistoryFilled - 1);
    float i0 = floor(idx);
    float i1 = min(float(uHistoryFilled - 1), i0 + 1.0);
    float f = idx - i0;
    float cap = float(uHistoryCapacity);
    float slot0 = mod(float(uHistoryNewestSlot) - i0 + cap, cap);
    float slot1 = mod(float(uHistoryNewestSlot) - i1 + cap, cap);
    return sampleHistoryLayers(screenUV, slot0, slot1, f);
  }

  float sampleSegMask(vec2 screenUV, float layerA, float layerB, float frac) {
    if (uHistoryFilled <= 0) return 0.0;
    vec2 uv = coverUV(screenUV);
    float a = texture(uSegHistoryTex, vec3(uv, layerA)).r;
    float b = texture(uSegHistoryTex, vec3(uv, layerB)).r;
    return mix(a, b, frac);
  }

  // Editorial monochrome silver-halide grade with faint warmth in ivory highlights
  vec3 gradePresent(vec3 rgb) {
    float lum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    // Gentle S-curve
    float curved = smoothstep(0.03, 0.96, pow(max(lum, 0.0), 0.94));
    vec3 mono = mix(OBSIDIAN, IVORY, curved);
    // Retain just a whisper of natural skin/room color for intimacy
    vec3 tinted = mix(mono, rgb, 0.14);
    return mix(tinted, mono, 0.25);
  }

  vec3 gradePast(vec3 rgb) {
    float lum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    float curved = pow(max(lum, 0.0), 1.08);
    // Cooler silver-sepia archival tone so present and past are immediately legible
    vec3 coldSilver = mix(vec3(0.015, 0.016, 0.019), vec3(0.86, 0.85, 0.82), curved);
    return coldSilver;
  }

  float sdSegment(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a;
    vec2 ba = b - a;
    float h = clamp(dot(pa, ba) / max(0.00001, dot(ba, ba)), 0.0, 1.0);
    return length(pa - ba * h);
  }

  float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    // Work in consistent screenUV where (0,0) = top-left, (1,1) = bottom-right
    vec2 screenUV = vec2(vUv.x, 1.0 - vUv.y);
    float aspect = uResolution.x / max(1.0, uResolution.y);
    vec2 pAspect = vec2(screenUV.x * aspect, screenUV.y);

    // 1. Subtle fingertip reality disturbances (replaces visible skeletons)
    vec2 tipWarp = vec2(0.0);
    float tipGlow = 0.0;
    for (int i = 0; i < 10; i++) {
      if (i >= uTipCount) break;
      vec2 tAspect = vec2(uTips[i].x * aspect, uTips[i].y);
      vec2 diff = pAspect - tAspect;
      float d = length(diff);
      float vel = clamp(uTipVelocity[i], 0.0, 2.0);
      float ring = sin(d * 68.0 - uTime * 5.0) * exp(-d * 18.0);
      tipWarp += normalize(diff + 0.0001) * ring * (0.0018 + vel * 0.003);
      tipGlow += exp(-d * 34.0) * (0.055 + vel * 0.08);
    }

    // 2. Echo high-five spatial distortion wave (400ms shockwave)
    vec2 impactWarp = vec2(0.0);
    float impactRing = 0.0;
    if (uEchoImpact > 0.001) {
      vec2 impAspect = vec2(uEchoImpactUV.x * aspect, uEchoImpactUV.y);
      vec2 diff = pAspect - impAspect;
      float d = length(diff);
      float waveRadius = uEchoImpactAge * 1.45;
      float band = exp(-pow((d - waveRadius) * 16.0, 2.0));
      impactWarp = normalize(diff + 0.0001) * band * 0.042 * uEchoImpact;
      impactRing = band * uEchoImpact;
    }

    // 3. Gravity lensing around closed fist center
    vec2 gravWarp = vec2(0.0);
    float horizonMask = 0.0;
    float accretionGlow = 0.0;
    float gravStrength = max(uGravityCharge * 0.48, uGravityCollapse * 0.92);
    if (gravStrength > 0.005) {
      vec2 gc = vec2(uGravityCenter.x * aspect, uGravityCenter.y);
      vec2 d = pAspect - gc;
      float dist = length(d);
      float pullRadius = 0.45 * gravStrength + 0.14;
      float pull = exp(-dist / pullRadius) * gravStrength;
      // Swirl angular deflection
      vec2 tang = vec2(-d.y, d.x) / max(0.0001, dist);
      gravWarp = (d / max(0.0001, dist)) * pull * 0.16 + tang * pull * 0.075 * sin(uTime * 1.8 + dist * 10.0);
      horizonMask = smoothstep(0.055 + uGravityCollapse * 0.065, 0.018, dist) * gravStrength;
      accretionGlow = exp(-pow((dist - (0.09 + uGravityCollapse * 0.055)) * 18.0, 2.0)) * gravStrength;
    }

    vec2 baseUV = clamp(screenUV + tipWarp + impactWarp + gravWarp, vec2(0.0), vec2(1.0));
    vec3 liveCol = gradePresent(sampleLive(baseUV));

    vec3 outCol = liveCol;

    // Subtle chromatic dispersion near high-energy edges
    float chromaOffset = 0.0;

    // ------------------------------------------------------------
    // INTERACTION A — TEAR TIME (organic luminous SDF rupture)
    // ------------------------------------------------------------
    if (uTearStrength > 0.005 && uTearCount > 0) {
      float dMin = 10.0;
      for (int i = 0; i < 15; i++) {
        if (i >= uTearCount - 1) break;
        vec2 a = vec2(uTearPoints[i].x * aspect, uTearPoints[i].y);
        vec2 b = vec2(uTearPoints[i + 1].x * aspect, uTearPoints[i + 1].y);
        dMin = min(dMin, sdSegment(pAspect, a, b));
      }
      if (uTearCount == 1) {
        vec2 a = vec2(uTearPoints[0].x * aspect, uTearPoints[0].y);
        dMin = length(pAspect - a);
      }

      // Organic turbulence + micro-fragment displacement along tear edge
      float turb = fbm(pAspect * 12.0 + vec2(uTime * 0.45, -uTime * 0.35)) - 0.5;
      float fine = fbm(pAspect * 34.0 + vec2(-uTime * 0.9, uTime * 0.5)) - 0.5;
      float width = uTearWidth * uTearStrength * (0.85 + 0.3 * sin(uTime * 2.1 + pAspect.y * 8.0));
      float sdf = dMin - width + turb * (0.068 * uTearStrength) + fine * (0.022 * uTearStrength);

      // Inside rupture = genuine historical frame
      float inside = smoothstep(0.008, -0.008, sdf);
      float edgeBand = exp(-pow(sdf * 52.0, 2.0)) * uTearStrength;
      float refraction = smoothstep(0.09, 0.0, abs(sdf)) * sign(sdf);

      vec2 refrUV = clamp(baseUV + vec2(turb, fine) * 0.045 * refraction * uTearStrength, vec2(0.0), vec2(1.0));
      vec2 pastSplit = vec2(0.0045 * edgeBand, 0.0);
      vec3 pastR = gradePast(sampleHistoryLayers(refrUV + pastSplit, uTearLayerA, uTearLayerB, uTearFrac));
      vec3 pastG = gradePast(sampleHistoryLayers(refrUV, uTearLayerA, uTearLayerB, uTearFrac));
      vec3 pastB = gradePast(sampleHistoryLayers(refrUV - pastSplit, uTearLayerA, uTearLayerB, uTearFrac));
      vec3 pastCol = vec3(pastR.r, pastG.g, pastB.b);

      // Subtle inner archival border darkening for physical depth
      float innerShade = smoothstep(-0.045, 0.0, sdf) * inside * 0.25;
      pastCol *= (1.0 - innerShade);

      // Fragmented displaced pixels near the tear seam
      float fragMask = smoothstep(0.024, 0.0, abs(sdf)) * step(0.68, hash(floor(pAspect * 140.0) + floor(uTime * 12.0)));
      vec3 presentEdge = gradePresent(sampleLive(clamp(baseUV + vec2(turb * 0.04, fine * 0.03), vec2(0.0), vec2(1.0))));

      outCol = mix(outCol, presentEdge, fragMask * 0.65 * uTearStrength);
      outCol = mix(outCol, pastCol, inside);
      // Thin luminous warm-ivory rim light
      outCol += IVORY * edgeBand * 0.88;
      chromaOffset += edgeBand * 0.003;
    }

    // ------------------------------------------------------------
    // INTERACTION B — STRETCH THE PAST (two-hand temporal portal)
    // ------------------------------------------------------------
    if (uStretchStrength > 0.005) {
      vec2 cA = vec2(uStretchCenter.x * aspect, uStretchCenter.y);
      vec2 halfA = vec2(uStretchHalfSize.x * aspect, uStretchHalfSize.y);
      float turb = (fbm(pAspect * 9.0 + uTime * 0.3) - 0.5) * 0.018 * uStretchStrength;
      float dBox = sdRoundedBox(pAspect - cA, halfA, 0.018) + turb;
      float inPortal = smoothstep(0.008, -0.008, dBox) * uStretchStrength;
      float rim = exp(-pow(dBox * 68.0, 2.0)) * uStretchStrength;

      vec2 pUv = clamp(baseUV + vec2(0.004 * rim, 0.0), vec2(0.0), vec2(1.0));
      vec3 stretchR = gradePast(sampleHistoryLayers(pUv, uStretchLayerA, uStretchLayerB, uStretchFrac));
      vec3 stretchB = gradePast(sampleHistoryLayers(clamp(baseUV - vec2(0.004 * rim, 0.0), vec2(0.0), vec2(1.0)), uStretchLayerA, uStretchLayerB, uStretchFrac));
      vec3 stretchCol = vec3(stretchR.r, mix(stretchR.g, stretchB.g, 0.5), stretchB.b);

      // Subtle micro-frame border glow
      outCol = mix(outCol, stretchCol, inPortal);
      outCol += IVORY * rim * 0.72;
    }

    // ------------------------------------------------------------
    // INTERACTION C — MEET YOURSELF (volumetric delayed silhouette)
    // ------------------------------------------------------------
    if (uEchoActive > 0.005) {
      vec2 eUV = screenUV;
      eUV.x -= uEchoOffsetX;
      if (uEchoMirror > 0.5) {
        eUV.x = 1.0 - eUV.x;
      }
      eUV = clamp(eUV + impactWarp * 0.5, vec2(0.0), vec2(1.0));

      vec3 echoRGB = sampleHistoryLayers(eUV, uEchoLayerA, uEchoLayerB, uEchoFrac);
      float echoMask = sampleSegMask(eUV, uEchoLayerA, uEchoLayerB, uEchoFrac);
      float maskSoft = smoothstep(0.18, 0.62, echoMask);

      // Edge-luminance rim via neighboring mask gradient
      float dx = 0.006;
      float dy = 0.008;
      float mL = sampleSegMask(eUV - vec2(dx, 0.0), uEchoLayerA, uEchoLayerB, uEchoFrac);
      float mR = sampleSegMask(eUV + vec2(dx, 0.0), uEchoLayerA, uEchoLayerB, uEchoFrac);
      float mU = sampleSegMask(eUV - vec2(0.0, dy), uEchoLayerA, uEchoLayerB, uEchoFrac);
      float mD = sampleSegMask(eUV + vec2(0.0, dy), uEchoLayerA, uEchoLayerB, uEchoFrac);
      float grad = length(vec2(mR - mL, mD - mU));
      float rimEcho = smoothstep(0.04, 0.28, grad);

      // Secondary trailing ghost silhouette
      float trailMask = smoothstep(0.22, 0.68, sampleSegMask(eUV + vec2(0.015, 0.0), uEchoTrailLayerA, uEchoTrailLayerB, uEchoTrailFrac));
      outCol = mix(outCol, IVORY * 0.45, trailMask * 0.16 * uEchoActive);

      float eLum = dot(echoRGB, vec3(0.2126, 0.7152, 0.0722));
      vec3 echoCol = mix(vec3(0.18, 0.19, 0.21), IVORY, smoothstep(0.08, 0.92, eLum));

      // Translucent volumetric feel with crisp rim
      outCol = mix(outCol, echoCol, maskSoft * 0.62 * uEchoActive);
      outCol += IVORY * rimEcho * 0.78 * uEchoActive;

      // Subtle alignment cue for the high-five palm intersection (minimal scientific reticle)
      if (uEchoHasPalm > 0.5) {
        vec2 epA = vec2(uEchoPalmUV.x * aspect, uEchoPalmUV.y);
        float dEp = length(pAspect - epA);
        float targetRing = exp(-pow((dEp - (0.042 + 0.008 * sin(uTime * 4.0))) * 95.0, 2.0));
        float dotCenter = smoothstep(0.008, 0.003, dEp);
        vec3 cueCol = uEchoHighFiveReady > 0.5 ? SIGNAL_RED : IVORY;
        outCol += cueCol * (targetRing * 0.72 + dotCenter * 0.85) * uEchoActive;
      }
      if (uEchoImpact > 0.001) {
        vec2 impA = vec2(uEchoImpactUV.x * aspect, uEchoImpactUV.y);
        float dImp = length(pAspect - impA);
        float flash = exp(-dImp * 5.0) * pow(uEchoImpact, 1.4);
        outCol += mix(IVORY, SIGNAL_RED, 0.12) * flash * 1.1;
      }
    }

    // ------------------------------------------------------------
    // INTERACTION E — TEMPORAL SCULPTURE (velocity time-slice field)
    // ------------------------------------------------------------
    if (uMode == 4) {
      vec2 sc = texture(uSculptureTex, screenUV).rg;
      float ageNorm = clamp(sc.r, 0.0, 1.0);
      float energy = clamp(sc.g, 0.0, 1.0);
      if (ageNorm > 0.005 || energy > 0.005) {
        // Long-exposure vertical slit layering blended seamlessly with real historical frames
        float quantized = floor(screenUV.x * 160.0) / 160.0;
        float sliceAge = clamp(ageNorm + (hash(vec2(quantized, 1.7)) - 0.5) * 0.1 * energy, 0.0, 1.0);
        vec3 sliced = gradePast(sampleHistoryAgeNorm(baseUV, sliceAge));
        outCol = mix(outCol, sliced, smoothstep(0.01, 0.25, ageNorm));
        outCol += IVORY * energy * 0.12 * smoothstep(0.08, 0.9, ageNorm);
      }
    }

    // ------------------------------------------------------------
    // SECRET MODE — TIME RAIN (thousands of falling historical strips)
    // ------------------------------------------------------------
    if (uMode == 7) {
      float numCols = 148.0;
      float colId = floor(screenUV.x * numCols);
      float colLocalX = fract(screenUV.x * numCols);
      float seed = hash(vec2(colId, 13.37));
      float speed = 0.08 + seed * 0.34;
      float phase = fract(screenUV.y - uTime * speed + seed * 9.1);
      float dropLen = 0.18 + hash(vec2(colId, 4.9)) * 0.48;
      float inStrip = smoothstep(0.0, 0.08, phase) * smoothstep(dropLen + 0.06, dropLen - 0.08, phase);

      // Bend falling time around pointer/hand
      vec2 dPtr = screenUV - uPointerUV;
      float ptrInfluence = exp(-dot(dPtr, dPtr) * 18.0);
      float ageNorm = clamp(seed * 0.85 + phase * 0.25 + ptrInfluence * 0.35, 0.0, 1.0);

      vec2 stripUV = clamp(vec2(screenUV.x + dPtr.x * ptrInfluence * 0.04, screenUV.y + uPointerVel.y * ptrInfluence * 0.04), vec2(0.0), vec2(1.0));
      vec3 rainCol = gradePast(sampleHistoryAgeNorm(stripUV, ageNorm));
      float gapMask = smoothstep(0.06, 0.16, colLocalX) * smoothstep(0.94, 0.84, colLocalX);
      float headGlow = exp(-pow((phase - 0.04) * 32.0, 2.0)) * 0.55;

      outCol = mix(OBSIDIAN * 1.15 + liveCol * 0.2, rainCol, inStrip * gapMask * 0.94);
      outCol += IVORY * headGlow * gapMask * 0.42;
    }

    // Apply Gravity Collapse singularity blackout & accretion ring
    if (gravStrength > 0.005) {
      outCol += IVORY * accretionGlow * 0.42;
      outCol = mix(outCol, OBSIDIAN, horizonMask * 0.98);
      outCol *= mix(1.0, 0.24, uGravityCollapse);
    }

    // Dim live backdrop during Freeze Reality 3D point cloud
    if (uFreezeDim > 0.005) {
      outCol = mix(outCol, OBSIDIAN, uFreezeDim * 0.88);
    }

    // Apply subtle impact displacement ring & fingertip caustic glow
    outCol += IVORY * (impactRing * 0.38 + tipGlow * 0.65);

    // Subtle analog film grain & restrained vignette
    float grain = (hash(screenUV * uResolution + fract(uTime * 23.1) * 170.0) - 0.5) * uGrainAmount;
    outCol += grain;
    float vig = smoothstep(1.2, 0.25, length((screenUV - 0.5) * vec2(1.15, 1.0)));
    outCol *= mix(0.62, 1.0, vig);

    // Subtle red edge whisper strictly during active high-five impact
    if (uEchoImpact > 0.02) {
      float edgeV = smoothstep(0.42, 0.86, length(screenUV - 0.5));
      outCol = mix(outCol, SIGNAL_RED * 0.6, edgeV * uEchoImpact * 0.14);
    }

    // Smooth entry reveal from #050505 obsidian
    outCol = mix(OBSIDIAN, outCol, clamp(uEntryMix, 0.0, 1.0));
    fragColor = vec4(clamp(outCol, vec3(0.0), vec3(1.0)), 1.0);
  }
`;
