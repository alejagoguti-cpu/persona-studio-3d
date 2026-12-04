import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

export const RENDERPEOPLE_CATALOG = {
  nathan: {
    name: 'Nathan (Caminando)',
    fbx: '/renderpeople/rp_nathan_animated_003_walking_FBX/rp_nathan_animated_003_walking.fbx',
    dif: '/renderpeople/rp_nathan_animated_003_walking_FBX/tex/rp_nathan_animated_003_dif.jpg',
    norm: '/renderpeople/rp_nathan_animated_003_walking_FBX/tex/rp_nathan_animated_003_norm.jpg',
    gloss: '/renderpeople/rp_nathan_animated_003_walking_FBX/tex/rp_nathan_animated_003_gloss.jpg',
  },
  manuel: {
    name: 'Manuel (Bailando)',
    fbx: '/renderpeople/rp_manuel_animated_001_dancing_FBX/rp_manuel_animated_001_dancing.fbx',
    dif: '/renderpeople/rp_manuel_animated_001_dancing_FBX/tex/rp_manuel_animated_001_dif.jpg',
    norm: '/renderpeople/rp_manuel_animated_001_dancing_FBX/tex/rp_manuel_animated_001_norm.jpg',
    gloss: '/renderpeople/rp_manuel_animated_001_dancing_FBX/tex/rp_manuel_animated_001_gloss.jpg',
  },
  sophia: {
    name: 'Sophia (Quieta)',
    fbx: '/renderpeople/rp_sophia_animated_003_idling_FBX/rp_sophia_animated_003_idling.fbx',
    dif: '/renderpeople/rp_sophia_animated_003_idling_FBX/tex/rp_sophia_animated_003_dif.jpg',
    norm: '/renderpeople/rp_sophia_animated_003_idling_FBX/tex/rp_sophia_animated_003_norm.jpg',
    gloss: '/renderpeople/rp_sophia_animated_003_idling_FBX/tex/rp_sophia_animated_003_gloss.jpg',
  },
};

const texLoader = new THREE.TextureLoader();

/**
 * Loads a Renderpeople FBX character and builds both a realistic PBR material
 * (inverted gloss -> roughness, linear normal map, cloth sheen) and a raw material for comparison.
 */
export async function loadRenderpeopleCharacter(id, options = {}) {
  const entry = RENDERPEOPLE_CATALOG[id];
  if (!entry) throw new Error(`Unknown Renderpeople character: ${id}`);

  const {
    realisticPBR = true,
    normalStrength = 0.85,
    sheenStrength = 0.45,
    roughnessBias = 0.78,
    onProgress,
  } = options;

  const loader = new FBXLoader();

  const [fbx, difTex, normTex, roughTex] = await Promise.all([
    new Promise((resolve, reject) => {
      loader.load(
        entry.fbx,
        resolve,
        (evt) => {
          if (onProgress && evt.total) {
            onProgress(Math.round((evt.loaded / evt.total) * 100));
          }
        },
        reject
      );
    }),
    loadTexture(entry.dif, THREE.SRGBColorSpace),
    loadTexture(entry.norm, THREE.NoColorSpace),
    loadInvertedGlossAsRoughness(entry.gloss),
  ]);

  // Normalize scale to ~1.75m tall and seat feet at y = 0
  fbx.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(fbx);
  const size = new THREE.Vector3();
  box.getSize(size);
  const targetHeight = 1.75;
  const scale = size.y > 0.001 ? targetHeight / size.y : 0.01;
  fbx.scale.setScalar(scale);
  fbx.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(fbx);
  const center = new THREE.Vector3();
  scaledBox.getCenter(center);
  fbx.position.x -= center.x;
  fbx.position.z -= center.z;
  fbx.position.y -= scaledBox.min.y;

  // Upgraded photorealistic PBR material
  const pbrMaterial = new THREE.MeshPhysicalMaterial({
    map: difTex,
    normalMap: normTex,
    normalScale: new THREE.Vector2(normalStrength, normalStrength),
    roughnessMap: roughTex,
    roughness: roughnessBias,
    metalness: 0.0,
    sheen: sheenStrength,
    sheenRoughness: 0.65,
    sheenColor: new THREE.Color(0xf4efe8),
  });

  // Raw shiny Phong material (shows why default FBX imports look fake/plastic)
  const rawMaterial = new THREE.MeshPhongMaterial({
    map: difTex,
    shininess: 85,
    specular: new THREE.Color(0x888888),
  });

  const meshes = [];
  fbx.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
      child.material = realisticPBR ? pbrMaterial : rawMaterial;
      meshes.push(child);
    }
  });

  const mixer = new THREE.AnimationMixer(fbx);
  let action = null;
  if (fbx.animations && fbx.animations.length > 0) {
    action = mixer.clipAction(fbx.animations[0]);
    action.play();
  }

  let speed = 1.0;
  let playing = true;

  return {
    group: fbx,
    meshes,
    pbrMaterial,
    rawMaterial,
    mixer,
    setRealisticPBR(enabled) {
      for (const m of meshes) {
        m.material = enabled ? pbrMaterial : rawMaterial;
      }
    },
    setWireframe(enabled) {
      pbrMaterial.wireframe = enabled;
      rawMaterial.wireframe = enabled;
    },
    setSpeed(s) {
      speed = s;
    },
    setPlaying(p) {
      playing = p;
    },
    update(dt) {
      if (playing) {
        mixer.update(dt * speed);
      }
    },
    dispose() {
      mixer.stopAllAction();
      pbrMaterial.dispose();
      rawMaterial.dispose();
      difTex.dispose();
      normTex.dispose();
      roughTex.dispose();
      fbx.traverse((c) => {
        if (c.isMesh && c.geometry) c.geometry.dispose();
      });
    },
  };
}

function loadTexture(url, colorSpace) {
  return new Promise((resolve, reject) => {
    texLoader.load(
      url,
      (tex) => {
        tex.colorSpace = colorSpace;
        tex.anisotropy = 8;
        resolve(tex);
      },
      undefined,
      reject
    );
  });
}

/**
 * Renderpeople ships Glossiness maps (white = shiny, black = matte).
 * Three.js PBR uses Roughness maps (white = matte, black = shiny).
 * Inverting gloss -> roughness eliminates the fake plastic look!
 */
function loadInvertedGlossAsRoughness(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const maxDim = 1024;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(64, Math.round(img.width * scale));
      const h = Math.max(64, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const id = ctx.getImageData(0, 0, w, h);
      const d = id.data;
      for (let i = 0; i < d.length; i += 4) {
        const gloss = d[i] / 255;
        // Invert & clamp so skin/cloth stay natural and never turn mirror-shiny
        const rough = Math.max(0.42, Math.min(0.96, 1.0 - gloss * 0.85));
        const v = Math.round(rough * 255);
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = 255;
      }
      ctx.putImageData(id, 0, 0);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.NoColorSpace;
      tex.anisotropy = 4;
      tex.needsUpdate = true;
      resolve(tex);
    };
    img.onerror = reject;
    img.src = url;
  });
}
