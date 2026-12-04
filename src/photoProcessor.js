import * as THREE from 'three';

/**
 * Processes an uploaded person photo into:
 * - Clean alpha-cutout diffuse texture (with edge color dilation to prevent dark halos)
 * - Tangent-space PBR normal map (from clothing folds & facial relief)
 * - PBR roughness map (matte fabric vs realistic satin skin & hair)
 * - Distance-transform thickness map for 3D volumetric sculpting
 */
export function processPersonPhoto(img, options = {}) {
  const {
    cutoutMode = 'auto',
    tolerance = 36,
    feather = 3,
    maxDim = 1024,
  } = options;

  // 1. Scale image to working resolution
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
  const w = Math.max(64, Math.round((img.naturalWidth || img.width) * scale));
  const h = Math.max(64, Math.round((img.naturalHeight || img.height) * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  srcCtx.drawImage(img, 0, 0, w, h);

  const imgData = srcCtx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // 2. Compute alpha mask
  const alphaMask = new Float32Array(w * h);

  if (cutoutMode === 'none') {
    alphaMask.fill(1);
  } else if (cutoutMode === 'alpha') {
    for (let i = 0; i < w * h; i++) {
      alphaMask[i] = data[i * 4 + 3] / 255;
    }
  } else if (cutoutMode === 'chroma-green') {
    const tol = tolerance / 100;
    for (let i = 0; i < w * h; i++) {
      const r = data[i * 4] / 255;
      const g = data[i * 4 + 1] / 255;
      const b = data[i * 4 + 2] / 255;
      const greenness = g - Math.max(r, b);
      if (greenness > 0.12 - tol * 0.08 && g > 0.22) {
        const a = Math.max(0, Math.min(1, 1 - (greenness - (0.06 - tol * 0.04)) * 5));
        alphaMask[i] = a;
        // Despill green fringe
        if (a < 0.95) {
          data[i * 4 + 1] = Math.round(Math.min(g, (r + b) * 0.52) * 255);
        }
      } else {
        alphaMask[i] = 1;
      }
    }
  } else {
    // 'auto': check if image already has meaningful transparency
    let transparentPixels = 0;
    for (let i = 0; i < w * h; i += 4) {
      if (data[i * 4 + 3] < 240) transparentPixels++;
    }
    if (transparentPixels > (w * h) * 0.02) {
      for (let i = 0; i < w * h; i++) {
        alphaMask[i] = data[i * 4 + 3] / 255;
      }
    } else {
      computeAutoEdgeCutout(data, w, h, tolerance, alphaMask);
    }
  }

  // 2b. Keep largest connected foreground component & erode 1px fringe in 'auto' mode
  if (cutoutMode === 'auto') {
    keepLargestComponent(alphaMask, w, h);
    erodeMask(alphaMask, w, h, 1);
  }

  // 3. Soft feather on alpha edges
  if (feather > 0 && cutoutMode !== 'none') {
    featherMask(alphaMask, w, h, feather);
  }

  // 4. Find tight bounding box of the person
  let minX = w, minY = h, maxX = 0, maxY = 0;
  let fgCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (alphaMask[y * w + x] > 0.18) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        fgCount++;
      }
    }
  }

  // Fallback if cutout removed almost everything
  if (fgCount < w * h * 0.015) {
    alphaMask.fill(1);
    minX = 0; minY = 0; maxX = w - 1; maxY = h - 1;
  }

  // Add small padding around person
  const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.03);
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad);
  maxY = Math.min(h - 1, maxY + pad);

  const cw = Math.max(32, maxX - minX + 1);
  const ch = Math.max(32, maxY - minY + 1);

  // 5. Build cropped RGBA & alpha arrays
  const cropRGBA = new Uint8ClampedArray(cw * ch * 4);
  const cropAlpha = new Float32Array(cw * ch);

  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((minY + y) * w + (minX + x));
      const di = (y * cw + x);
      const a = alphaMask[si];
      cropAlpha[di] = a;
      cropRGBA[di * 4] = data[si * 4];
      cropRGBA[di * 4 + 1] = data[si * 4 + 1];
      cropRGBA[di * 4 + 2] = data[si * 4 + 2];
      cropRGBA[di * 4 + 3] = Math.round(a * 255);
    }
  }

  // Dilate RGB colors outward into transparent pixels to avoid dark/white seam halos
  dilateEdgeColors(cropRGBA, cw, ch, 4);

  // Subtle photographic contrast & color-depth enhancement so skin & fabrics look rich under PBR light
  enhancePhotographicDepth(cropRGBA, cw, ch);

  // 6. Create diffuse canvas
  const diffuseCanvas = document.createElement('canvas');
  diffuseCanvas.width = cw;
  diffuseCanvas.height = ch;
  const dCtx = diffuseCanvas.getContext('2d');
  dCtx.putImageData(new ImageData(cropRGBA, cw, ch), 0, 0);

  // 7. Compute distance transform (thickness field for 3D volumetric body shape)
  const thickness = computeDistanceField(cropAlpha, cw, ch);

  // 8. Synthesize PBR Normal Map (Sobel surface folds + smooth silhouette curvature)
  const normalCanvas = synthesizeNormalMap(cropRGBA, thickness, cw, ch);

  // 9. Synthesize PBR Roughness Map (matte fabric vs natural skin & hair)
  const roughnessCanvas = synthesizeRoughnessMap(cropRGBA, cropAlpha, cw, ch);

  // 10. Convert to Three.js textures with proper color spaces
  const diffuseTex = new THREE.CanvasTexture(diffuseCanvas);
  diffuseTex.colorSpace = THREE.SRGBColorSpace;
  diffuseTex.anisotropy = 8;
  diffuseTex.needsUpdate = true;

  const normalTex = new THREE.CanvasTexture(normalCanvas);
  normalTex.colorSpace = THREE.NoColorSpace;
  normalTex.anisotropy = 4;
  normalTex.needsUpdate = true;

  const roughnessTex = new THREE.CanvasTexture(roughnessCanvas);
  roughnessTex.colorSpace = THREE.NoColorSpace;
  roughnessTex.anisotropy = 4;
  roughnessTex.needsUpdate = true;

  return {
    width: cw,
    height: ch,
    aspect: cw / ch,
    diffuseCanvas,
    diffuseTex,
    normalTex,
    roughnessTex,
    alphaField: cropAlpha,
    thicknessField: thickness,
  };
}

