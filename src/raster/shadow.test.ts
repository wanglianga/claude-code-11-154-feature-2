import { describe, expect, it } from 'vitest';
import {
  buildShadowIndex,
  collectWorldTriangles,
  explainShadowPixel,
  geometryFingerprint,
  rayTriangleTest,
  runShadowPass,
  type WorldTriangle,
} from './shadow';
import { renderFrame } from './rasterizer';
import {
  buildPointLightScene,
  buildShadowStressScene,
  moveOccluderBetween,
  moveOccluderBeyondLight,
  rgb,
} from './scenes';
import type { PointLight, Scene, ShadowIndexMode, TriangleMesh } from './types';
import { identity } from './math';

const EPS = 1e-6;
const close3 = (a: number[], b: number[], eps = 1e-5) =>
  a.every((v, i) => Math.abs(v - b[i]) <= eps);

/** 用给定网格和灯位快速组装场景 */
function makeScene(meshes: TriangleMesh[], light: PointLight, eye = [0, -5.5, 2.2] as [number, number, number],
  target = [0, 0, 0.6] as [number, number, number], resolution = 64): Scene {
  return {
    meshes,
    camera: { eye, target, up: [0, 1, 0], fovYDeg: 60, aspect: 1, near: 0.1, far: 80 },
    resolution,
    background: rgb(0, 0, 0),
    pointLight: light,
  };
}

function tri(
  faceId: number,
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  meshId = 'm',
): WorldTriangle {
  return { faceId, meshId, a, b, c };
}

/** 在渲染帧里找回世界点最接近 target 的像素下标 */
function findPixelNearest(frame: { width: number; faceIdBuffer: Int32Array; betaBuffer: Float32Array },
  tris: WorldTriangle[], target: [number, number, number]): number {
  let best = -1;
  let bestD = Infinity;
  for (let pi = 0; pi < frame.width * frame.width; pi++) {
    const fid = frame.faceIdBuffer[pi];
    if (fid < 0) continue;
    const t = tris.find((x) => x.faceId === fid);
    if (!t) continue;
    const b0 = frame.betaBuffer[pi * 3], b1 = frame.betaBuffer[pi * 3 + 1], b2 = frame.betaBuffer[pi * 3 + 2];
    const P = [
      b0 * t.a[0] + b1 * t.b[0] + b2 * t.c[0],
      b0 * t.a[1] + b1 * t.b[1] + b2 * t.c[1],
      b0 * t.a[2] + b1 * t.b[2] + b2 * t.c[2],
    ];
    const d = (P[0] - target[0]) ** 2 + (P[1] - target[1]) ** 2 + (P[2] - target[2]) ** 2;
    if (d < bestD) { bestD = d; best = pi; }
  }
  return best;
}

