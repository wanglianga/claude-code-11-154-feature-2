// 纯 Node 性能核查（不涉及 DOM）：node --experimental-strip-types scripts/perf-check.ts
import { renderFrame } from '../src/raster/rasterizer.ts';
import { buildScatteredScene, buildOverlapScene, buildNearClipScene, buildPointLightScene } from '../src/raster/scenes.ts';
import { runShadowBenchmark } from '../src/raster/shadowBench.ts';
import { collectWorldTriangles } from '../src/raster/shadow.ts';

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

for (const [name, build] of [
  ['1000 分散小面', buildScatteredScene],
  ['1000 斜细长面+大重叠', buildOverlapScene],
] as const) {
  const scene = build();
  console.log(`\n== ${name}（${scene.resolution}×${scene.resolution}，面数 ${scene.meshes[0].faceIds!.length}）==`);
  for (const strategy of ['direct-bbox', 'tiled-bin'] as const) {
    const f = renderFrame(scene, strategy, 1);
    console.log(
      strategy.padEnd(11),
      `耗时 ${f.elapsedMs.toFixed(1).padStart(7)} ms | 候选测试 ${fmt(f.candidateTests).padStart(12)} |`,
      `分箱引用 ${fmt(f.binReferences).padStart(10)} | 写深度 ${fmt(f.depthWrites).padStart(9)} |`,
      `整块排除 ${fmt(f.tileStats.reduce((s, t) => s + t.blockRejects, 0)).padStart(8)} |`,
      `常驻 ${(f.residentBytes / 1048576).toFixed(2)} MiB`,
    );
  }
  // 等价性核查
  const a = renderFrame(scene, 'direct-bbox', 2);
  const b = renderFrame(scene, 'tiled-bin', 2);
  let mismatch = 0;
  for (let i = 0; i < a.faceIdBuffer.length; i++) if (a.faceIdBuffer[i] !== b.faceIdBuffer[i]) mismatch++;
  console.log('两策略面号缓冲不一致像素数:', mismatch, '| 写深度差:', Math.abs(a.depthWrites - b.depthWrites));
}

const near = buildNearClipScene();
const fn = renderFrame(near, 'direct-bbox', 3);
console.log('\n== 穿越近面 ==');
console.log('面 0 裁剪片段数:', fn.piecesPerFace.get(0), '| 写深度:', fn.depthWrites, '| 退化/背面:', fn.degenerateCount, '/', fn.backFaceCount);

// ---------------------------------------------------------------------------
// 点光硬阴影：精确样例 + 三索引计数 + 20 拖灯/移面基准
// ---------------------------------------------------------------------------
console.log('\n== 点光精确样例（P 原点、L(0,0,2)、挡片 z1/z3）==');
{
  const scene = buildPointLightScene();
  const tris = collectWorldTriangles(scene);
  for (const mode of ['brute', 'bvh', 'grid'] as const) {
    const f = renderFrame(scene, 'direct-bbox', 1, { shadowMode: mode });
    // 找回世界点最接近原点的像素
    let best = -1; let bestD = Infinity;
    for (let pi = 0; pi < f.width * f.height; pi++) {
      const fid = f.faceIdBuffer[pi];
      if (fid < 0) continue;
      const t = tris.find((x) => x.faceId === fid)!;
      const b = [f.betaBuffer[pi * 3], f.betaBuffer[pi * 3 + 1], f.betaBuffer[pi * 3 + 2]];
      const P = [
        b[0] * t.a[0] + b[1] * t.b[0] + b[2] * t.c[0],
        b[0] * t.a[1] + b[1] * t.b[1] + b[2] * t.c[1],
        b[0] * t.a[2] + b[1] * t.b[2] + b[2] * t.c[2],
      ];
      const d = P[0] ** 2 + P[1] ** 2 + P[2] ** 2;
      if (d < bestD) { bestD = d; best = pi; }
    }
    const s = f.shadow!.stats;
    console.log(
      mode.padEnd(6),
      `遮挡=${f.shadow!.shadowedBuffer[best]} 遮挡面=${f.shadow!.occluderBuffer[best]}`,
      `t=${f.shadow!.occluderTBuffer[best].toFixed(4)} |`,
      `面引用 ${fmt(s.indexReferences).padStart(8)} | 盒格访问 ${fmt(s.boxOrCellVisits).padStart(8)} |`,
      `真三角测试 ${fmt(s.triangleTests).padStart(8)} | 被遮挡像素 ${fmt(s.shadowedPixels).padStart(7)}`,
    );
  }
}

console.log('\n== 点光阴影基准（万面+100 细长挡片，64 分辨率，3 索引 × (1 构建+20 拖灯+1 移面)，光栅只做一次）==');
{
  const rows = runShadowBenchmark(undefined, 64);
  for (const r of rows) {
    console.log(
      r.mode.padEnd(6),
      `构建 ${r.buildMs.toFixed(2).padStart(7)} ms | 面引用 ${fmt(r.indexReferences).padStart(8)} |`,
      `20 拖灯重建 ${r.rebuildsDuringMoves} | 光线 ${fmt(r.totalRays).padStart(8)} |`,
      `盒格访问 ${fmt(r.totalBoxOrCellVisits).padStart(10)} | 真三角测试 ${fmt(r.totalTriangleTests).padStart(10)} |`,
      `命中 ${fmt(r.totalTriangleHits).padStart(8)} | 查询耗时 ${r.queryMs.toFixed(1).padStart(7)} ms |`,
      `移面后重建=${r.movedFaceRebuilt}（再记账 面引用 ${fmt(r.movedFaceReferences)}）`,
    );
  }
  const rebuildsOk = rows.every((r) => r.rebuildsDuringMoves === 0 && r.movedFaceRebuilt);
  console.log('记账正确性：拖灯阶段零重建、移面后必重建 =', rebuildsOk);
}
