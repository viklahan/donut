// Real-time in-browser traffic object detection engine powered by TensorFlow.js + COCO-SSD (Apache-2.0).
// Lazily loads once per session and shares a single WebGL/CPU model across active monitors.

const TRAFFIC_CLASSES = new Map([
  ['car', 'Car'],
  ['truck', 'Truck'],
  ['bus', 'Bus'],
  ['motorcycle', 'Moto'],
  ['bicycle', 'Bike'],
  ['person', 'Person'],
]);

let modelPromise = null;

export async function loadTrafficModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      const tf = await import('@tensorflow/tfjs');
      await tf.ready();
      const cocoSsd = await import('@tensorflow-models/coco-ssd');
      return cocoSsd.load({ base: 'lite_mobilenet_v2' });
    })().catch((err) => {
      modelPromise = null;
      throw err;
    });
  }
  return modelPromise;
}

/**
 * Run object detection on an active <video> or <canvas> element.
 * Returns normalized bounding boxes (0..1) filtered to roadway vehicle/pedestrian classes.
 */
export async function detectTrafficFrame(mediaEl, minScore = 0.35) {
  if (!mediaEl) return { detections: [], corsBlocked: false };
  const w = mediaEl.videoWidth || mediaEl.width || 0;
  const h = mediaEl.videoHeight || mediaEl.height || 0;
  if (w < 16 || h < 16) return { detections: [], corsBlocked: false };

  try {
    const model = await loadTrafficModel();
    const raw = await model.detect(mediaEl, 24, minScore);
    const detections = raw
      .filter((p) => TRAFFIC_CLASSES.has(p.class) && p.score >= minScore)
      .map((p, idx) => {
        const [x, y, bw, bh] = p.bbox;
        return {
          id: `${p.class}-${idx}`,
          rawClass: p.class,
          label: TRAFFIC_CLASSES.get(p.class) || p.class,
          score: p.score,
          nx: Math.max(0, x / w),
          ny: Math.max(0, y / h),
          nw: Math.min(1, bw / w),
          nh: Math.min(1, bh / h),
        };
      });
    return { detections, corsBlocked: false };
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (/tainted|cross-origin|security/i.test(msg)) {
      return { detections: [], corsBlocked: true };
    }
    return { detections: [], corsBlocked: false };
  }
}

/**
 * Paint Swiss Transit Atlas detection boxes onto a 2D overlay canvas.
 * Matches object-fit: contain or cover letterboxing so boxes align accurately over moving vehicles.
 */
export function drawTrafficBoxes(ctx, canvasW, canvasH, detections, {
  sourceW = 16,
  sourceH = 9,
  fit = 'contain',
} = {}) {
  ctx.clearRect(0, 0, canvasW, canvasH);
  if (!detections || detections.length === 0 || canvasW < 10 || canvasH < 10) return;

  // Compute media rect inside canvas matching CSS object-fit
  const srcRatio = sourceW / Math.max(1, sourceH);
  const dstRatio = canvasW / Math.max(1, canvasH);
  let drawW = canvasW;
  let drawH = canvasH;
  let offX = 0;
  let offY = 0;

  if (fit === 'contain') {
    if (srcRatio > dstRatio) {
      drawW = canvasW;
      drawH = canvasW / srcRatio;
      offY = (canvasH - drawH) / 2;
    } else {
      drawH = canvasH;
      drawW = canvasH * srcRatio;
      offX = (canvasW - drawW) / 2;
    }
  } else {
    if (srcRatio > dstRatio) {
      drawH = canvasH;
      drawW = canvasH * srcRatio;
      offX = (canvasW - drawW) / 2;
    } else {
      drawW = canvasW;
      drawH = canvasW / srcRatio;
      offY = (canvasH - drawH) / 2;
    }
  }

  ctx.save();
  ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
  ctx.textBaseline = 'top';

  for (const d of detections) {
    const x = Math.round(offX + d.nx * drawW);
    const y = Math.round(offY + d.ny * drawH);
    const bw = Math.max(18, Math.round(d.nw * drawW));
    const bh = Math.max(14, Math.round(d.nh * drawH));

    const isHeavy = d.rawClass === 'truck' || d.rawClass === 'bus';
    const isPerson = d.rawClass === 'person';
    const stroke = isPerson ? '#FF7B8A' : isHeavy ? '#F6ECE2' : '#FF9EC0';

    // Crisp outer bounding box
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, bw, bh);

    // Subtle translucent fill so moving vehicles stay legible
    ctx.fillStyle = isPerson
      ? 'rgba(255, 123, 138, 0.14)'
      : isHeavy
        ? 'rgba(246, 236, 226, 0.10)'
        : 'rgba(255, 158, 192, 0.12)';
    ctx.fillRect(x, y, bw, bh);

    // Solid espresso-ink label tag header
    const text = `${d.label} ${Math.round(d.score * 100)}%`;
    const tw = ctx.measureText(text).width;
    const tagH = 18;
    const tagW = Math.ceil(tw + 10);
    const tagY = y >= tagH + 2 ? y - tagH : y + 1;

    ctx.fillStyle = stroke;
    ctx.fillRect(x, tagY, tagW, tagH);

    ctx.fillStyle = '#17120F';
    ctx.fillText(text, x + 5, tagY + 3);
  }

  ctx.restore();
}
