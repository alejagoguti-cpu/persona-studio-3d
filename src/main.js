import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { processPersonPhoto } from './photoProcessor.js';
import { buildRiggedHumanFromPhoto } from './riggedHumanBuilder.js';
import { loadRenderpeopleCharacter } from './renderpeopleLoader.js';

// ── DOM Elements ─────────────────────────────────────────────────────────────
const canvas = document.querySelector('#studio-canvas');
const viewportWrap = document.querySelector('.viewport-wrap');
const loadingOverlay = document.querySelector('#loading-overlay');
const loadingText = document.querySelector('#loading-text');
const hudStatusText = document.querySelector('#hud-status-text');

const photoInput = document.querySelector('#photo-input');
const photoDropzone = document.querySelector('#photo-dropzone');
const photoPreviewRow = document.querySelector('#photo-preview-row');
const cutoutPreview = document.querySelector('#cutout-preview');
const photoFilename = document.querySelector('#photo-filename');
const photoStatus = document.querySelector('#photo-status');
const btnDemoPerson = document.querySelector('#btn-demo-person');

const cutoutModeEl = document.querySelector('#cutout-mode');
const cutoutToleranceEl = document.querySelector('#cutout-tolerance');
const cutoutFeatherEl = document.querySelector('#cutout-feather');
const bodyDepthEl = document.querySelector('#body-depth');

const animSpeedEl = document.querySelector('#anim-speed');
const animIntensityEl = document.querySelector('#anim-intensity');
const btnPlayPause = document.querySelector('#btn-play-pause');

const envPresetEl = document.querySelector('#env-preset');
const lightAngleEl = document.querySelector('#light-angle');
const lightElevationEl = document.querySelector('#light-elevation');
const lightIntensityEl = document.querySelector('#light-intensity');
const exposureEl = document.querySelector('#exposure');

const normalStrengthEl = document.querySelector('#normal-strength');
const sheenStrengthEl = document.querySelector('#sheen-strength');
const roughnessBiasEl = document.querySelector('#roughness-bias');
const shadowOpacityEl = document.querySelector('#shadow-opacity');
const rimIntensityEl = document.querySelector('#rim-intensity');

const bgModeEl = document.querySelector('#bg-mode');
const bgInputEl = document.querySelector('#bg-input');
const btnClearBg = document.querySelector('#btn-clear-bg');

const btnResetCam = document.querySelector('#btn-reset-cam');
const btnTurntable = document.querySelector('#btn-turntable');
const btnWireframe = document.querySelector('#btn-wireframe');
const btnExportPng = document.querySelector('#btn-export-png');
const btnExportPngAlpha = document.querySelector('#btn-export-png-alpha');
const btnRecordVideo = document.querySelector('#btn-record-video');
const recIndicator = document.querySelector('#rec-indicator');
const recTimerEl = document.querySelector('#rec-timer');

const rpRealismToggle = document.querySelector('#rp-realism-toggle');

// ── Three.js Core Setup (r187) ───────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: true,
  preserveDrawingBuffer: true, // needed for instant PNG export
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x11151f);

const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
// Slight 3/4 hero angle so knee, elbow, and 3D depth articulation read clearly right away
camera.position.set(0.82, 1.12, 3.15);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.target.set(0, 0.92, 0);
controls.minDistance = 1.1;
controls.maxDistance = 8.0;
controls.maxPolarAngle = Math.PI * 0.52;
controls.update();

// Studio IBL Environment via PMREMGenerator
const pmremGenerator = new THREE.PMREMGenerator(renderer);
const roomEnvRT = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
scene.environment = roomEnvRT.texture;
scene.environmentIntensity = 0.9;