describe('题目精确样例：P(0,0,0)、L(0,0,2)、z1 挡片应遮挡，移到 z3 不遮挡', () => {
  it('挡片在 z=1：原点接收像素被判定遮挡并只给环境色', () => {
    const scene = buildPointLightScene();
    const frame = renderFrame(scene, 'direct-bbox', 1, { shadowMode: 'bvh' });
    expect(frame.shadow).toBeDefined();
    const tris = collectWorldTriangles(scene);
    const pi = findPixelNearest(frame, tris, [0, 0, 0]);
    expect(pi).toBeGreaterThanOrEqual(0);
    expect(frame.shadow!.shadowedBuffer[pi]).toBe(1);
    expect(frame.shadow!.occluderBuffer[pi]).toBe(1); // 挡片面号
    // 只给环境色（每通道等于 ambient）
    const amb = scene.pointLight!.ambient;
    expect(frame.colorBuffer[pi * 3]).toBeCloseTo(amb.r, 6);
    expect(frame.colorBuffer[pi * 3 + 1]).toBeCloseTo(amb.g, 6);
    expect(frame.colorBuffer[pi * 3 + 2]).toBeCloseTo(amb.b, 6);
    // 首次遮挡参数 t≈0.5（z1 位于 z0 与 z2 中点）
    expect(frame.shadow!.occluderTBuffer[pi]).toBeCloseTo(0.5, 5);
  });

  it('挡片移到 z=3（灯另一侧、线段之外）：不遮挡', () => {
    const scene = moveOccluderBeyondLight(buildPointLightScene());
    const frame = renderFrame(scene, 'direct-bbox', 2, { shadowMode: 'bvh' });
    const tris = collectWorldTriangles(scene);
    const pi = findPixelNearest(frame, tris, [0, 0, 0]);
    expect(frame.shadow!.shadowedBuffer[pi]).toBe(0);
    expect(frame.shadow!.occluderBuffer[pi]).toBe(-1);
  });

  it('挡片移回 z=1 后再次遮挡（移动可逆，结论随几何恢复）', () => {
    const scene = moveOccluderBetween(moveOccluderBeyondLight(buildPointLightScene()));
    const frame = renderFrame(scene, 'direct-bbox', 3, { shadowMode: 'bvh' });
    const tris = collectWorldTriangles(scene);
    const pi = findPixelNearest(frame, tris, [0, 0, 0]);
    expect(frame.shadow!.shadowedBuffer[pi]).toBe(1);
  });

  it('移动相机后同一世界点 P 的遮挡结论不变（不依赖屏幕深度/分辨率）', () => {
    const base = buildPointLightScene();
    const frameA = renderFrame(base, 'direct-bbox', 1, { shadowMode: 'grid' });
    const moved: Scene = {
      ...base,
      camera: { ...base.camera, eye: [1.8, -4.2, 3.4], target: [0, 0, 0.4] },
      resolution: 256,
    };
    const frameB = renderFrame(moved, 'direct-bbox', 2, { shadowMode: 'grid' });
    const trisA = collectWorldTriangles(base);
    const trisB = collectWorldTriangles(moved);
    const pA = findPixelNearest(frameA, trisA, [0, 0, 0]);
    const pB = findPixelNearest(frameB, trisB, [0, 0, 0]);
    // 两个不同屏幕像素恢复出的 P 都接近原点，且遮挡结论一致
    expect(frameA.shadow!.shadowedBuffer[pA]).toBe(1);
    expect(frameB.shadow!.shadowedBuffer[pB]).toBe(1);
    expect(frameA.shadow!.occluderBuffer[pA]).toBe(frameB.shadow!.occluderBuffer[pB]);
  });
});

describe('Möller–Trumbore 开区间核验（原世界三角，双面）', () => {
  const occluder = tri(1, [-1, -1, 1], [1, -1, 1], [0, 1, 1]);

  it('沿 +Z 的单位光线在 z1 命中，归一化 t=0.5（rayLen=2）', () => {
    const hit = rayTriangleTest(occluder, [0, 0, 0], [0, 0, 1], 2);
    expect(hit).not.toBeNull();
    expect(hit!.faceId).toBe(1);
    expect(hit!.t).toBeCloseTo(0.5, 6);
    expect(hit!.bary[0] + hit!.bary[1] + hit!.bary[2]).toBeCloseTo(1, 9);
  });

  it('灯另一侧 z3 的面：tDist=3 超出 rayLen=2，不命中', () => {
    const beyond = tri(1, [-1, -1, 3], [1, -1, 3], [0, 1, 3]);
    expect(rayTriangleTest(beyond, [0, 0, 0], [0, 0, 1], 2)).toBeNull();
  });

  it('端点 t=0（交点在起点 P 上）严格排除', () => {
    // 另一个面也经过 P=(0,0,0)，光线刚出发即相交 → 端点不算横穿
    const atStart = tri(2, [-1, -1, 0], [1, -1, 0], [0, 1, 0]);
    expect(rayTriangleTest(atStart, [0, 0, 0], [0, 0, 1], 2)).toBeNull();
  });

  it('端点 t=1（交点恰在灯点 L 上）严格排除', () => {
    const atLight = tri(2, [-1, -1, 2], [1, -1, 2], [0, 1, 2]);
    expect(rayTriangleTest(atLight, [0, 0, 0], [0, 0, 1], 2)).toBeNull();
  });

  it('平行且共面的线段不当横穿（det≈0 返回未命中）', () => {
    // 竖直三角，平面 x=0 恰好包含沿 z 轴的光线
    const coplanar = tri(3, [0, -1, 0], [0, 1, 0], [0, 1, 3]);
    expect(rayTriangleTest(coplanar, [0, 0, 0], [0, 0, 1], 2)).toBeNull();
  });

  it('光线穿过包围盒但落在三角形面外：不命中', () => {
    // 挡片顶点 y 最大为 1；从 y=1.5 出发的光线虽穿过挡片包围盒的 z 范围，却在三角面外
    expect(rayTriangleTest(occluder, [0, 1.5, 0], [0, 0, 1], 2)).toBeNull();
  });

  it('极窄挡片：光线真正穿过其内部仍给硬阴影，偏出宽度即漏光（与分辨率无关）', () => {
    const narrow = tri(7, [-0.005, -1, 1], [0.005, -1, 1], [0.002, 1, 1]);
    expect(rayTriangleTest(narrow, [0, 0, 0], [0, 0, 1], 2)).not.toBeNull();
    // 横向偏移超过半宽即不命中——不是靠贴图分辨率采样
    expect(rayTriangleTest(narrow, [0.05, 0, 0], [0, 0, 1], 2)).toBeNull();
  });

  it('双面遮挡：反转绕序（背面朝向光线）同样命中', () => {
    const flipped = tri(1, [0, 1, 1], [1, -1, 1], [-1, -1, 1]);
    expect(rayTriangleTest(flipped, [0, 0, 0], [0, 0, 1], 2)).not.toBeNull();
  });
});

