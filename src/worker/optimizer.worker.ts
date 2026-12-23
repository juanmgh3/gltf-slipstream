// Comlink-exposed module worker: the only bridge between the UI island and the
// optimizer core. Thin by design — all behavior lives in src/optimizer/.
// The island obtains `onProgress` callbacks via Comlink.proxy and transfers the
// input ArrayBuffer here; the optimized GLB is transferred back, so model bytes
// are never copied across the thread boundary.

import * as Comlink from 'comlink';
import { analyzeDocument } from '../optimizer/analyze';
import { sampleCloud } from '../optimizer/cloud';
import { createWebIO } from '../optimizer/draco';
import { optimizeModel } from '../optimizer/optimize';
import { readModel } from '../optimizer/read';
import type { ModelReport, OptimizeResult, OptimizeSettings, PointCloud, Progress } from '../optimizer/types';

export interface OptimizerWorkerApi {
  analyze(glb: ArrayBuffer, fileName: string): Promise<{ report: ModelReport; cloud: PointCloud }>;
  optimize(
    glb: ArrayBuffer,
    settings: OptimizeSettings,
    onProgress: (progress: Progress) => void,
  ): Promise<OptimizeResult>;
  thumbnails(glb: ArrayBuffer, ids: string[]): Promise<Record<string, Blob>>;
}

// Longest side of a band thumbnail: the band draws them at up to 112 CSS px.
const THUMB_SIZE = 224;

// One WebIO (and one DRACO wasm init) per worker lifetime, shared by analyze calls.
let ioPromise: ReturnType<typeof createWebIO> | undefined;
const getIO = () => (ioPromise ??= createWebIO());

const api: OptimizerWorkerApi = {
  async analyze(glb, fileName) {
    const io = await getIO();
    const doc = await readModel(io, new Uint8Array(glb));
    const report = analyzeDocument(doc, { fileName, byteLength: glb.byteLength });
    const heaviest = [...report.textures].sort((a, b) => b.byteLength - a.byteLength).slice(0, 6);
    const cloud = sampleCloud(doc, heaviest);
    return Comlink.transfer({ report, cloud }, [cloud.points.buffer, ...Object.values(cloud.parts).map((p) => p.buffer)]);
  },

  async optimize(glb, settings, onProgress) {
    const result = await optimizeModel(glb, settings, onProgress);
    return Comlink.transfer(result, [result.glb]);
  },

  // Keyed by TextureInfo.id, only for the ids asked. A texture the browser
  // cannot decode (KTX2) is left out and the band draws a plain square for it.
  async thumbnails(glb, ids) {
    const io = await getIO();
    const doc = await readModel(io, new Uint8Array(glb));
    const thumbs: Record<string, Blob> = {};
    for (const [index, texture] of doc.getRoot().listTextures().entries()) {
      const image = texture.getImage();
      if (!image || !ids.includes(String(index))) continue;
      try {
        const blob = new Blob([image as Uint8Array<ArrayBuffer>], { type: texture.getMimeType() });
        const bitmap = await createImageBitmap(blob);
        const scale = Math.min(1, THUMB_SIZE / Math.max(bitmap.width, bitmap.height));
        const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d')!;
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        thumbs[String(index)] = await canvas.convertToBlob({ type: 'image/webp' });
      } catch {
        // Undecodable here: no thumbnail.
      }
    }
    return thumbs;
  },
};

Comlink.expose(api);