// ── Physically-Based 3-Point + Sky Lighting Rig ──────────────────────────────
const hemiLight = new THREE.HemisphereLight(0xdce8ff, 0x3b352f, 0.95);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xfff6ea, 2.6);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.bias = -0.0004;
keyLight.shadow.normalBias = 0.02;
const sCam = keyLight.shadow.camera;
sCam.near = 0.5;
sCam.far = 16;
sCam.left = -2.2;
sCam.right = 2.2;
sCam.top = 2.6;
sCam.bottom = -1.2;
scene.add(keyLight);
scene.add(keyLight.target);
keyLight.target.position.set(0, 0.85, 0);

const rimLight = new THREE.DirectionalLight(0xa8d0ff, 1.2);
rimLight.position.set(-2.4, 2.6, -2.8);
scene.add(rimLight);

// Shadow-catcher floor + subtle contact AO disc + studio ring
const shadowFloorMat = new THREE.ShadowMaterial({ opacity: 0.45 });
const shadowFloor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), shadowFloorMat);
shadowFloor.rotation.x = -Math.PI / 2;
shadowFloor.receiveShadow = true;
scene.add(shadowFloor);

const studioDisc = createStudioFloorDisc();
scene.add(studioDisc);

const contactShadow = createContactShadowDecal();
scene.add(contactShadow);

// Expose for inspection & debugging
Object.assign(window, { renderer, scene, camera, controls });

// ── App State ────────────────────────────────────────────────────────────────
let activeMode = 'photo'; // 'photo' | 'renderpeople'
let currentPhotoImg = null;
let currentPhotoHuman = null;
let currentRpCharacter = null;
let customBgTexture = null;
let activeAction = 'idle';
let isPlaying = true;
let turntableEnabled = false;
let wireframeEnabled = false;

// ── Environment Presets ──────────────────────────────────────────────────────
const ENV_PRESETS = {
  studio: {
    hemiSky: 0xdce8ff, hemiGround: 0x3b352f, hemiInt: 0.42,
    keyColor: 0xfff6ea, rimColor: 0xa8d0ff, envInt: 0.42,
  },
  daylight: {
    hemiSky: 0xb7dcff, hemiGround: 0x6b6254, hemiInt: 0.55,
    keyColor: 0xfff9f0, rimColor: 0x9ecaff, envInt: 0.55,
  },
  sunset: {
    hemiSky: 0xffb37a, hemiGround: 0x3b2633, hemiInt: 0.42,
    keyColor: 0xff9d52, rimColor: 0x7b96ff, envInt: 0.40,
  },
  overcast: {
    hemiSky: 0xd9e2ec, hemiGround: 0x5c636a, hemiInt: 0.65,
    keyColor: 0xeef4fa, rimColor: 0xd0dce8, envInt: 0.55,
  },
  night: {
    hemiSky: 0x3a528c, hemiGround: 0x161922, hemiInt: 0.30,
    keyColor: 0x9bc0ff, rimColor: 0xff9a5a, envInt: 0.30,
  },
};

function updateLighting() {
  const preset = ENV_PRESETS[envPresetEl.value] || ENV_PRESETS.studio;
  hemiLight.color.setHex(preset.hemiSky);
  hemiLight.groundColor.setHex(preset.hemiGround);
  hemiLight.intensity = preset.hemiInt;
  keyLight.color.setHex(preset.keyColor);
  rimLight.color.setHex(preset.rimColor);
  scene.environmentIntensity = preset.envInt;

  const az = THREE.MathUtils.degToRad(parseFloat(lightAngleEl.value));
  const el = THREE.MathUtils.degToRad(parseFloat(lightElevationEl.value));
  const radius = 5.5;
  keyLight.position.set(
    Math.cos(el) * Math.sin(az) * radius,
    Math.sin(el) * radius,
    Math.cos(el) * Math.cos(az) * radius
  );
  keyLight.intensity = parseFloat(lightIntensityEl.value);
  rimLight.intensity = parseFloat(rimIntensityEl.value);
  renderer.toneMappingExposure = parseFloat(exposureEl.value);
  shadowFloorMat.opacity = parseFloat(shadowOpacityEl.value);
}