describe('空间索引查询：自身面排除、最近遮挡、三策略同结论与计数', () => {
  const ground = tri(0, [-4, -4, 0], [4, -4, 0], [0, 4, 0]);
  const near = tri(1, [-1, -1, 0.5], [1, -1, 0.5], [0, 1, 0.5]);
  const far = tri(2, [-1, -1, 1.5], [1, -1, 1.5], [0, 1, 1.5]);
  const tris = [ground, near, far];
  const counters = () => ({ boxOrCellVisits: 0, boxOrCellSkips: 0, triangleTests: 0, triangleHits: 0 });

  it('自身面号从候选排除：地面不挡自己', () => {
    for (const mode of ['brute', 'bvh', 'grid'] as ShadowIndexMode[]) {
      const idx = buildShadowIndex(mode, tris);
      const rec: import('./types').ShadowCandidateTrace[] = [];
      const hit = idx.query([0, 0, 0], [0, 0, 1], 2, 0, counters(), rec);
      // 近挡片 z0.5 命中，自身地面被排除
      expect(hit!.faceId).toBe(1);
      expect(hit!.t).toBeCloseTo(0.25, 5);
      const selfRecord = rec.find((r) => r.faceId === 0);
      expect(selfRecord?.tested).toBe(false);
      expect(selfRecord?.reason).toContain('自身面号');
    }
  });

  it('返回 t 最小的首次遮挡面', () => {
    const idx = buildShadowIndex('bvh', tris);
    const hit = idx.query([0, 0, 0], [0, 0, 1], 2, 0, counters());
    expect(hit!.faceId).toBe(1);
  });

  it('蛮力无盒/格访问；网格因细长大面复制，面引用多于 BVH', () => {
    const stress = buildShadowStressScene();
    const sTris = collectWorldTriangles(stress);
    const brute = buildShadowIndex('brute', sTris);
    const bvh = buildShadowIndex('bvh', sTris);
    const grid = buildShadowIndex('grid', sTris);
    const c = counters();
    brute.query([0, 0, 0], [0, 0, 1], 9, -1, c);
    expect(c.boxOrCellVisits).toBe(0);
    expect(bvh.stats.indexReferences).toBe(sTris.length); // 每面仅一个叶引用
    expect(grid.stats.indexReferences).toBeGreaterThan(bvh.stats.indexReferences); // 大面跨格复制
  });

  it('三种索引在压力场上逐像素遮挡结论一致', () => {
    const base = buildShadowStressScene();
    const small: Scene = { ...base, resolution: 96 };
    const frames = (['brute', 'bvh', 'grid'] as ShadowIndexMode[]).map((m) =>
      renderFrame(small, 'direct-bbox', 1, { shadowMode: m }));
    for (let i = 0; i < frames[0].shadow!.shadowedBuffer.length; i++) {
      expect(frames[1].shadow!.shadowedBuffer[i]).toBe(frames[0].shadow!.shadowedBuffer[i]);
      expect(frames[2].shadow!.shadowedBuffer[i]).toBe(frames[0].shadow!.shadowedBuffer[i]);
      expect(frames[1].shadow!.occluderBuffer[i]).toBe(frames[0].shadow!.occluderBuffer[i]);
    }
  });
});

