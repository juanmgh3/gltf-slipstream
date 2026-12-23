import type { Document, Material } from '@gltf-transform/core';
import type { PointCloud, TextureInfo } from './types';

const MAX_TRIANGLES = 400_000;
export const CLOUD_POINTS = 7600;
const PART_POINTS = 420;
const TRIANGLES = 4;

interface Soup {
  corners: Float32Array; // nine floats per triangle, world space
  areas: Float32Array;
  materials: (Material | null)[];
  owner: Uint32Array; // index into `materials`, per triangle
}

export function sampleCloud(doc: Document, textures: TextureInfo[]): PointCloud {
  const soup = collectTriangles(doc);
  const center: [number, number, number] = [0, 0, 0];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.corners.length; i++) {
    min[i % 3] = Math.min(min[i % 3], soup.corners[i]);
    max[i % 3] = Math.max(max[i % 3], soup.corners[i]);
  }
  for (let k = 0; k < 3; k++) center[k] = (min[k] + max[k]) / 2;
  let radius = 0;
  for (let i = 0; i < soup.corners.length; i += 3) {
    radius = Math.max(
      radius,
      Math.hypot(soup.corners[i] - center[0], soup.corners[i + 1] - center[1], soup.corners[i + 2] - center[2]),
    );
  }

  const all = doc.getRoot().listTextures();
  const parts: PointCloud['parts'] = {};
  const materials: PointCloud['materials'] = {};
  const order = doc.getRoot().listMaterials();
  for (const { id } of textures) {
    const texture = all[Number(id)];
    const users = new Set(
      soup.materials.flatMap((material, index) =>
        material && doc.getGraph().listChildEdges(material).some((edge) => edge.getChild() === texture) ? [index] : [],
      ),
    );
    materials[id] = [...users].map((slot) => ({
      index: order.indexOf(soup.materials[slot]!),
      name: soup.materials[slot]!.getName(),
    }));
    parts[id] = sample(soup, PART_POINTS, (owner) => users.has(owner));
  }
  return { points: sample(soup, CLOUD_POINTS, () => true), center, radius, minY: min[1], maxY: max[1], parts, materials };
}

function collectTriangles(doc: Document): Soup {
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const draws: { matrix: number[]; mesh: NonNullable<ReturnType<typeof root.listMeshes>[number]> }[] = [];
  scene?.traverse((node) => {
    const mesh = node.getMesh();
    if (mesh) draws.push({ matrix: node.getWorldMatrix(), mesh });
  });

  let total = 0;
  for (const { mesh } of draws) {
    for (const primitive of mesh.listPrimitives()) {
      if (primitive.getMode() !== TRIANGLES) continue;
      const corners = primitive.getAttribute('POSITION') && (primitive.getIndices() ?? primitive.getAttribute('POSITION'));
      total += Math.floor((corners?.getCount() ?? 0) / 3);
    }
  }
  const stride = Math.max(1, Math.ceil(total / MAX_TRIANGLES));

  const corners: number[] = [];
  const areas: number[] = [];
  const owner: number[] = [];
  const materials: (Material | null)[] = [];
  const v = [0, 0, 0];
  for (const { matrix: m, mesh } of draws) {
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute('POSITION');
      if (primitive.getMode() !== TRIANGLES || !position) continue;
      const indices = primitive.getIndices();
      const count = (indices ?? position).getCount();
      const material = primitive.getMaterial();
      let slot = materials.indexOf(material);
      if (slot < 0) slot = materials.push(material) - 1;
      for (let t = 0; t + 2 < count; t += 3 * stride) {
        const at = corners.length;
        for (let c = 0; c < 3; c++) {
          position.getElement(indices ? indices.getScalar(t + c) : t + c, v);
          for (let k = 0; k < 3; k++) corners.push(m[k] * v[0] + m[4 + k] * v[1] + m[8 + k] * v[2] + m[12 + k]);
        }
        const [nx, ny, nz] = cross(corners, at);
        areas.push(Math.hypot(nx, ny, nz) / 2);
        owner.push(slot);
      }
    }
  }
  return { corners: Float32Array.from(corners), areas: Float32Array.from(areas), materials, owner: Uint32Array.from(owner) };
}

function cross(c: ArrayLike<number>, at: number): [number, number, number] {
  const ax = c[at + 3] - c[at], ay = c[at + 4] - c[at + 1], az = c[at + 5] - c[at + 2];
  const bx = c[at + 6] - c[at], by = c[at + 7] - c[at + 1], bz = c[at + 8] - c[at + 2];
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

// Position and unit normal, six floats per point, spread evenly over the area.
function sample({ corners, areas, owner }: Soup, count: number, wanted: (owner: number) => boolean): Float32Array {
  let area = 0;
  for (let t = 0; t < areas.length; t++) if (wanted(owner[t])) area += areas[t];
  if (area === 0) return new Float32Array(0);
  const out = new Float32Array(count * 6);
  const step = area / count;
  let filled = 0;
  let due = step * Math.random();
  let walked = 0;
  for (let t = 0; t < areas.length && filled < count; t++) {
    if (!wanted(owner[t])) continue;
    walked += areas[t];
    while (walked > due && filled < count) {
      const at = t * 9;
      let u = Math.random();
      let w = Math.random();
      if (u + w > 1) [u, w] = [1 - u, 1 - w];
      const n = cross(corners, at);
      const length = Math.hypot(...n) || 1;
      for (let k = 0; k < 3; k++) {
        const a = corners[at + k];
        out[filled * 6 + k] = a + u * (corners[at + 3 + k] - a) + w * (corners[at + 6 + k] - a);
        out[filled * 6 + 3 + k] = n[k] / length;
      }
      filled++;
      due += step;
    }
  }
  return out.subarray(0, filled * 6).slice();
}