/**
 * Edge-seeded BFS flood-fill background removal with adaptive border color clustering.
 */
function computeAutoEdgeCutout(data, w, h, tolerance, outMask) {
  outMask.fill(1);
  const visited = new Uint8Array(w * h);

  // Sample border colors along top, left, right edges (skip bottom where shoes may touch)
  const borderSamples = [];
  const step = Math.max(1, Math.floor(Math.min(w, h) / 40));
  for (let x = 0; x < w; x += step) {
    borderSamples.push(getRGB(data, x, 0, w));
    borderSamples.push(getRGB(data, x, 2, w));
  }
  for (let y = 0; y < Math.floor(h * 0.88); y += step) {
    borderSamples.push(getRGB(data, 0, y, w));
    borderSamples.push(getRGB(data, w - 1, y, w));
  }

  // Median-like reference border color
  let avgR = 0, avgG = 0, avgB = 0;
  for (const s of borderSamples) {
    avgR += s[0]; avgG += s[1]; avgB += s[2];
  }
  avgR /= borderSamples.length;
  avgG /= borderSamples.length;
  avgB /= borderSamples.length;

  const tolSq = tolerance * tolerance * 3.2;
  const localTolSq = (tolerance * 0.72) * (tolerance * 0.72) * 3.0;

  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;

  const enqueue = (idx) => {
    if (!visited[idx]) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  // Seed from image borders
  for (let x = 0; x < w; x++) {
    enqueue(x);
    enqueue((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    enqueue(y * w);
    enqueue(y * w + (w - 1));
  }

  const dirs = [-1, 1, -w, w];

  while (head < tail) {
    const idx = queue[head++];
    const p4 = idx * 4;
    const r = data[p4], g = data[p4 + 1], b = data[p4 + 2];

    const dGlobal = (r - avgR) ** 2 + (g - avgG) ** 2 + (b - avgB) ** 2;
    const isBorder = (idx < w || idx >= (h - 1) * w || idx % w === 0 || idx % w === w - 1);

    if (dGlobal <= tolSq || isBorder) {
      outMask[idx] = 0;
      const x = idx % w;
      const y = (idx - x) / w;

      for (let d = 0; d < 4; d++) {
        const nIdx = idx + dirs[d];
        if (nIdx < 0 || nIdx >= w * h || visited[nIdx]) continue;
        if (d === 0 && x === 0) continue;
        if (d === 1 && x === w - 1) continue;

        const n4 = nIdx * 4;
        const nr = data[n4], ng = data[n4 + 1], nb = data[n4 + 2];
        const dLocal = (nr - r) ** 2 + (ng - g) ** 2 + (nb - b) ** 2;
        const dGlobN = (nr - avgR) ** 2 + (ng - avgG) ** 2 + (nb - avgB) ** 2;

        if (dGlobN <= tolSq || (dLocal <= localTolSq && dGlobN <= tolSq * 2.4)) {
          visited[nIdx] = 1;
          queue[tail++] = nIdx;
        }
      }
    }
  }
}

function getRGB(data, x, y, w) {
  const i = (y * w + x) * 4;
  return [data[i], data[i + 1], data[i + 2]];
}

/**
 * Retains only the largest connected foreground island (the person), discarding
 * detached specks, watermarks, or stray background islands.
 */
function keepLargestComponent(mask, w, h) {
  const n = w * h;
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  let bestLabel = 0;
  let bestCount = 0;
  let currentLabel = 0;

  for (let i = 0; i < n; i++) {
    if (mask[i] <= 0.35 || labels[i] !== 0) continue;
    currentLabel++;
    let head = 0, tail = 0;
    labels[i] = currentLabel;
    queue[tail++] = i;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x > 0 && mask[idx - 1] > 0.35 && labels[idx - 1] === 0) {
        labels[idx - 1] = currentLabel; queue[tail++] = idx - 1;
      }
      if (x < w - 1 && mask[idx + 1] > 0.35 && labels[idx + 1] === 0) {
        labels[idx + 1] = currentLabel; queue[tail++] = idx + 1;
      }
      if (y > 0 && mask[idx - w] > 0.35 && labels[idx - w] === 0) {
        labels[idx - w] = currentLabel; queue[tail++] = idx - w;
      }
      if (y < h - 1 && mask[idx + w] > 0.35 && labels[idx + w] === 0) {
        labels[idx + w] = currentLabel; queue[tail++] = idx + w;
      }
    }

    if (tail > bestCount) {
      bestCount = tail;
      bestLabel = currentLabel;
    }
  }

  if (bestLabel > 0) {
    for (let i = 0; i < n; i++) {
      if (labels[i] !== bestLabel) mask[i] = 0;
    }
  }
}

function erodeMask(mask, w, h, radius) {
  const src = new Float32Array(mask);
  for (let y = radius; y < h - radius; y++) {
    for (let x = radius; x < w - radius; x++) {
      const i = y * w + x;
      if (src[i] === 0) continue;
      const m = Math.min(src[i], src[i - 1], src[i + 1], src[i - w], src[i + w]);
      mask[i] = m;
    }
  }
}

function enhancePhotographicDepth(rgba, w, h) {
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    if (rgba[p + 3] === 0) continue;
    let r = rgba[p] / 255;
    let g = rgba[p + 1] / 255;
    let b = rgba[p + 2] / 255;

    // Gentle S-curve contrast + slight midtone grounding (prevents washed-out/ghostly look)
    const curve = (v) => Math.max(0, Math.min(1, Math.pow(v, 1.12) * 0.96));
    r = curve(r);
    g = curve(g);
    b = curve(b);

    // Subtle vibrance boost (+10%)
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    r = Math.max(0, Math.min(1, lum + (r - lum) * 1.10));
    g = Math.max(0, Math.min(1, lum + (g - lum) * 1.10));
    b = Math.max(0, Math.min(1, lum + (b - lum) * 1.10));

    rgba[p] = Math.round(r * 255);
    rgba[p + 1] = Math.round(g * 255);
    rgba[p + 2] = Math.round(b * 255);
  }
}