describe('边界情形：L=P、着色公式、钳制', () => {
  it('光点与 P 重合：光向未定义，只给环境色且不发阴影光线', () => {
    // 构造质心恰为原点的三角，用合成帧缓冲把某像素 P 精确放在 (0,0,0)
    const ground: TriangleMesh = {
      id: 'g', name: 'g',
      vertices: [
        { pos: [-1, -1, 0], color: rgb(0.5, 0.5, 0.5) },
        { pos: [1, -1, 0], color: rgb(0.5, 0.5, 0.5) },
        { pos: [0, 2, 0], color: rgb(0.5, 0.5, 0.5) },
      ],
      indices: [0, 1, 2], faceIds: [0],
      modelMatrix: Array.from(identity()), visible: true,
    };
    const scene: Scene = {
      meshes: [ground],
      camera: { eye: [0, 0, 4], target: [0, 0, 0], up: [0, 1, 0], fovYDeg: 60, aspect: 1, near: 0.1, far: 80 },
      resolution: 4,
      background: rgb(0, 0, 0),
      pointLight: { position: [0, 0, 0], ambient: rgb(0.12, 0.12, 0.16), enabled: true },
    };
    const n = 16;
    const faceIdBuffer = new Int32Array(n).fill(-1);
    const betaBuffer = new Float32Array(n * 3);
    const colorBuffer = new Float32Array(n * 3);
    faceIdBuffer[0] = 0;
    betaBuffer[0] = 1 / 3; betaBuffer[1] = 1 / 3; betaBuffer[2] = 1 / 3; // 质心 = 原点
    const out = runShadowPass({
      scene, light: scene.pointLight!, mode: 'bvh',
      width: 4, height: 4, faceIdBuffer, betaBuffer, colorBuffer, cached: null,
    });
    const s = out.data.stats;
    expect(s.undefinedDirPixels).toBe(1);
    expect(s.shadowRays).toBe(0); // 光向未定义不发相交查询
    expect(out.data.shadowedBuffer[0]).toBe(1);
    expect(colorBuffer[0]).toBeCloseTo(0.12, 6);
    expect(colorBuffer[1]).toBeCloseTo(0.12, 6);
    expect(colorBuffer[2]).toBeCloseTo(0.16, 6);
  });

  it('无遮挡时颜色 = 环境色 + 材质色 * max(n·L,0)，每通道钳制 [0,1]', () => {
    // 单个 z=0 地面，法线 +Z，灯在正上方 → n·L=1
    const ground: TriangleMesh = {
      id: 'g', name: 'g',
      vertices: [
        { pos: [-2, -2, 0], color: rgb(0.5, 0.6, 0.7) },
        { pos: [2, -2, 0], color: rgb(0.5, 0.6, 0.7) },
        { pos: [0, 2, 0], color: rgb(0.5, 0.6, 0.7) },
      ],
      indices: [0, 1, 2], faceIds: [0],
      modelMatrix: Array.from(identity()), visible: true,
    };
    const scene = makeScene([ground], { position: [0, 0, 5], ambient: rgb(0.1, 0.1, 0.1), enabled: true },
      [0, 0, 4], [0, 0, 0]);
    const frame = renderFrame(scene, 'direct-bbox', 1, { shadowMode: 'brute' });
    const tris = collectWorldTriangles(scene);
    const pi = findPixelNearest(frame, tris, [0, 0, 0]);
    expect(frame.shadow!.shadowedBuffer[pi]).toBe(0);
    // 离散像素的法线/光向量点积接近 1，给 1e-3 容差；精确公式由 explain 单测另行核验
    expect(frame.colorBuffer[pi * 3]).toBeCloseTo(0.6, 3);
    expect(frame.colorBuffer[pi * 3 + 1]).toBeCloseTo(0.7, 3);
    expect(frame.colorBuffer[pi * 3 + 2]).toBeCloseTo(0.8, 3);
  });

  it('超界材质/环境色被逐通道限制到 1', () => {
    const ground: TriangleMesh = {
      id: 'g', name: 'g',
      vertices: [
        { pos: [-2, -2, 0], color: rgb(1.4, 0.2, 0.2) },
        { pos: [2, -2, 0], color: rgb(1.4, 0.2, 0.2) },
        { pos: [0, 2, 0], color: rgb(1.4, 0.2, 0.2) },
      ],
      indices: [0, 1, 2], faceIds: [0],
      modelMatrix: Array.from(identity()), visible: true,
    };
    const scene = makeScene([ground], { position: [0, 0, 5], ambient: rgb(0.2, 0.2, 0.2), enabled: true },
      [0, 0, 4], [0, 0, 0]);
    const frame = renderFrame(scene, 'direct-bbox', 1, { shadowMode: 'brute' });
    const tris = collectWorldTriangles(scene);
    const pi = findPixelNearest(frame, tris, [0, 0, 0]);
    expect(frame.colorBuffer[pi * 3]).toBeCloseTo(1, 6); // 0.2 + 1.4*1 钳到 1
    expect(frame.colorBuffer[pi * 3 + 1]).toBeCloseTo(0.4, 3);
  });
});