function updateMaterialTuning() {
  const norm = parseFloat(normalStrengthEl.value);
  const sheen = parseFloat(sheenStrengthEl.value);
  const rough = parseFloat(roughnessBiasEl.value);

  if (currentPhotoHuman) {
    currentPhotoHuman.material.normalScale.set(norm, norm);
    currentPhotoHuman.material.sheen = sheen;
    currentPhotoHuman.material.roughness = rough;
  }
  if (currentRpCharacter) {
    currentRpCharacter.pbrMaterial.normalScale.set(norm, norm);
    currentRpCharacter.pbrMaterial.sheen = sheen;
    currentRpCharacter.pbrMaterial.roughness = rough;
  }
}

function updateBackground() {
  const mode = bgModeEl.value;
  if (mode === 'transparent') {
    scene.background = null;
    studioDisc.visible = false;
  } else if (mode === 'studio-dark') {
    scene.background = new THREE.Color(0x11151f);
    studioDisc.visible = true;
    studioDisc.material.opacity = 0.45;
  } else if (mode === 'studio-light') {
    scene.background = new THREE.Color(0xe9edf3);
    studioDisc.visible = true;
    studioDisc.material.opacity = 0.25;
  } else if (mode === 'outdoor-sky') {
    scene.background = createSkyGradientTexture();
    studioDisc.visible = true;
    studioDisc.material.opacity = 0.22;
  } else if (mode === 'custom' && customBgTexture) {
    scene.background = customBgTexture;
    studioDisc.visible = false;
  }
}

// ── Photo-to-3D Human Pipeline ───────────────────────────────────────────────
function rebuildPhotoHuman() {
  if (!currentPhotoImg) return;

  showLoading('Generando malla 3D y mapas PBR…');

  // Defer 1 frame so loading overlay paints smoothly
  requestAnimationFrame(() => {
    try {
      const processed = processPersonPhoto(currentPhotoImg, {
        cutoutMode: cutoutModeEl.value,
        tolerance: parseFloat(cutoutToleranceEl.value),
        feather: parseFloat(cutoutFeatherEl.value),
      });

      // Draw preview thumbnail
      const pCtx = cutoutPreview.getContext('2d');
      pCtx.clearRect(0, 0, cutoutPreview.width, cutoutPreview.height);
      const ratio = Math.min(
        cutoutPreview.width / processed.diffuseCanvas.width,
        cutoutPreview.height / processed.diffuseCanvas.height
      );
      const dw = processed.diffuseCanvas.width * ratio;
      const dh = processed.diffuseCanvas.height * ratio;
      pCtx.drawImage(
        processed.diffuseCanvas,
        (cutoutPreview.width - dw) / 2,
        (cutoutPreview.height - dh) / 2,
        dw,
        dh
      );
      photoPreviewRow.hidden = false;

      // Clear previous subject
      clearCurrentSubjects();

      currentPhotoHuman = buildRiggedHumanFromPhoto(processed, {
        bodyDepth: parseFloat(bodyDepthEl.value),
        normalStrength: parseFloat(normalStrengthEl.value),
        sheenStrength: parseFloat(sheenStrengthEl.value),
        roughnessBias: parseFloat(roughnessBiasEl.value),
      });

      currentPhotoHuman.animator.setAction(activeAction);
      currentPhotoHuman.animator.setSpeed(parseFloat(animSpeedEl.value));
      currentPhotoHuman.animator.setIntensity(parseFloat(animIntensityEl.value));
      currentPhotoHuman.animator.setPlaying(isPlaying);
      currentPhotoHuman.material.wireframe = wireframeEnabled;
      currentPhotoHuman.skeletonHelper.visible = wireframeEnabled;

      scene.add(currentPhotoHuman.group);
      photoStatus.textContent = 'Persona 3D PBR lista';
      setStatus(`Persona 3D lista — Acción: ${getActionLabel(activeAction)}`);
    } catch (err) {
      console.error(err);
      setStatus('Error procesando la imagen');
    } finally {
      hideLoading();
    }
  });
}

function loadPhotoFromFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    currentPhotoImg = img;
    photoFilename.textContent = file.name;
    switchMode('photo');
    rebuildPhotoHuman();
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    setStatus('No se pudo leer la imagen seleccionada');
  };
  img.src = url;
}

function loadDemoPhoto() {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    currentPhotoImg = img;
    photoFilename.textContent = 'ejemplo_persona_real.jpg';
    rebuildPhotoHuman();
  };
  img.onerror = () => {
    // Fallback: draw a clean synthetic full-body silhouette card if offline/missing
    const c = document.createElement('canvas');
    c.width = 400; c.height = 700;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 400, 700);
    ctx.fillStyle = '#d9a484';
    ctx.beginPath(); ctx.arc(200, 95, 44, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#2c4a70';
    ctx.fillRect(130, 150, 140, 210);
    ctx.fillStyle = '#1f2937';
    ctx.fillRect(140, 360, 52, 290);
    ctx.fillRect(208, 360, 52, 290);
    const fallbackImg = new Image();
    fallbackImg.onload = () => {
      currentPhotoImg = fallbackImg;
      photoFilename.textContent = 'demo_studio.png';
      rebuildPhotoHuman();
    };
    fallbackImg.src = c.toDataURL('image/png');
  };
  img.src = '/demo-person.jpg';
}

// ── Renderpeople FBX Mode ────────────────────────────────────────────────────
async function selectRenderpeople(id) {
  showLoading(`Cargando ${id} (FBX + texturas PBR)…`);
  document.querySelectorAll('.rp-card').forEach((c) => {
    c.classList.toggle('active', c.dataset.rp === id);
  });

  try {
    clearCurrentSubjects();
    currentRpCharacter = await loadRenderpeopleCharacter(id, {
      realisticPBR: rpRealismToggle.checked,
      normalStrength: parseFloat(normalStrengthEl.value),
      sheenStrength: parseFloat(sheenStrengthEl.value),
      roughnessBias: parseFloat(roughnessBiasEl.value),
      onProgress: (pct) => {
        loadingText.textContent = `Cargando ${id}… ${pct}%`;
      },
    });
    currentRpCharacter.setSpeed(parseFloat(animSpeedEl.value));
    currentRpCharacter.setPlaying(isPlaying);
    currentRpCharacter.setWireframe(wireframeEnabled);
    scene.add(currentRpCharacter.group);
    setStatus(`Renderpeople ${id} cargado (${rpRealismToggle.checked ? 'PBR Fotorrealista' : 'FBX Crudo'})`);
  } catch (err) {
    console.error(err);
    setStatus(`No se pudo cargar el FBX de ${id}`);
  } finally {
    hideLoading();
  }
}

function clearCurrentSubjects() {
  if (currentPhotoHuman) {
    scene.remove(currentPhotoHuman.group);
    currentPhotoHuman.dispose();
    currentPhotoHuman = null;
  }
  if (currentRpCharacter) {
    scene.remove(currentRpCharacter.group);
    currentRpCharacter.dispose();
    currentRpCharacter = null;
  }
}

