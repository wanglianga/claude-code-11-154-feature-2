// 点光阴影专项基准：固定几何（万面簇 + 100 细长挡片），拖点光 20 次后再移动一片面。
// 几何与相机固定，因此只光栅化一次取得面号/重心缓冲；20 次拖灯仅重复阴影查询并复用
// 同一索引（rebuilt=false）。移动一片面使几何指纹变化，下一次查询必须重建——重建与
// 复制都单独记账，绝不记作灯移动免费。

import { renderFrame, type RenderOutput } from './rasterizer';
import { buildShadowStressScene } from './scenes';
import { runShadowPass } from './shadow';
import type { PointLight, Scene, ShadowIndexMode } from './types';

export interface ShadowBenchRow {
  mode: ShadowIndexMode;
  /** 首次索引构建耗时与面引用（BVH 叶引用 / 网格每格复制） */
  buildMs: number;
  indexReferences: number;
  /** 20 次拖灯的累计计数 */
  moves: number;
  rebuildsDuringMoves: number;
  totalRays: number;
  totalBoxOrCellVisits: number;
  totalBoxOrCellSkips: number;
  totalTriangleTests: number;
  totalTriangleHits: number;
  totalShadowedPixels: number;
  /** 20 次阴影查询累计耗时（不含索引构建、不含重复光栅化） */
  queryMs: number;
  /** 移动一片面后的重建记账 */
  movedFaceRebuilt: boolean;
  movedFaceBuildMs: number;
  movedFaceReferences: number;
}

/** 确定性的第 k 个灯位（绕场景中心轨道移动，固定几何） */
function lightPositionAt(k: number): [number, number, number] {
  const a = (k / 20) * Math.PI * 2;
  return [Math.cos(a) * 4, Math.sin(a) * 4, 9];
}

/** 移动挡片网格中的一片面（平移其三个顶点），产生新几何指纹 */
function moveOneFace(scene: Scene): Scene {
  return {
    ...scene,
    meshes: scene.meshes.map((m) => {
      if (m.id !== 'blades-100') return m;
      const [i0, i1, i2] = [m.indices[0], m.indices[1], m.indices[2]];
      const vertices = m.vertices.map((v, vi) => {
        if (vi !== i0 && vi !== i1 && vi !== i2) return v;
        return {
          pos: [v.pos[0] + 0.35, v.pos[1], v.pos[2]] as [number, number, number],
          color: { ...v.color },
        };
      });
      return { ...m, vertices };
    }),
  };
}

/**
 * 运行三种索引模式的阴影基准。
 * 光栅化只做一次；阴影通道在 runShadowPass 内执行，这里只读取其 stats，不混入光栅计数。
 * resolution 默认 64，避免蛮力（无任何剔除）在 UI 里长时间阻塞。
 */
export function runShadowBenchmark(onFrame?: (msg: string) => void, resolution = 64): ShadowBenchRow[] {
  const base: Scene = { ...buildShadowStressScene(), resolution };
  const rows: ShadowBenchRow[] = [];

  // 固定几何只光栅化一次：所有拖灯帧复用同一面号/重心缓冲
  const firstFrame = renderFrame(
    { ...base, pointLight: { ...base.pointLight!, position: lightPositionAt(0) } },
    'direct-bbox',
    1,
    { shadowMode: 'brute' }, // 此帧仅为取缓冲，阴影结果随后重算
  );
  const faceIdBuffer = firstFrame.faceIdBuffer;
  const betaBuffer = firstFrame.betaBuffer;
  const n = resolution * resolution;

  for (const mode of ['brute', 'bvh', 'grid'] as ShadowIndexMode[]) {
    let cache: RenderOutput['shadowCache'] = null;

    // 第 0 次：构建索引（rebuilt=true，记录构建耗时与面引用）
    let light: PointLight = { ...base.pointLight!, position: lightPositionAt(0) };
    const first = runShadowPass({
      scene: { ...base, pointLight: light },
      light, mode,
      width: resolution, height: resolution,
      faceIdBuffer, betaBuffer,
      colorBuffer: new Float32Array(n * 3),
      cached: null,
    });
    cache = { fingerprint: first.fingerprint, mode, index: first.index };
    const buildMs = first.data.stats.buildMs;
    const indexReferences = first.data.stats.indexReferences;

    // 20 次拖灯：同几何同模式，索引必须复用（rebuilt 恒 false，构建记账为 0）
    let rebuildsDuringMoves = 0;
    const acc = { rays: 0, visits: 0, skips: 0, tests: 0, hits: 0, shadowed: 0 };
    const t0 = performance.now();
    for (let k = 1; k <= 20; k++) {
      light = { ...light, position: lightPositionAt(k) };
      const out = runShadowPass({
        scene: { ...base, pointLight: light },
        light, mode,
        width: resolution, height: resolution,
        faceIdBuffer, betaBuffer,
        colorBuffer: new Float32Array(n * 3), // 每帧干净缓冲，避免上帧着色污染
        cached: cache,
      });
      cache = { fingerprint: out.fingerprint, mode, index: out.index };
      const s = out.data.stats;
      if (s.rebuilt) rebuildsDuringMoves++;
      acc.rays += s.shadowRays;
      acc.visits += s.boxOrCellVisits;
      acc.skips += s.boxOrCellSkips;
      acc.tests += s.triangleTests;
      acc.hits += s.triangleHits;
      acc.shadowed += s.shadowedPixels;
      onFrame?.(`${mode} 拖灯第 ${k}/20 次`);
    }
    const queryMs = performance.now() - t0;

    // 移动一片面：几何指纹变化，下一次查询必须重建并重新记账
    const movedScene = moveOneFace({ ...base, pointLight: light });
    const moved = runShadowPass({
      scene: movedScene,
      light: movedScene.pointLight!, mode,
      width: resolution, height: resolution,
      faceIdBuffer, betaBuffer,
      colorBuffer: new Float32Array(n * 3),
      cached: cache,
    });
    const movedStats = moved.data.stats;

    rows.push({
      mode,
      buildMs,
      indexReferences,
      moves: 20,
      rebuildsDuringMoves,
      totalRays: acc.rays,
      totalBoxOrCellVisits: acc.visits,
      totalBoxOrCellSkips: acc.skips,
      totalTriangleTests: acc.tests,
      totalTriangleHits: acc.hits,
      totalShadowedPixels: acc.shadowed,
      queryMs,
      movedFaceRebuilt: movedStats.rebuilt,
      movedFaceBuildMs: movedStats.buildMs,
      movedFaceReferences: movedStats.indexReferences,
    });
  }
  return rows;
}