describe('重心恢复世界点 P 与跨帧索引缓存记账', () => {
  it('β 缓冲恢复的 P 落在原三角形上且和为 1', () => {
    const scene = buildPointLightScene();
    const frame = renderFrame(scene, 'direct-bbox', 1, { shadowMode: 'bvh' });
    const tris = collectWorldTriangles(scene);
    const pi = findPixelNearest(frame, tris, [0, 0, 0]);
    const bSum = frame.betaBuffer[pi * 3] + frame.betaBuffer[pi * 3 + 1] + frame.betaBuffer[pi * 3 + 2];
    expect(bSum).toBeCloseTo(1, 5);
    const t = tris.find((x) => x.faceId === frame.faceIdBuffer[pi])!;
    const P = [
      frame.betaBuffer[pi * 3] * t.a[0] + frame.betaBuffer[pi * 3 + 1] * t.b[0] + frame.betaBuffer[pi * 3 + 2] * t.c[0],
      frame.betaBuffer[pi * 3] * t.a[1] + frame.betaBuffer[pi * 3 + 1] * t.b[1] + frame.betaBuffer[pi * 3 + 2] * t.c[1],
      frame.betaBuffer[pi * 3] * t.a[2] + frame.betaBuffer[pi * 3 + 1] * t.b[2] + frame.betaBuffer[pi * 3 + 2] * t.c[2],
    ];
    expect(close3(P, [0, 0, 0], 0.05)).toBe(true);
  });

  it('同几何拖灯复用索引（rebuilt=false、构建记账为 0）；移动一片面后强制重建', () => {
    const scene = buildPointLightScene();
    const first = runShadowPass({
      scene, light: scene.pointLight!, mode: 'bvh',
      width: scene.resolution, height: scene.resolution,
      faceIdBuffer: renderFrame(scene, 'direct-bbox', 0).faceIdBuffer,
      betaBuffer: renderFrame(scene, 'direct-bbox', 0).betaBuffer,
      colorBuffer: new Float32Array(scene.resolution ** 2 * 3),
      cached: null,
    });
    expect(first.rebuilt).toBe(true);
    expect(first.data.stats.indexReferences).toBeGreaterThan(0);

    // 仅移动灯，几何指纹不变
    const movedLight: Scene = { ...scene, pointLight: { ...scene.pointLight!, position: [1, 1, 2] } };
    const second = runShadowPass({
      scene: movedLight, light: movedLight.pointLight!, mode: 'bvh',
      width: scene.resolution, height: scene.resolution,
      faceIdBuffer: new Int32Array(scene.resolution ** 2).fill(-1),
      betaBuffer: new Float32Array(scene.resolution ** 2 * 3),
      colorBuffer: new Float32Array(scene.resolution ** 2 * 3),
      cached: { fingerprint: first.fingerprint, mode: 'bvh', index: first.index },
    });
    expect(second.rebuilt).toBe(false);
    expect(second.data.stats.buildMs).toBe(0);
    expect(second.data.stats.indexReferences).toBe(0);

    // 移动挡片 → 指纹变化 → 必须重建
    const movedGeo = moveOccluderBeyondLight(scene);
    expect(geometryFingerprint(movedGeo)).not.toBe(geometryFingerprint(scene));
    const third = runShadowPass({
      scene: movedGeo, light: movedGeo.pointLight!, mode: 'bvh',
      width: scene.resolution, height: scene.resolution,
      faceIdBuffer: new Int32Array(scene.resolution ** 2).fill(-1),
      betaBuffer: new Float32Array(scene.resolution ** 2 * 3),
      colorBuffer: new Float32Array(scene.resolution ** 2 * 3),
      cached: { fingerprint: first.fingerprint, mode: 'bvh', index: first.index },
    });
    expect(third.rebuilt).toBe(true);
    expect(third.data.stats.indexReferences).toBeGreaterThan(0);
  });
});

