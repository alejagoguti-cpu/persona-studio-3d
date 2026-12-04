import * as THREE from 'three';

const HUMAN_HEIGHT = 1.75; // meters

/**
 * Builds a volumetric, solid 3D SkinnedMesh from processed photo textures & thickness field,
 * complete with a 19-bone articulated human skeleton (clavicles, elbows, wrists, knees, ankles)
 * and capsule-based anatomical skinning so limbs bend cleanly at real joints.
 */
export function buildRiggedHumanFromPhoto(processed, options = {}) {
  const {
    bodyDepth = 0.24,
    normalStrength = 0.75,
    sheenStrength = 0.12,
    roughnessBias = 0.85,
  } = options;

  const height = HUMAN_HEIGHT;
  const width = Math.max(0.45, Math.min(1.35, height * processed.aspect));

  const segX = 64;
  const segY = 104;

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

  const skeletonHelper = new THREE.SkeletonHelper(mesh);
  skeletonHelper.visible = false;

  const group = new THREE.Group();
  group.name = 'PhotoHumanGroup';
  group.add(mesh);
  group.add(skeletonHelper);

  const restPos = bones.map((b) => b.position.clone());
  const animator = createArticulatedAnimator(bones, restPos);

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

/**
 * Estimates torso/arm/leg horizontal boundaries from the actual silhouette so joints
 * match the uploaded person's real proportions instead of generic guesses.
 */
function analyzeSilhouetteProportions(alphaField, pw, ph) {
  const rowBounds = (vNorm) => {
    const y = Math.max(0, Math.min(ph - 1, Math.round((1 - vNorm) * (ph - 1))));
    let minX = pw, maxX = 0;
    for (let x = 0; x < pw; x++) {
      if (alphaField[y * pw + x] > 0.4) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    if (maxX <= minX) return { left: 0.3, right: 0.7, width: 0.4, center: 0.5 };
    return {
      left: minX / pw,
      right: maxX / pw,
      width: (maxX - minX) / pw,
      center: (minX + maxX) / (2 * pw),
    };
  };

  const shoulders = rowBounds(0.79);
  const waist = rowBounds(0.58);
  const hips = rowBounds(0.49);
  const knees = rowBounds(0.26);

  return {
    shoulderHalfW: Math.max(0.16, Math.min(0.42, shoulders.width * 0.36)),
    armSplitU: Math.max(0.18, Math.min(0.36, waist.width * 0.28)),
    hipHalfW: Math.max(0.08, Math.min(0.24, hips.width * 0.23)),
    kneeHalfW: Math.max(0.07, Math.min(0.22, knees.width * 0.22)),
    centerU: (shoulders.center + hips.center) * 0.5,
  };
}

function createVolumetricSkinnedGeometry(processed, width, height, segX, segY, bodyDepth) {
  const { width: pw, height: ph, alphaField, thicknessField } = processed;
  const props = analyzeSilhouetteProportions(alphaField, pw, ph);

  const cols = segX + 1;
  const rows = segY + 1;
  const planeVerts = cols * rows;
  const totalVerts = planeVerts * 2;

  const positions = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const skinIndices = new Uint16Array(totalVerts * 4);
  const skinWeights = new Float32Array(totalVerts * 4);
  const vertRegion = new Uint8Array(planeVerts); // 0=Torso/Head, 1=LArm, 2=RArm, 3=LLeg, 4=RLeg

  const bones = createArticulatedSkeleton(width, height, props);
  bones[0].updateMatrixWorld(true);
  const boneWorldPos = bones.map((b) => {
    const v = new THREE.Vector3();
    b.getWorldPosition(v);
    return v;
  });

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

  for (let iy = 0; iy < rows; iy++) {
    const v = iy / segY;
    const y = v * height;

    const anatDepth =
      v > 0.85 ? 0.86 :
      v > 0.50 ? 1.0 :
      v > 0.25 ? 0.78 :
      0.56;

    for (let ix = 0; ix < cols; ix++) {
      const u = ix / segX;
      const x = (u - 0.5) * width;
      const thick = sampleField(thicknessField, u, v);
      const zHalf = thick * (bodyDepth * 0.5) * anatDepth;

      const weights = computeArticulatedWeights(x, y, u, v, width, height, props, boneWorldPos);

      // Front vertex with subtle edge AO
      const fi = iy * cols + ix;
      vertRegion[fi] = weights.region;
      const frontAO = 0.84 + 0.16 * thick;
      positions[fi * 3] = x;
      positions[fi * 3 + 1] = y;
      positions[fi * 3 + 2] = zHalf;
      colors[fi * 3] = frontAO;
      colors[fi * 3 + 1] = frontAO;
      colors[fi * 3 + 2] = frontAO;
      uvs[fi * 2] = u;
      uvs[fi * 2 + 1] = v;

      // Back vertex with deeper shading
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

  const indices = [];
  const isCellSolid = new Uint8Array(segX * segY);

  const regionsIncompatible = (rA, rB, vMid) => {
    if (rA === rB) return false;
    // Never connect Left Leg <-> Right Leg below pelvis
    if ((rA === 3 && rB === 4) || (rA === 4 && rB === 3)) return vMid < 0.47;
    // Never connect Arms <-> Legs (prevents hands stretching to thighs!)
    if ((rA === 1 || rA === 2) && (rB === 3 || rB === 4)) return true;
    if ((rB === 1 || rB === 2) && (rA === 3 || rA === 4)) return true;
    // Never connect Arms <-> Torso below the armpit (v < 0.72)
    if (((rA === 1 || rA === 2) && rB === 0) || ((rB === 1 || rB === 2) && rA === 0)) {
      return vMid < 0.72;
    }
    return false;
  };

  for (let iy = 0; iy < segY; iy++) {
    const v = (iy + 0.5) / segY;
    for (let ix = 0; ix < segX; ix++) {
      const u = (ix + 0.5) / segX;
      const a00 = iy * cols + ix;
      const a10 = a00 + 1;
      const a01 = a00 + cols;
      const a11 = a01 + 1;

      // Skip any quad whose corners bridge incompatible body limbs (prevents tearing!)
      const regs = [vertRegion[a00], vertRegion[a10], vertRegion[a01], vertRegion[a11]];
      let bridgesLimbs = false;
      for (let i = 0; i < 4 && !bridgesLimbs; i++) {
        for (let j = i + 1; j < 4; j++) {
          if (regionsIncompatible(regs[i], regs[j], v)) {
            bridgesLimbs = true;
            break;
          }
        }
      }
      if (bridgesLimbs) continue;

      const a = sampleField(alphaField, u, v);
      if (a > 0.28) {
        isCellSolid[iy * segX + ix] = 1;

        indices.push(a00, a10, a11, a00, a11, a01);

        const b00 = planeVerts + a00;
        const b10 = planeVerts + a10;
        const b01 = planeVerts + a01;
        const b11 = planeVerts + a11;
        indices.push(b00, b11, b10, b00, b01, b11);
      }
    }
  }

  // Stitch silhouette & limb boundaries cleanly between front and back shells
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

/**
 * 19-bone articulated humanoid rig:
 * 0:Hips, 1:Spine, 2:Chest, 3:Neck, 4:Head
 * 5:LClavicle, 6:LUpperArm, 7:LForearm, 8:LHand
 * 9:RClavicle, 10:RUpperArm, 11:RForearm, 12:RHand
 * 13:LThigh, 14:LShin, 15:LFoot
 * 16:RThigh, 17:RShin, 18:RFoot
 */
function createArticulatedSkeleton(w, h, props) {
  const mk = (name, x, y, z = 0) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    return b;
  };

  const cx = (props.centerU - 0.5) * w;
  const shX = props.shoulderHalfW * w;
  const hipX = props.hipHalfW * w;

  const hips = mk('Hips', cx, h * 0.49);
  const spine = mk('Spine', 0, h * 0.11);
  const chest = mk('Chest', 0, h * 0.15);
  const neck = mk('Neck', 0, h * 0.08);
  const head = mk('Head', 0, h * 0.07);

  hips.add(spine);
  spine.add(chest);
  chest.add(neck);
  neck.add(head);

  // Left Arm chain (Clavicle -> Shoulder -> Elbow -> Wrist)
  const lClavicle = mk('LeftClavicle', -shX * 0.42, h * 0.04);
  const lUpperArm = mk('LeftUpperArm', -shX * 0.58, -h * 0.01);
  const lForearm = mk('LeftForearm', -shX * 0.14, -h * 0.14);
  const lHand = mk('LeftHand', -shX * 0.06, -h * 0.13);
  chest.add(lClavicle);
  lClavicle.add(lUpperArm);
  lUpperArm.add(lForearm);
  lForearm.add(lHand);

  // Right Arm chain
  const rClavicle = mk('RightClavicle', shX * 0.42, h * 0.04);
  const rUpperArm = mk('RightUpperArm', shX * 0.58, -h * 0.01);
  const rForearm = mk('RightForearm', shX * 0.14, -h * 0.14);
  const rHand = mk('RightHand', shX * 0.06, -h * 0.13);
  chest.add(rClavicle);
  rClavicle.add(rUpperArm);
  rUpperArm.add(rForearm);
  rForearm.add(rHand);

  // Left Leg chain (Hip -> Knee -> Ankle)
  const lThigh = mk('LeftThigh', -hipX, -h * 0.02);
  const lShin = mk('LeftShin', 0, -h * 0.22);
  const lFoot = mk('LeftFoot', 0, -h * 0.20);
  hips.add(lThigh);
  lThigh.add(lShin);
  lShin.add(lFoot);

  // Right Leg chain
  const rThigh = mk('RightThigh', hipX, -h * 0.02);
  const rShin = mk('RightShin', 0, -h * 0.22);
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
    lClavicle,  // 5
    lUpperArm,  // 6
    lForearm,   // 7
    lHand,      // 8
    rClavicle,  // 9
    rUpperArm,  // 10
    rForearm,   // 11
    rHand,      // 12
    lThigh,     // 13
    lShin,      // 14
    lFoot,      // 15
    rThigh,     // 16
    rShin,      // 17
    rFoot,      // 18
  ];
}

/**
 * Crisp articulated joint weighting: rigid limb segments with localized smooth hinge zones
 * at hips, knees, ankles, shoulders, elbows, and wrists.
 */
function computeArticulatedWeights(x, y, u, v, w, h, props, bp) {
  const candidates = [];
  const add = (idx, weight) => {
    if (weight > 0.001) candidates.push([idx, weight]);
  };

  const dxU = u - props.centerU;
  const isLeft = dxU < 0;
  const absDx = Math.abs(dxU);
  const armThreshold = props.armSplitU;
  let region = 0; // 0=Torso/Head, 1=LArm, 2=RArm, 3=LLeg, 4=RLeg

  // Outer arms/hands extend down to v~0.38 alongside the hips
  const isArm = absDx > armThreshold && v >= 0.38 && v < 0.81;

  if (isArm) {
    region = isLeft ? 1 : 2;
    const clavIdx = isLeft ? 5 : 9;
    const upperIdx = isLeft ? 6 : 10;
    const foreIdx = isLeft ? 7 : 11;
    const handIdx = isLeft ? 8 : 12;

    const shoulderBlend = smoothstep(0.75, 0.81, v) * (1 - smoothstep(armThreshold, armThreshold + 0.09, absDx));
    const aboveElbow = smoothstep(0.59, 0.65, v);
    const aboveWrist = smoothstep(0.47, 0.52, v);

    add(clavIdx, shoulderBlend);
    add(upperIdx, (1 - shoulderBlend) * aboveElbow);
    add(foreIdx, (1 - aboveElbow) * aboveWrist);
    add(handIdx, 1 - aboveWrist);
  } else if (v < 0.46) {
    region = isLeft ? 3 : 4;
    // Legs: crisp knee hinge around v=0.25 and ankle hinge around v=0.07
    const thighIdx = isLeft ? 13 : 16;
    const shinIdx = isLeft ? 14 : 17;
    const footIdx = isLeft ? 15 : 18;

    const hipZone = smoothstep(0.42, 0.47, v);
    const aboveKnee = smoothstep(0.22, 0.29, v);
    const aboveAnkle = smoothstep(0.05, 0.10, v);

    add(0, hipZone);
    add(thighIdx, (1 - hipZone) * aboveKnee);
    add(shinIdx, (1 - aboveKnee) * aboveAnkle);
    add(footIdx, 1 - aboveAnkle);
  } else if (v > 0.83) {
    region = 0;
    // Neck & Head with crisp neck hinge at v=0.84..0.88
    const headW = smoothstep(0.84, 0.88, v);
    const neckW = (1 - headW) * smoothstep(0.81, 0.85, v);
    const chestW = 1 - smoothstep(0.82, 0.85, v);
    add(4, headW);
    add(3, neckW);
    add(2, chestW);
  } else {
    region = 0;
    // Torso: Pelvis -> Waist/Spine -> Ribcage/Chest -> Neck
    const wHips = Math.max(0, 1 - Math.abs(v - 0.49) / 0.12);
    const wSpine = Math.max(0, 1 - Math.abs(v - 0.60) / 0.13);
    const wChest = Math.max(0, 1 - Math.abs(v - 0.74) / 0.14);
    const wNeck = smoothstep(0.79, 0.84, v);
    add(0, wHips);
    add(1, wSpine);
    add(2, wChest);
    add(3, wNeck);
  }

  if (candidates.length === 0) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < bp.length; i++) {
      const d = (x - bp[i].x) ** 2 + (y - bp[i].y) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    candidates.push([best, 1]);
  }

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
  return { idx, w: ww, region };
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Natural human biomechanics animator driving all 19 joints (hips, spine, chest, neck, head,
 * clavicles, shoulders, elbows, wrists, thighs, knees, ankles) with smooth action crossfades.
 */
function createArticulatedAnimator(bones, restPos) {
  let action = 'idle';
  let time = 0;
  let speed = 1.0;
  let intensity = 1.0;
  let playing = true;

  const currentRot = bones.map(() => new THREE.Euler(0, 0, 0));
  const currentHipOffset = new THREE.Vector3(0, 0, 0);

  return {
    setAction(nextAction) { action = nextAction; },
    setSpeed(s) { speed = s; },
    setIntensity(v) { intensity = v; },
    setPlaying(p) { playing = p; },
    isPlaying() { return playing; },
    getAction() { return action; },

    update(dt) {
      if (playing) time += dt * speed;

      const t = time;
      const amp = intensity;
      const r = bones.map(() => new THREE.Euler(0, 0, 0));
      const hip = new THREE.Vector3(0, 0, 0);

      if (action === 'idle') {
        // Natural contrapposto weight shift + breathing + relaxed bent elbows + head micro-look
        const breath = Math.sin(t * 1.85);
        const shift = Math.sin(t * 0.7);
        hip.set(shift * 0.032 * amp, breath * 0.008 * amp, 0);
        r[0].set(0, shift * 0.06 * amp, -shift * 0.045 * amp); // pelvis tilt
        r[1].set(breath * 0.025 * amp, -shift * 0.04 * amp, shift * 0.035 * amp);
        r[2].set(breath * 0.035 * amp, Math.sin(t * 0.45) * 0.05 * amp, shift * 0.02 * amp);
        r[3].set(-breath * 0.02 * amp, Math.sin(t * 0.55) * 0.06 * amp, 0);
        r[4].set(Math.sin(t * 0.75) * 0.05 * amp, Math.sin(t * 0.4) * 0.14 * amp, Math.sin(t * 0.6) * 0.04 * amp);

        // Relaxed clavicles & slightly bent elbows (never straight Barbie arms!)
        r[5].set(0, 0, breath * 0.03 * amp);
        r[6].set(0.06 * amp, 0, (0.07 + breath * 0.02) * amp);
        r[7].set(-0.22 * amp, 0, -0.05 * amp);
        r[8].set(-0.08 * amp, 0, 0);

        r[9].set(0, 0, -breath * 0.03 * amp);
        r[10].set(0.06 * amp, 0, (-0.07 - breath * 0.02) * amp);
        r[11].set(-0.22 * amp, 0, 0.05 * amp);
        r[12].set(-0.08 * amp, 0, 0);

        // Soft supporting knee bend on unloaded leg
        r[13].set(-Math.max(0, shift) * 0.08 * amp, 0, shift * 0.03 * amp);
        r[14].set(Math.max(0, shift) * 0.14 * amp, 0, 0);
        r[16].set(-Math.max(0, -shift) * 0.08 * amp, 0, shift * 0.03 * amp);
        r[17].set(Math.max(0, -shift) * 0.14 * amp, 0, 0);
      } else if (action === 'walk') {
        // Real human gait: pelvis drop + counter-rotation + 60deg swing knee flexion + bent elbows
        const w = t * 5.0;
        const s = Math.sin(w);
        const c = Math.cos(w);
        const doubleBounce = Math.cos(w * 2) * 0.026 * amp;

        hip.set(c * 0.032 * amp, doubleBounce - 0.022 * amp, 0);
        r[0].set(0.06 * amp, s * 0.15 * amp, c * 0.065 * amp);   // hip yaw & drop
        r[1].set(0.04 * amp, -s * 0.12 * amp, -c * 0.05 * amp);  // spine counter-twist
        r[2].set(0.03 * amp, -s * 0.14 * amp, -c * 0.03 * amp);  // chest counter-twist
        r[3].set(-0.03 * amp, s * 0.06 * amp, 0);
        r[4].set(-0.04 * amp, s * 0.07 * amp, -c * 0.02 * amp);

        // Counter-swinging arms with real elbow flexion on forward swing
        r[5].set(0, -s * 0.08 * amp, 0.03 * amp);
        r[6].set(-s * 0.48 * amp, 0, 0.08 * amp);
        r[7].set((-0.28 - Math.max(0, -s) * 0.52) * amp, 0, -0.06 * amp);
        r[8].set(-0.10 * amp, 0, 0);

        r[9].set(0, s * 0.08 * amp, -0.03 * amp);
        r[10].set(s * 0.48 * amp, 0, -0.08 * amp);
        r[11].set((-0.28 - Math.max(0, s) * 0.52) * amp, 0, 0.06 * amp);
        r[12].set(-0.10 * amp, 0, 0);

        // Articulated legs: thigh swing, strong knee bend on lift, ankle dorsiflexion/push-off
        const lKnee = Math.max(0, -c) * 0.92 + 0.08;
        const rKnee = Math.max(0, c) * 0.92 + 0.08;

        r[13].set((s * 0.52 - 0.08) * amp, 0, 0.02 * amp);
        r[14].set(lKnee * amp, 0, 0);
        r[15].set((-s * 0.25 - Math.max(0, -c) * 0.20) * amp, 0, 0);

        r[16].set((-s * 0.52 - 0.08) * amp, 0, -0.02 * amp);
        r[17].set(rKnee * amp, 0, 0);
        r[18].set((s * 0.25 - Math.max(0, c) * 0.20) * amp, 0, 0);
      } else if (action === 'dance') {
        // Energetic hip groove, ribcage isolation, bent elbows & wrist rhythm, knee bounce
        const beat = t * 6.2;
        const g = Math.sin(beat);
        const half = Math.sin(beat * 0.5);
        const bounce = (0.5 - 0.5 * Math.cos(beat * 2)) * 0.065 * amp;

        hip.set(half * 0.085 * amp, -bounce, 0);
        r[0].set(0.06 * amp, half * 0.28 * amp, half * 0.12 * amp);
        r[1].set(g * 0.08 * amp, -half * 0.18 * amp, -half * 0.10 * amp);
        r[2].set(-g * 0.07 * amp, half * 0.24 * amp, g * 0.09 * amp);
        r[4].set(g * 0.12 * amp, -half * 0.16 * amp, half * 0.10 * amp);

        // Articulated dancing arms (clavicle pop + elbow pump + wrist groove)
        r[5].set(0, 0, (0.12 + g * 0.10) * amp);
        r[6].set((-0.45 + g * 0.35) * amp, 0.15 * amp, (0.48 + half * 0.32) * amp);
        r[7].set((-0.95 - g * 0.35) * amp, 0, -0.25 * amp);
        r[8].set(g * 0.32 * amp, 0, half * 0.24 * amp);

        r[9].set(0, 0, (-0.12 + g * 0.10) * amp);
        r[10].set((-0.45 - g * 0.35) * amp, -0.15 * amp, (-0.48 + half * 0.32) * amp);
        r[11].set((-0.95 + g * 0.35) * amp, 0, 0.25 * amp);
        r[12].set(-g * 0.32 * amp, 0, half * 0.24 * amp);

        // Alternating knee bounce & step-out
        r[13].set((-0.22 - bounce * 4.5) * amp, -0.08 * amp, (0.06 + half * 0.10) * amp);
        r[14].set((0.35 + bounce * 8.5) * amp, 0, 0);
        r[15].set((-0.12 - bounce * 3.0) * amp, 0, 0);

        r[16].set((-0.22 - bounce * 4.5) * amp, 0.08 * amp, (-0.06 + half * 0.10) * amp);
        r[17].set((0.35 + bounce * 8.5) * amp, 0, 0);
        r[18].set((-0.12 - bounce * 3.0) * amp, 0, 0);
      } else if (action === 'wave') {
        // Articulated friendly wave: clavicle lift, elbow bent cleanly, wrist wave, weight shift
        const w = t * 6.0;
        const sway = Math.sin(t * 1.3);
        hip.set(-0.035 * amp + sway * 0.015 * amp, Math.sin(t * 2.0) * 0.008 * amp, 0);
        r[0].set(0, -0.08 * amp, 0.05 * amp);
        r[1].set(0, -0.06 * amp, -0.06 * amp);
        r[2].set(-0.04 * amp, -0.10 * amp, -0.05 * amp);
        r[4].set(-0.05 * amp, 0.12 * amp, 0.08 * amp);

        // Left arm relaxed with hand near waist
        r[6].set(0.10 * amp, 0, 0.22 * amp);
        r[7].set(-0.48 * amp, 0, -0.28 * amp);

        // Right arm raised + articulated elbow & wrist wave
        r[9].set(0, 0, -0.22 * amp);
        r[10].set(-0.45 * amp, 0, (-1.18 + Math.sin(w) * 0.08) * amp);
        r[11].set(-0.45 * amp, 0, (-0.52 + Math.sin(w - 0.5) * 0.42) * amp);
        r[12].set(0, 0, Math.sin(w - 1.0) * 0.35 * amp);

        // Natural supporting stance
        r[13].set(-0.08 * amp, 0, 0.04 * amp);
        r[14].set(0.14 * amp, 0, 0);
      } else if (action === 'present') {
        // Expressive architectural / business presenting with bent elbows and hand gestures
        const g = Math.sin(t * 2.3);
        const g2 = Math.cos(t * 1.5);
        hip.set(g2 * 0.028 * amp, Math.sin(t * 1.8) * 0.008 * amp, 0);
        r[0].set(0, g2 * 0.08 * amp, -g2 * 0.03 * amp);
        r[1].set(0.03 * amp, g2 * 0.10 * amp, g2 * 0.03 * amp);
        r[2].set(0.02 * amp, g2 * 0.14 * amp, g * 0.04 * amp);
        r[4].set(Math.sin(t * 2.1) * 0.08 * amp, g2 * 0.18 * amp, g * 0.05 * amp);

        r[5].set(0, 0, 0.06 * amp);
        r[6].set((-0.38 + g * 0.22) * amp, 0.12 * amp, (0.28 + g2 * 0.14) * amp);
        r[7].set((-0.82 - g * 0.24) * amp, 0, -0.18 * amp);
        r[8].set((0.18 + g * 0.22) * amp, 0, 0.15 * amp);

        r[9].set(0, 0, -0.06 * amp);
        r[10].set((-0.44 - g * 0.24) * amp, -0.12 * amp, (-0.30 + g2 * 0.14) * amp);
        r[11].set((-0.88 + g * 0.24) * amp, 0, 0.18 * amp);
        r[12].set((0.18 - g * 0.22) * amp, 0, -0.15 * amp);

        r[13].set(-0.06 * amp, 0, 0.03 * amp);
        r[14].set(0.10 * amp, 0, 0);
      } else if (action === 'jog') {
        // Athletic jog: forward lean, 85deg bent elbows pumping, high knee drive
        const w = t * 8.0;
        const s = Math.sin(w);
        const c = Math.cos(w);
        const bounce = Math.abs(Math.sin(w)) * 0.075 * amp;

        hip.set(c * 0.028 * amp, bounce - 0.03 * amp, 0);
        r[0].set(0.14 * amp, s * 0.18 * amp, c * 0.06 * amp);
        r[1].set(0.10 * amp, -s * 0.15 * amp, -c * 0.04 * amp);
        r[2].set(0.08 * amp, -s * 0.18 * amp, 0);
        r[4].set(-0.18 * amp, s * 0.06 * amp, 0);

        r[6].set(-s * 0.78 * amp, 0, 0.12 * amp);
        r[7].set((-1.25 - Math.max(0, -s) * 0.30) * amp, 0, -0.10 * amp);
        r[10].set(s * 0.78 * amp, 0, -0.12 * amp);
        r[11].set((-1.25 - Math.max(0, s) * 0.30) * amp, 0, 0.10 * amp);

        r[13].set((s * 0.72 - 0.18) * amp, 0, 0);
        r[14].set((Math.max(0, -c) * 1.25 + 0.18) * amp, 0, 0);
        r[15].set(-s * 0.30 * amp, 0, 0);

        r[16].set((-s * 0.72 - 0.18) * amp, 0, 0);
        r[17].set((Math.max(0, c) * 1.25 + 0.18) * amp, 0, 0);
        r[18].set(s * 0.30 * amp, 0, 0);
      }

      const lerpFactor = 1 - Math.exp(-Math.min(dt, 0.1) * 11);
      currentHipOffset.lerp(hip, lerpFactor);
      bones[0].position.copy(restPos[0]).add(currentHipOffset);

      for (let i = 0; i < bones.length; i++) {
        currentRot[i].x += (r[i].x - currentRot[i].x) * lerpFactor;
        currentRot[i].y += (r[i].y - currentRot[i].y) * lerpFactor;
        currentRot[i].z += (r[i].z - currentRot[i].z) * lerpFactor;
        bones[i].rotation.copy(currentRot[i]);
      }
    },
  };
}