function switchMode(mode) {
  activeMode = mode;
  document.querySelectorAll('.seg-btn').forEach((b) => {
    const active = b.dataset.mode === mode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  document.querySelector('#mode-photo').hidden = mode !== 'photo';
  document.querySelector('#mode-renderpeople').hidden = mode !== 'renderpeople';
  document.querySelector('#actions-card').style.opacity = mode === 'photo' ? '1' : '0.6';

  if (mode === 'photo') {
    if (currentPhotoImg) rebuildPhotoHuman();
    else loadDemoPhoto();
  } else if (mode === 'renderpeople') {
    selectRenderpeople('nathan');
  }
}

// ── Export PNG & Video (WebM) ────────────────────────────────────────────────
function exportPNG(transparent = false) {
  const prevBg = scene.background;
  const prevDisc = studioDisc.visible;

  if (transparent) {
    scene.background = null;
    studioDisc.visible = false;
  }

  renderer.render(scene, camera);
  const dataUrl = canvas.toDataURL('image/png');

  if (transparent) {
    scene.background = prevBg;
    studioDisc.visible = prevDisc;
    renderer.render(scene, camera);
  }

  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `personastudio-${activeAction}${transparent ? '-transparent' : ''}.png`;
  a.click();
  setStatus(transparent ? 'PNG transparente descargado' : 'PNG descargado');
}

let mediaRecorder = null;
let recordedChunks = [];
let recInterval = null;
let recStart = 0;

function toggleVideoRecording() {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    return;
  }

  if (!canvas.captureStream || typeof MediaRecorder === 'undefined') {
    setStatus('Tu navegador no soporta grabación de video desde canvas');
    return;
  }

  const stream = canvas.captureStream(60);
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';

  recordedChunks = [];
  mediaRecorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });

  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) recordedChunks.push(e.data);
  };

  mediaRecorder.onstop = () => {
    clearInterval(recInterval);
    recIndicator.hidden = true;
    btnRecordVideo.classList.remove('recording');
    btnRecordVideo.textContent = '🎬 Grabar Video (WebM)';

    const blob = new Blob(recordedChunks, { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `personastudio-${activeAction}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    setStatus('Video WebM descargado');
  };

  mediaRecorder.start();
  recStart = Date.now();
  recIndicator.hidden = false;
  recTimerEl.textContent = '00:00';
  btnRecordVideo.classList.add('recording');
  btnRecordVideo.textContent = '⏹ Detener Grabación';
  setStatus('Grabando video 60fps…');

  recInterval = setInterval(() => {
    const sec = Math.floor((Date.now() - recStart) / 1000);
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    recTimerEl.textContent = `${m}:${s}`;
  }, 250);
}

// ── UI Event Bindings ────────────────────────────────────────────────────────
document.querySelectorAll('.seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchMode(btn.dataset.mode));
});

photoInput.addEventListener('change', (e) => {
  if (e.target.files?.[0]) loadPhotoFromFile(e.target.files[0]);
});

// Drag & Drop anywhere on dropzone or viewport
for (const target of [photoDropzone, viewportWrap]) {
  target.addEventListener('dragover', (e) => {
    e.preventDefault();
    photoDropzone.classList.add('drag-over');
  });
  target.addEventListener('dragleave', () => {
    photoDropzone.classList.remove('drag-over');
  });
  target.addEventListener('drop', (e) => {
    e.preventDefault();
    photoDropzone.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) loadPhotoFromFile(file);
  });
}

btnDemoPerson.addEventListener('click', loadDemoPhoto);

// Debounced cutout / depth rebuild
let rebuildTimer = null;
const scheduleRebuild = () => {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    if (activeMode === 'photo' && currentPhotoImg) rebuildPhotoHuman();
  }, 160);
};

cutoutModeEl.addEventListener('change', scheduleRebuild);
cutoutToleranceEl.addEventListener('input', () => {
  document.querySelector('#cutout-tolerance-val').textContent = cutoutToleranceEl.value;
  scheduleRebuild();
});
cutoutFeatherEl.addEventListener('input', () => {
  document.querySelector('#cutout-feather-val').textContent = cutoutFeatherEl.value;
  scheduleRebuild();
});
bodyDepthEl.addEventListener('input', () => {
  document.querySelector('#body-depth-val').textContent = parseFloat(bodyDepthEl.value).toFixed(2);
  scheduleRebuild();
});

// Renderpeople buttons
document.querySelectorAll('.rp-card').forEach((card) => {
  card.addEventListener('click', () => selectRenderpeople(card.dataset.rp));
});

rpRealismToggle.addEventListener('change', () => {
  if (currentRpCharacter) {
    currentRpCharacter.setRealisticPBR(rpRealismToggle.checked);
    setStatus(rpRealismToggle.checked ? 'Modo PBR Fotorrealista activado' : 'Modo FBX Crudo (aspecto plástico original)');
  }
});

// Actions
document.querySelectorAll('.action-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeAction = btn.dataset.action;
    document.querySelectorAll('.action-btn').forEach((b) => b.classList.toggle('active', b === btn));
    if (currentPhotoHuman) {
      currentPhotoHuman.animator.setAction(activeAction);
      setStatus(`Acción: ${getActionLabel(activeAction)}`);
    }
  });
});

animSpeedEl.addEventListener('input', () => {
  const v = parseFloat(animSpeedEl.value);
  document.querySelector('#anim-speed-val').textContent = `${v.toFixed(1)}x`;
  if (currentPhotoHuman) currentPhotoHuman.animator.setSpeed(v);
  if (currentRpCharacter) currentRpCharacter.setSpeed(v);
});

animIntensityEl.addEventListener('input', () => {
  const v = parseFloat(animIntensityEl.value);
  document.querySelector('#anim-intensity-val').textContent = `${Math.round(v * 100)}%`;
  if (currentPhotoHuman) currentPhotoHuman.animator.setIntensity(v);
});

btnPlayPause.addEventListener('click', () => {
  isPlaying = !isPlaying;
  btnPlayPause.textContent = isPlaying ? '⏸' : '▶';
  if (currentPhotoHuman) currentPhotoHuman.animator.setPlaying(isPlaying);
  if (currentRpCharacter) currentRpCharacter.setPlaying(isPlaying);
});

// Lighting & PBR sliders
envPresetEl.addEventListener('change', updateLighting);
lightAngleEl.addEventListener('input', () => {
  document.querySelector('#light-angle-val').textContent = `${lightAngleEl.value}°`;
  updateLighting();
});
lightElevationEl.addEventListener('input', () => {
  document.querySelector('#light-elevation-val').textContent = `${lightElevationEl.value}°`;
  updateLighting();
});
lightIntensityEl.addEventListener('input', () => {
  document.querySelector('#light-intensity-val').textContent = parseFloat(lightIntensityEl.value).toFixed(1);
  updateLighting();
});
exposureEl.addEventListener('input', () => {
  document.querySelector('#exposure-val').textContent = parseFloat(exposureEl.value).toFixed(2);
  updateLighting();
});
normalStrengthEl.addEventListener('input', () => {
  document.querySelector('#normal-strength-val').textContent = parseFloat(normalStrengthEl.value).toFixed(2);
  updateMaterialTuning();
});
sheenStrengthEl.addEventListener('input', () => {
  document.querySelector('#sheen-strength-val').textContent = parseFloat(sheenStrengthEl.value).toFixed(2);
  updateMaterialTuning();
});
roughnessBiasEl.addEventListener('input', () => {
  document.querySelector('#roughness-bias-val').textContent = parseFloat(roughnessBiasEl.value).toFixed(2);
  updateMaterialTuning();
});
shadowOpacityEl.addEventListener('input', () => {
  document.querySelector('#shadow-opacity-val').textContent = parseFloat(shadowOpacityEl.value).toFixed(2);
  updateLighting();
});
rimIntensityEl.addEventListener('input', () => {
  document.querySelector('#rim-intensity-val').textContent = parseFloat(rimIntensityEl.value).toFixed(1);
  updateLighting();
});

// Background
bgModeEl.addEventListener('change', updateBackground);
bgInputEl.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  new THREE.TextureLoader().load(url, (tex) => {
    URL.revokeObjectURL(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    if (customBgTexture) customBgTexture.dispose();
    customBgTexture = tex;
    bgModeEl.value = 'custom';
    btnClearBg.hidden = false;
    updateBackground();
    setStatus(`Fondo cargado: ${file.name}`);
  });
});

btnClearBg.addEventListener('click', () => {
  if (customBgTexture) {
    customBgTexture.dispose();
    customBgTexture = null;
  }
  bgModeEl.value = 'studio-dark';
  btnClearBg.hidden = true;
  updateBackground();
});

// Viewport HUD buttons
btnResetCam.addEventListener('click', () => {
  camera.position.set(0.82, 1.12, 3.15);
  controls.target.set(0, 0.92, 0);
  controls.update();
});

btnTurntable.addEventListener('click', () => {
  turntableEnabled = !turntableEnabled;
  btnTurntable.classList.toggle('active', turntableEnabled);
});

btnWireframe.addEventListener('click', () => {
  wireframeEnabled = !wireframeEnabled;
  btnWireframe.classList.toggle('active', wireframeEnabled);
  if (currentPhotoHuman) {
    currentPhotoHuman.material.wireframe = wireframeEnabled;
    currentPhotoHuman.skeletonHelper.visible = wireframeEnabled;
  }
  if (currentRpCharacter) {
    currentRpCharacter.setWireframe(wireframeEnabled);
  }
});

btnExportPng.addEventListener('click', () => exportPNG(false));
btnExportPngAlpha.addEventListener('click', () => exportPNG(true));
btnRecordVideo.addEventListener('click', toggleVideoRecording);

// Range slider progressive fallback for browsers without accent-color
if (!CSS.supports('accent-color', 'auto')) {
  document.querySelectorAll('input[type="range"]').forEach((slider) => {
    const sync = () => {
      const min = parseFloat(slider.min || 0);
      const max = parseFloat(slider.max || 100);
      const pct = ((parseFloat(slider.value) - min) / (max - min)) * 100;
      slider.style.setProperty('--progress', `${pct}%`);
    };
    slider.addEventListener('input', sync);
    sync();
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function createStudioFloorDisc() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 512;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(256, 256, 20, 256, 256, 250);
  grad.addColorStop(0, 'rgba(148, 163, 184, 0.35)');
  grad.addColorStop(0.65, 'rgba(148, 163, 184, 0.12)');
  grad.addColorStop(1, 'rgba(148, 163, 184, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle architectural scale ring
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(256, 256, 175, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    opacity: 0.45,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 3.6), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.001;
  return mesh;
}

function createContactShadowDecal() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(128, 128, 8, 128, 128, 120);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.52)');
  grad.addColorStop(0.5, 'rgba(0, 0, 0, 0.18)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.002;
  return mesh;
}

function createSkyGradientTexture() {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 512;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, '#4f8bd6');
  g.addColorStop(0.55, '#b8d7f5');
  g.addColorStop(0.72, '#e8dfd5');
  g.addColorStop(1, '#9ca3af');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function getActionLabel(id) {
  return {
    idle: 'Quieto / Respira',
    walk: 'Caminando',
    dance: 'Bailando',
    wave: 'Saludando',
    present: 'Presentando',
    jog: 'Trotando',
  }[id] || id;
}

function showLoading(text) {
  loadingText.textContent = text;
  loadingOverlay.hidden = false;
}

function hideLoading() {
  loadingOverlay.hidden = true;
}

function setStatus(text) {
  hudStatusText.textContent = text;
}

// ── Responsive Resize & Animation Loop (THREE.Timer r187) ────────────────────
function handleResize() {
  const rect = viewportWrap.getBoundingClientRect();
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

new ResizeObserver(handleResize).observe(viewportWrap);
handleResize();

const timer = new THREE.Timer();
timer.connect(document);

renderer.setAnimationLoop(() => {
  timer.update();
  const dt = Math.min(Math.max(timer.getDelta(), 0), 0.1);

  if (currentPhotoHuman) {
    currentPhotoHuman.animator.update(dt);
    if (turntableEnabled) {
      currentPhotoHuman.group.rotation.y += dt * 0.65;
    }
  }
  if (currentRpCharacter) {
    currentRpCharacter.update(dt);
    if (turntableEnabled) {
      currentRpCharacter.group.rotation.y += dt * 0.65;
    }
  }

  controls.update();
  renderer.render(scene, camera);
});

// ── Initial Boot ─────────────────────────────────────────────────────────────
updateLighting();
updateBackground();
loadDemoPhoto();