function featherMask(mask, w, h, radius) {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);

  // Horizontal box blur
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let sum = 0, count = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      for (let k = x0; k <= x1; k++) {
        sum += mask[row + k];
        count++;
      }
      tmp[row + x] = sum / count;
    }
  }

  // Vertical box blur + keep solid core intact
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0, count = 0;
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(h - 1, y + r);
      for (let k = y0; k <= y1; k++) {
        sum += tmp[k * w + x];
        count++;
      }
      const blurred = sum / count;
      // Preserve interior opacity while softening edges
      mask[y * w + x] = mask[y * w + x] > 0.5
        ? Math.min(1, blurred * 1.15)
        : Math.max(0, blurred * 0.85);
    }
  }
}

function dilateEdgeColors(rgba, w, h, passes) {
  const copy = new Uint8ClampedArray(rgba);
  for (let p = 0; p < passes; p++) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        if (copy[i + 3] > 20) continue;
        let r = 0, g = 0, b = 0, n = 0;
        const neighbors = [i - 4, i + 4, i - w * 4, i + w * 4];
        for (const ni of neighbors) {
          if (copy[ni + 3] > 30) {
            r += copy[ni];
            g += copy[ni + 1];
            b += copy[ni + 2];
            n++;
          }
        }
        if (n > 0) {
          rgba[i] = Math.round(r / n);
          rgba[i + 1] = Math.round(g / n);
          rgba[i + 2] = Math.round(b / n);
        }
      }
    }
    copy.set(rgba);
  }
}

