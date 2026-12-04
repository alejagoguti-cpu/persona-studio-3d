import * as THREE from 'three';

const HUMAN_HEIGHT = 1.75; // meters

/**
 * Builds a volumetric, double-sided 3D SkinnedMesh from processed photo textures & thickness field,
 * complete with a 15-bone human skeleton and smooth anatomical skinning weights.
 */
export function buildRiggedHumanFromPhoto(processed, options = {}) {
  const {
    bodyDepth = 0.24,
    normalStrength = 0.85,
    sheenStrength = 0.45,
    roughnessBias = 0.78,
  } = options;

  const height = HUMAN_HEIGHT;
  const width = Math.max(0.45, Math.min(1.35, height * processed.aspect));

  const segX = 56;
  const segY = 96;

  const { geometry, bones } = createVolumetricSkinnedGeometry(
    processed,
    width,
    height,
    segX,
    segY,
    bodyDepth
  );

  // Photorealistic PBR material: solid opaque, subtle warm cloth sheen, vertex-baked 3D form AO
  const material = new THREE.MeshPhysicalMaterial({
    map: processed.diffuseTex,
    normalMap: processed.normalTex,
    normalScale: new THREE.Vector2(normalStrength, normalStrength),
    roughnessMap: processed.roughnessTex,
    roughness: roughnessBias,
    metalness: 0.0,
    sheen: sheenStrength,
    sheenRoughness: 0.8,
    sheenColor: new THREE.Color(0xc8bfb5),
    vertexColors: true,
    transparent: false,
    alphaTest: 0.52,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.name = 'PhotoHuman3D';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const skeleton = new THREE.Skeleton(bones);
  mesh.add(bones[0]); // root Hips bone
  mesh.bind(skeleton);

  // Optional skeleton visualizer
  const skeletonHelper = new THREE.SkeletonHelper(mesh);
  skeletonHelper.visible = false;

  const group = new THREE.Group();
  group.name = 'PhotoHumanGroup';
  group.add(mesh);
  group.add(skeletonHelper);

  // Store rest positions/rotations for clean animation blending
  const restPos = bones.map((b) => b.position.clone());

  const animator = createProceduralAnimator(bones, restPos);

  return {
    group,
    mesh,
    material,
    skeleton,
    skeletonHelper,
    bones,
    animator,
    dispose() {
      geometry.dispose();
      material.dispose();
      processed.diffuseTex.dispose();
      processed.normalTex.dispose();
      processed.roughnessTex.dispose();
    },
  };
}

function createVolumetricSkinnedGeometry(processed, width, height, segX, segY, bodyDepth) {
  const { width: pw, height: ph, alphaField, thicknessField } = processed;

  const cols = segX + 1;
  const rows = segY + 1;
  const planeVerts = cols * rows;
  const totalVerts = planeVerts * 2; // Front shell + Back shell

  const positions = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const skinIndices = new Uint16Array(totalVerts * 4);
  const skinWeights = new Float32Array(totalVerts * 4);

  // Build 15-bone human skeleton in bind pose
  const bones = createHumanSkeleton(width, height);
  // Precompute world-space rest positions of bones for skinning
  bones[0].updateMatrixWorld(true);
  const boneWorldPos = bones.map((b) => {
    const v = new THREE.Vector3();
    b.getWorldPosition(v);
    return v;
  });

  // Helper to sample alpha & thickness bilinearly
  const sampleField = (field, u, v) => {
    const px = Math.max(0, Math.min(pw - 1, u * (pw - 1)));
    const py = Math.max(0, Math.min(ph - 1, (1 - v) * (ph - 1)));
    const x0 = Math.floor(px), y0 = Math.floor(py);
    const x1 = Math.min(pw - 1, x0 + 1), y1 = Math.min(ph - 1, y0 + 1);
    const fx = px - x0, fy = py - y0;
    const v00 = field[y0 * pw + x0];
    const v10 = field[y0 * pw + x1];
    const v01 = field[y1 * pw + x0];
    const v11 = field[y1 * pw + x1];
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  };

  // Fill vertices for Front (side=0) and Back (side=1)
  for (let iy = 0; iy < rows; iy++) {
    const v = iy / segY; // 0 = feet, 1 = top of head
    const y = v * height;

    // Anatomical depth profile: torso & head fuller, ankles slimmer
    const anatDepth =
      v > 0.84 ? 0.88 :
      v > 0.52 ? 1.0 :
      v > 0.25 ? 0.78 :
      0.55;

    for (let ix = 0; ix < cols; ix++) {
      const u = ix / segX;
      const x = (u - 0.5) * width;
      const thick = sampleField(thicknessField, u, v);
      const zHalf = thick * (bodyDepth * 0.5) * anatDepth;

      const weights = computeAnatomicalWeights(x, y, width, height, boneWorldPos);

      // Front vertex with subtle edge AO so silhouette curves naturally instead of glowing
      const fi = iy * cols + ix;
      const frontAO = 0.84 + 0.16 * thick;
      positions[fi * 3] = x;
      positions[fi * 3 + 1] = y;
      positions[fi * 3 + 2] = zHalf;
      colors[fi * 3] = frontAO;
      colors[fi * 3 + 1] = frontAO;
      colors[fi * 3 + 2] = frontAO;
      uvs[fi * 2] = u;
      uvs[fi * 2 + 1] = v;

      // Back vertex with deeper shadow shading for solid 3D volume
      const bi = planeVerts + fi;
      const backAO = 0.64 + 0.14 * thick;
      positions[bi * 3] = x;
      positions[bi * 3 + 1] = y;
      positions[bi * 3 + 2] = -zHalf;
      colors[bi * 3] = backAO;
      colors[bi * 3 + 1] = backAO;
      colors[bi * 3 + 2] = backAO;
      uvs[bi * 2] = u;
      uvs[bi * 2 + 1] = v;

      for (let k = 0; k < 4; k++) {
        skinIndices[fi * 4 + k] = weights.idx[k];
        skinWeights[fi * 4 + k] = weights.w[k];
        skinIndices[bi * 4 + k] = weights.idx[k];
        skinWeights[bi * 4 + k] = weights.w[k];
      }
    }
  }

  // Build triangles only for foreground quads (clean human silhouette!)
  const indices = [];
  const isCellSolid = new Uint8Array(segX * segY);

  for (let iy = 0; iy < segY; iy++) {
    const v = (iy + 0.5) / segY;
    for (let ix = 0; ix < segX; ix++) {
      const u = (ix + 0.5) / segX;
      // Prevent quads in the lower body from straddling the midline between left & right legs
      const u0 = ix / segX;
      const u1 = (ix + 1) / segX;
      if (v < 0.44 && u0 < 0.5 && u1 > 0.5) continue;

      const a = sampleField(alphaField, u, v);
      if (a > 0.28) {
        isCellSolid[iy * segX + ix] = 1;
        const a00 = iy * cols + ix;
        const a10 = a00 + 1;
        const a01 = a00 + cols;
        const a11 = a01 + 1;

        // Front face (CCW facing +Z)
        indices.push(a00, a10, a11, a00, a11, a01);

        // Back face (CCW facing -Z)
        const b00 = planeVerts + a00;
        const b10 = planeVerts + a10;
        const b01 = planeVerts + a01;
        const b11 = planeVerts + a11;
        indices.push(b00, b11, b10, b00, b01, b11);
      }
    }
  }

  // Stitch silhouette boundary edges between front and back shells so there are no open gaps from side angles
  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      if (!isCellSolid[iy * segX + ix]) continue;
      const a00 = iy * cols + ix;
      const a10 = a00 + 1;
      const a01 = a00 + cols;
      const a11 = a01 + 1;

      const stitchEdge = (f0, f1) => {
        const b0 = planeVerts + f0;
        const b1 = planeVerts + f1;
        indices.push(f0, b0, b1, f0, b1, f1);
      };

      if (ix === 0 || !isCellSolid[iy * segX + (ix - 1)]) stitchEdge(a01, a00);
      if (ix === segX - 1 || !isCellSolid[iy * segX + (ix + 1)]) stitchEdge(a10, a11);
      if (iy === 0 || !isCellSolid[(iy - 1) * segX + ix]) stitchEdge(a00, a10);
      if (iy === segY - 1 || !isCellSolid[(iy + 1) * segX + ix]) stitchEdge(a11, a01);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  return { geometry, bones };
}

function createHumanSkeleton(w, h) {
  const mk = (name, x, y, z = 0) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    return b;
  };

  const hips = mk('Hips', 0, h * 0.50);
  const spine = mk('Spine', 0, h * 0.12);
  const chest = mk('Chest', 0, h * 0.13);
  const neck = mk('Neck', 0, h * 0.09);
  const head = mk('Head', 0, h * 0.07);

  hips.add(spine);
  spine.add(chest);
  chest.add(neck);
  neck.add(head);

  // Arms attached to Chest
  const lUpperArm = mk('LeftUpperArm', -w * 0.21, h * 0.03);
  const lForearm = mk('LeftForearm', -w * 0.11, -h * 0.14);
  chest.add(lUpperArm);
  lUpperArm.add(lForearm);

  const rUpperArm = mk('RightUpperArm', w * 0.21, h * 0.03);
  const rForearm = mk('RightForearm', w * 0.11, -h * 0.14);
  chest.add(rUpperArm);
  rUpperArm.add(rForearm);

  // Legs attached to Hips
  const lThigh = mk('LeftThigh', -w * 0.13, -h * 0.02);
  const lShin = mk('LeftShin', -w * 0.01, -h * 0.23);
  const lFoot = mk('LeftFoot', 0, -h * 0.20);
  hips.add(lThigh);
  lThigh.add(lShin);
  lShin.add(lFoot);

  const rThigh = mk('RightThigh', w * 0.13, -h * 0.02);
  const rShin = mk('RightShin', w * 0.01, -h * 0.23);
  const rFoot = mk('RightFoot', 0, -h * 0.20);
  hips.add(rThigh);
  rThigh.add(rShin);
  rShin.add(rFoot);

  return [
    hips,       // 0
    spine,      // 1
    chest,      // 2
    neck,       // 3
    head,       // 4
    lUpperArm,  // 5
    lForearm,   // 6
    rUpperArm,  // 7
    rForearm,   // 8
    lThigh,     // 9
    lShin,      // 10
    lFoot,      // 11
    rThigh,     // 12
    rShin,      // 13
    rFoot,      // 14
  ];
}

/**
 * Region-aware smooth anatomical skin weights so limbs move cleanly without tearing across the midline.
 */
function computeAnatomicalWeights(x, y, w, h, bp) {
  const vn = y / h;
  const xn = x / (w * 0.5); // -1..+1

  const candidates = [];

  const add = (boneIdx, weight) => {
    if (weight > 0.001) candidates.push([boneIdx, weight]);
  };

  if (vn < 0.49) {
    // Lower body: separate Left (x < 0) and Right (x >= 0) legs cleanly
    const isLeft = x < 0;
    const thighIdx = isLeft ? 9 : 12;
    const shinIdx = isLeft ? 10 : 13;
    const footIdx = isLeft ? 11 : 14;

    // Smooth blend near crotch/pelvis
    const hipBlend = smoothstep(0.42, 0.50, vn);
    const thighW = (1 - hipBlend) * smoothstep(0.20, 0.34, vn);
    const shinW = (1 - smoothstep(0.24, 0.38, vn)) * smoothstep(0.05, 0.14, vn);
    const footW = 1 - smoothstep(0.06, 0.15, vn);

    add(0, hipBlend);
    add(thighIdx, thighW);
    add(shinIdx, shinW);
    add(footIdx, footW);
  } else if (vn > 0.82) {
    // Neck & Head
    const headW = smoothstep(0.84, 0.90, vn);
    const neckW = (1 - headW) * smoothstep(0.80, 0.86, vn);
    const chestW = 1 - smoothstep(0.81, 0.86, vn);
    add(4, headW);
    add(3, neckW);
    add(2, chestW);
  } else {
    // Upper body: Torso vs Arms
    const armMask = smoothstep(0.32, 0.56, Math.abs(xn)) * smoothstep(0.48, 0.56, vn);
    const torsoMask = 1 - armMask;

    // Torso vertical blend: Hips (0) -> Spine (1) -> Chest (2) -> Neck (3)
    const wHips = Math.max(0, 1 - Math.abs(vn - 0.50) / 0.14) * torsoMask;
    const wSpine = Math.max(0, 1 - Math.abs(vn - 0.62) / 0.15) * torsoMask;
    const wChest = Math.max(0, 1 - Math.abs(vn - 0.75) / 0.14) * torsoMask;
    const wNeck = smoothstep(0.78, 0.84, vn) * torsoMask;

    add(0, wHips);
    add(1, wSpine);
    add(2, wChest);
    add(3, wNeck);

    if (armMask > 0.001) {
      const isLeft = x < 0;
      const upperIdx = isLeft ? 5 : 7;
      const foreIdx = isLeft ? 6 : 8;
      const foreBlend = 1 - smoothstep(0.58, 0.70, vn);
      add(upperIdx, armMask * (1 - foreBlend));
      add(foreIdx, armMask * foreBlend);
    }
  }

  // Fallback to nearest bone if nothing matched
  if (candidates.length === 0) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < bp.length; i++) {
      const d = (x - bp[i].x) ** 2 + (y - bp[i].y) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    candidates.push([best, 1]);
  }

  // Sort top 4 and normalize
  candidates.sort((a, b) => b[1] - a[1]);
  const idx = [0, 0, 0, 0];
  const ww = [0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < Math.min(4, candidates.length); i++) {
    idx[i] = candidates[i][0];
    ww[i] = candidates[i][1];
    sum += ww[i];
  }
  if (sum > 0) {
    for (let i = 0; i < 4; i++) ww[i] /= sum;
  } else {
    ww[0] = 1;
  }

  return { idx, w: ww };
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Physically-weighted procedural skeletal action engine with smooth pose crossfading.
 */
function createProceduralAnimator(bones, restPos) {
  let action = 'idle';
  let time = 0;
  let speed = 1.0;
  let intensity = 1.0;
  let playing = true;

  // Current smoothed Euler targets per bone
  const currentRot = bones.map(() => new THREE.Euler(0, 0, 0));
  const currentHipOffset = new THREE.Vector3(0, 0, 0);

  return {
    setAction(nextAction) {
      action = nextAction;
    },
    setSpeed(s) { speed = s; },
    setIntensity(v) { intensity = v; },
    setPlaying(p) { playing = p; },
    isPlaying() { return playing; },
    getAction() { return action; },

    update(dt) {
      if (playing) {
        time += dt * speed;
      }

      const t = time;
      const amp = intensity;
      const targetRot = bones.map(() => new THREE.Euler(0, 0, 0));
      const targetHip = new THREE.Vector3(0, 0, 0);

      if (action === 'idle') {
        const breath = Math.sin(t * 1.9);
        const sway = Math.sin(t * 0.85);
        targetHip.set(sway * 0.018 * amp, breath * 0.008 * amp, 0);
        targetRot[0].set(0, sway * 0.04 * amp, -sway * 0.015 * amp);
        targetRot[1].set(breath * 0.025 * amp, -sway * 0.02 * amp, sway * 0.015 * amp);
        targetRot[2].set(breath * 0.03 * amp, Math.sin(t * 0.5) * 0.04 * amp, 0);
        targetRot[4].set(Math.sin(t * 0.7) * 0.04 * amp, Math.sin(t * 0.45) * 0.10 * amp, Math.sin(t * 0.6) * 0.03 * amp);
        targetRot[5].set(0.03 * amp, 0, (0.04 + breath * 0.025) * amp);
        targetRot[7].set(0.03 * amp, 0, (-0.04 - breath * 0.025) * amp);
      } else if (action === 'walk') {
        const w = t * 5.2;
        const s = Math.sin(w);
        const c = Math.cos(w);
        const bounce = Math.abs(Math.sin(w)) * 0.035 * amp;

        targetHip.set(c * 0.025 * amp, bounce - 0.015 * amp, 0);
        targetRot[0].set(0.04 * amp, s * 0.10 * amp, c * 0.035 * amp);
        targetRot[1].set(0.03 * amp, -s * 0.08 * amp, -c * 0.025 * amp);
        targetRot[2].set(0.02 * amp, -s * 0.09 * amp, 0);
        targetRot[4].set(-0.03 * amp, s * 0.04 * amp, 0);

        // Counter-swinging arms
        targetRot[5].set(-s * 0.34 * amp, 0, 0.05 * amp);
        targetRot[6].set(-Math.max(0, -s) * 0.25 * amp - 0.08 * amp, 0, 0);
        targetRot[7].set(s * 0.34 * amp, 0, -0.05 * amp);
        targetRot[8].set(-Math.max(0, s) * 0.25 * amp - 0.08 * amp, 0, 0);

        // Legs stride + knee bend
        targetRot[9].set(s * 0.38 * amp, 0, 0);
        targetRot[10].set(Math.max(0, -c) * 0.42 * amp, 0, 0);
        targetRot[11].set(-s * 0.14 * amp, 0, 0);

        targetRot[12].set(-s * 0.38 * amp, 0, 0);
        targetRot[13].set(Math.max(0, c) * 0.42 * amp, 0, 0);
        targetRot[14].set(s * 0.14 * amp, 0, 0);
      } else if (action === 'dance') {
        const beat = t * 6.4;
        const groove = Math.sin(beat);
        const half = Math.sin(beat * 0.5);
        const bounce = Math.abs(Math.cos(beat)) * 0.055 * amp;

        targetHip.set(half * 0.065 * amp, -bounce, 0);
        targetRot[0].set(0.05 * amp, half * 0.22 * amp, half * 0.08 * amp);
        targetRot[1].set(groove * 0.06 * amp, -half * 0.14 * amp, -half * 0.07 * amp);
        targetRot[2].set(-groove * 0.05 * amp, half * 0.18 * amp, groove * 0.06 * amp);
        targetRot[4].set(groove * 0.10 * amp, -half * 0.12 * amp, half * 0.08 * amp);

        // Rhythmic arms
        targetRot[5].set(-0.35 * amp + groove * 0.25 * amp, 0, (0.35 + half * 0.28) * amp);
        targetRot[6].set(-0.45 * amp - groove * 0.22 * amp, 0, 0.18 * amp);
        targetRot[7].set(-0.35 * amp - groove * 0.25 * amp, 0, (-0.35 + half * 0.28) * amp);
        targetRot[8].set(-0.45 * amp + groove * 0.22 * amp, 0, -0.18 * amp);

        // Knee bounce
        targetRot[9].set(-bounce * 3.8, 0, half * 0.06 * amp);
        targetRot[10].set(bounce * 6.8, 0, 0);
        targetRot[12].set(-bounce * 3.8, 0, half * 0.06 * amp);
        targetRot[13].set(bounce * 6.8, 0, 0);
      } else if (action === 'wave') {
        const w = t * 5.8;
        const sway = Math.sin(t * 1.4);
        targetHip.set(sway * 0.02 * amp, Math.sin(t * 2.0) * 0.008 * amp, 0);
        targetRot[1].set(0, -0.06 * amp, -0.05 * amp);
        targetRot[2].set(-0.04 * amp, -0.08 * amp, -0.04 * amp);
        targetRot[4].set(-0.04 * amp, 0.08 * amp, 0.06 * amp);

        // Left arm relaxed
        targetRot[5].set(0.05 * amp, 0, 0.08 * amp);
        // Right arm raised & waving
        targetRot[7].set(-0.30 * amp, 0, (-0.95 + Math.sin(w) * 0.14) * amp);
        targetRot[8].set(-0.20 * amp, 0, (-0.35 + Math.sin(w - 0.5) * 0.34) * amp);
      } else if (action === 'present') {
        const g = Math.sin(t * 2.4);
        const g2 = Math.cos(t * 1.7);
        targetHip.set(g2 * 0.02 * amp, Math.sin(t * 1.8) * 0.008 * amp, 0);
        targetRot[1].set(0.03 * amp, g2 * 0.08 * amp, 0);
        targetRot[2].set(0.02 * amp, g2 * 0.10 * amp, g * 0.03 * amp);
        targetRot[4].set(Math.sin(t * 2.1) * 0.06 * amp, g2 * 0.14 * amp, g * 0.04 * amp);

        // Conversational presenting gestures
        targetRot[5].set((-0.28 + g * 0.16) * amp, 0, (0.18 + g2 * 0.12) * amp);
        targetRot[6].set((-0.38 - g * 0.14) * amp, 0, 0.10 * amp);
        targetRot[7].set((-0.32 - g * 0.18) * amp, 0, (-0.22 + g2 * 0.12) * amp);
        targetRot[8].set((-0.42 + g * 0.16) * amp, 0, -0.10 * amp);
      } else if (action === 'jog') {
        const w = t * 8.2;
        const s = Math.sin(w);
        const c = Math.cos(w);
        const bounce = Math.abs(Math.sin(w)) * 0.065 * amp;

        targetHip.set(c * 0.025 * amp, bounce - 0.02 * amp, 0);
        targetRot[0].set(0.10 * amp, s * 0.14 * amp, c * 0.04 * amp);
        targetRot[1].set(0.08 * amp, -s * 0.12 * amp, 0);
        targetRot[2].set(0.06 * amp, -s * 0.14 * amp, 0);
        targetRot[4].set(-0.12 * amp, 0, 0);

        // Bent pumping arms
        targetRot[5].set(-s * 0.55 * amp, 0, 0.08 * amp);
        targetRot[6].set(-0.65 * amp, 0, 0);
        targetRot[7].set(s * 0.55 * amp, 0, -0.08 * amp);
        targetRot[8].set(-0.65 * amp, 0, 0);

        // Energetic legs
        targetRot[9].set(s * 0.52 * amp, 0, 0);
        targetRot[10].set(Math.max(0, -c) * 0.70 * amp + 0.12 * amp, 0, 0);
        targetRot[12].set(-s * 0.52 * amp, 0, 0);
        targetRot[13].set(Math.max(0, c) * 0.70 * amp + 0.12 * amp, 0, 0);
      }

      // Smooth exponential damping for natural crossfade between actions
      const lerpFactor = 1 - Math.exp(-Math.min(dt, 0.1) * 10);
      currentHipOffset.lerp(targetHip, lerpFactor);
      bones[0].position.copy(restPos[0]).add(currentHipOffset);

      for (let i = 0; i < bones.length; i++) {
        currentRot[i].x += (targetRot[i].x - currentRot[i].x) * lerpFactor;
        currentRot[i].y += (targetRot[i].y - currentRot[i].y) * lerpFactor;
        currentRot[i].z += (targetRot[i].z - currentRot[i].z) * lerpFactor;
        bones[i].rotation.copy(currentRot[i]);
      }
    },
  };
}