describe('像素阴影解释：P/L/首次遮挡面/t/逐候选依据', () => {
  it('检查器给出与画面一致的见证，且逐候选记录排除依据', () => {
    const scene = buildPointLightScene();
    const frame = renderFrame(scene, 'direct-bbox', 7, { shadowMode: 'bvh' });
    const tris = collectWorldTriangles(scene);
    const pi = findPixelNearest(frame, tris, [0, 0, 0]);
    const px = pi % frame.width;
    const py = Math.floor(pi / frame.width);
    const expl = explainShadowPixel(scene, 'bvh', px, py, {
      frameId: frame.frameId, width: frame.width,
      faceIdBuffer: frame.faceIdBuffer, betaBuffer: frame.betaBuffer,
      colorBuffer: frame.colorBuffer, materialBuffer: frame.shadow!.materialBuffer,
    });
    expect(expl).not.toBeNull();
    expect(close3(expl!.P, [0, 0, 0], 0.05)).toBe(true);
    expect(expl!.L).toEqual([0, 0, 2]);
    expect(expl!.firstOccluder!.faceId).toBe(1);
    expect(expl!.firstOccluder!.t).toBeCloseTo(0.5, 5);
    expect(expl!.shadowed).toBe(true);
    // 自身地面（面 0）在候选里且标记为未测试的自身排除
    const self = expl!.candidates.find((c) => c.faceId === 0);
    expect(self?.tested).toBe(false);
    // 挡片候选有命中见证
    const blocker = expl!.candidates.find((c) => c.faceId === 1);
    expect(blocker?.hit).toBe(true);
    expect(blocker?.reason).toContain('(0,1)');
  });

  it('挡片移走后解释不再声称有遮挡（旧索引不能继续说无遮挡/有遮挡）', () => {
    const scene = moveOccluderBeyondLight(buildPointLightScene());
    // 用蛮力确保 z3 挡片进入候选并被真实验证为“区间外未命中”，而非被空间索引漏过
    const frame = renderFrame(scene, 'direct-bbox', 8, { shadowMode: 'brute' });
    const tris = collectWorldTriangles(scene);
    const pi = findPixelNearest(frame, tris, [0, 0, 0]);
    const expl = explainShadowPixel(scene, 'brute', pi % frame.width, Math.floor(pi / frame.width), {
      frameId: frame.frameId, width: frame.width,
      faceIdBuffer: frame.faceIdBuffer, betaBuffer: frame.betaBuffer,
      colorBuffer: frame.colorBuffer, materialBuffer: frame.shadow!.materialBuffer,
    });
    expect(expl!.firstOccluder).toBeNull();
    expect(expl!.shadowed).toBe(false);
    // 挡片被真实验证过但未命中（面外/区间外依据），而非被索引悄悄漏掉
    const blocker = expl!.candidates.find((c) => c.faceId === 1);
    expect(blocker?.tested).toBe(true);
    expect(blocker?.hit).toBe(false);
  });
});

describe('压力场结构', () => {
  it('恰好 10000 小三角 + 100 细长挡片 + 1 地面，且点光启用', () => {
    const s = buildShadowStressScene();
    const counts = s.meshes.map((m) => m.faceIds!.length);
    expect(counts).toEqual([10000, 100, 1]);
    expect(s.pointLight?.enabled).toBe(true);
  });
});