/**
 * Fast two-pass chamfer distance transform normalized to [0, 1] for volumetric body extrusion.
 */
function computeDistanceField(alpha, w, h) {
  const dist = new Float32Array(w * h);
  const INF = 1e6;

  for (let i = 0; i < w * h; i++) {
    dist[i] = alpha[i] > 0.35 ? INF : 0;
  }

  // Forward pass
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (dist[i] === 0) continue;
      let m = dist[i];
      if (dist[i - 1] + 1 < m) m = dist[i - 1] + 1;
      if (dist[i - w] + 1 < m) m = dist[i - w] + 1;
      if (dist[i - w - 1] + 1.414 < m) m = dist[i - w - 1] + 1.414;
      if (dist[i - w + 1] + 1.414 < m) m = dist[i - w + 1] + 1.414;
      dist[i] = m;
    }
  }

  // Backward pass
  let maxDist = 1;
  for (let y = h - 2; y >= 1; y--) {
    for (let x = w - 2; x >= 1; x--) {
      const i = y * w + x;
      if (dist[i] === 0) continue;
      let m = dist[i];
      if (dist[i + 1] + 1 < m) m = dist[i + 1] + 1;
      if (dist[i + w] + 1 < m) m = dist[i + w] + 1;
      if (dist[i + w + 1] + 1.414 < m) m = dist[i + w + 1] + 1.414;
      if (dist[i + w - 1] + 1.414 < m) m = dist[i + w - 1] + 1.414;
      dist[i] = m;
      if (m < INF && m > maxDist) maxDist = m;
    }
  }

  // Normalize with organic rounded profile (sqrt gives cylindrical falloff)
  const cap = Math.max(8, Math.min(maxDist, w * 0.24));
  for (let i = 0; i < w * h; i++) {
    if (dist[i] >= INF) {
      dist[i] = 1;
    } else {
      const t = Math.min(1, dist[i] / cap);
      dist[i] = Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
    }
  }
  return dist;
}

function synthesizeNormalMap(rgba, thickness, w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const out = ctx.createImageData(w, h);
  const o = out.data;

  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    lum[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
  }

  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(w - 1, x + 1);

      // Sobel on photo luminance (fabric folds & fine details)
      const dLx =
        (lum[ym * w + xp] + 2 * lum[y * w + xp] + lum[yp * w + xp]) -
        (lum[ym * w + xm] + 2 * lum[y * w + xm] + lum[yp * w + xm]);
      const dLy =
        (lum[yp * w + xm] + 2 * lum[yp * w + x] + lum[yp * w + xp]) -
        (lum[ym * w + xm] + 2 * lum[ym * w + x] + lum[ym * w + xp]);

      // Gradient on volumetric thickness (organic rounded body curvature)
      const dTx = (thickness[y * w + xp] - thickness[y * w + xm]) * 1.4;
      const dTy = (thickness[yp * w + x] - thickness[ym * w + x]) * 1.4;

      const nx = -(dLx * 0.9 + dTx * 0.7);
      const ny = (dLy * 0.9 + dTy * 0.7);
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;

      const idx = (y * w + x) * 4;
      o[idx] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      o[idx + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      o[idx + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      o[idx + 3] = 255;
    }
  }

  ctx.putImageData(out, 0, 0);
  return canvas;
}

function synthesizeRoughnessMap(rgba, alpha, w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const out = ctx.createImageData(w, h);
  const o = out.data;

  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];

    // YCbCr skin detector: skin gets realistic satin roughness (~0.52), fabric stays matte (~0.84)
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    const isSkin = cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && r > 60;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

    let rough = 0.84;
    if (isSkin) {
      rough = 0.52 + lum * 0.08;
    } else if (lum < 0.18) {
      // Dark hair / shoes / leather
      rough = 0.56;
    } else {
      // Clothing weave variation
      rough = 0.78 + (1 - lum) * 0.14;
    }

    const v = Math.round(Math.max(0.25, Math.min(0.98, rough)) * 255);
    o[i * 4] = v;
    o[i * 4 + 1] = v;
    o[i * 4 + 2] = v;
    o[i * 4 + 3] = 255;
  }

  ctx.putImageData(out, 0, 0);
  return canvas;
}
