import { describe, it, expect } from 'vitest';
import { Document, NodeIO, Primitive } from '@gltf-transform/core';
import { analyzeDocument } from '../../src/optimizer/analyze';
import { CLOUD_POINTS, sampleCloud } from '../../src/optimizer/cloud';
import { linesGlb, solidPNG } from '../fixtures/generate';

const QUAD = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);

// A 1x1 textured quad moved to x = 10, and a plain one scaled to 3x3 at the origin.
function twoQuads() {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  const texture = doc.createTexture('paint').setMimeType('image/png').setImage(solidPNG(8, 200, 40, 40));
  const plain = doc.createMaterial('plain');
  const painted = doc.createMaterial('painted').setBaseColorTexture(texture);
  for (const [material, move, scale] of [
    [plain, 0, 3],
    [painted, 10, 1],
  ] as const) {
    const primitive = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(QUAD).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2, 0, 2, 3])).setBuffer(buffer))
      .setMaterial(material);
    scene.addChild(
      doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive)).setTranslation([move, 0, 0]).setScale([scale, scale, scale]),
    );
  }
  return doc;
}

const cloudOf = (doc: Document) =>
  sampleCloud(doc, analyzeDocument(doc, { fileName: 'model.glb', byteLength: 0 }).textures);

const rows = (points: Float32Array) =>
  Array.from({ length: points.length / 6 }, (_, i) => [...points.subarray(i * 6, i * 6 + 6)]);

const onPainted = ([x, y, z]: number[]) => x >= 10 && x <= 11 && y >= 0 && y <= 1 && z === 0;
const onPlain = ([x, y, z]: number[]) => x >= 0 && x <= 3 && y >= 0 && y <= 3 && z === 0;

describe('sampleCloud', () => {
  it('Scenario: the cloud sits on the model — in world space, more points where there is more surface', () => {
    const cloud = cloudOf(twoQuads());
    const points = rows(cloud.points);
    expect(points.length).toBeGreaterThan(CLOUD_POINTS * 0.99);
    expect(points.every((point) => onPainted(point) || onPlain(point))).toBe(true);
    // 9 of the 10 units of area are the plain quad.
    expect(points.filter(onPlain).length / points.length).toBeCloseTo(0.9, 2);
    for (const [, , , nx, ny, nz] of points) expect([nx, ny, nz]).toEqual([0, 0, 1]);
    expect(cloud.center).toEqual([5.5, 1.5, 0]);
    expect(cloud.radius).toBeCloseTo(Math.hypot(5.5, 1.5), 5);
    expect([cloud.minY, cloud.maxY]).toEqual([0, 3]);
  });

  it('Scenario: the cloud sits on the model — a texture only marks the pieces that use it', () => {
    const cloud = cloudOf(twoQuads());
    const part = rows(cloud.parts['0']);
    expect(part.length).toBeGreaterThan(300);
    expect(part.every(onPainted)).toBe(true);
    expect(cloud.materials['0']).toEqual([{ index: 1, name: 'painted' }]);
  });

  it('Scenario: nothing to sample — a model without triangles gives an empty cloud', async () => {
    const cloud = cloudOf(await new NodeIO().readBinary(await linesGlb()));
    expect(cloud.points).toHaveLength(0);
  });

  it('skips a primitive that has no positions', () => {
    const doc = twoQuads();
    doc.getRoot().listMeshes()[0].addPrimitive(doc.createPrimitive().setMode(Primitive.Mode.TRIANGLES));
    const points = rows(cloudOf(doc).points);
    expect(points.length).toBeGreaterThan(CLOUD_POINTS * 0.99);
    expect(points.every((point) => onPainted(point) || onPlain(point))).toBe(true);
  });
});
