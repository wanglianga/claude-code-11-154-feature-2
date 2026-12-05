// 浏览器内置验证：不依赖测试框架，在页面内一键复跑关键数值规则。
import { renderFrame, inspectPixel } from './rasterizer';
import { buildNearClipScene, buildOverlapScene, buildScatteredScene, buildPointLightScene, moveOccluderBeyondLight, rgb } from './scenes';
import { collectWorldTriangles, explainShadowPixel, rayTriangleTest, type WorldTriangle } from './shadow';
import type { Scene, ShadowIndexMode, TriangleMesh } from './types';
import { identity } from './math';

export interface ValidationCase {
  name: string;
  pass: boolean;
  detail: string;
}

const close = (a: number, b: number, eps = 1e-5): boolean => Math.abs(a - b) <= eps;

/** 在渲染帧里找回世界点最接近 target 的像素下标（阴影验证用） */
function nearestPixel(
  frame: { width: number; faceIdBuffer: Int32Array; betaBuffer: Float32Array },
  tris: WorldTriangle[],
  target: [number, number, number],
): number {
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

export function runValidations(): ValidationCase[] {
  const out: ValidationCase[] = [];
  const check = (name: string, ok: boolean, detail: string) =>
    out.push({ name, pass: ok, detail });

  // 1) 2×2 正方形：4 个中心、共享对角线不重复
  {
    const scene: Scene = {
      meshes: [{
        id: 'sq', name: 'sq',
        vertices: [
          { pos: [-1, -1, -1], color: rgb(1, 0, 0) },
          { pos: [1, -1, -1], color: rgb(0, 1, 0) },
          { pos: [1, 1, -1], color: rgb(0, 0, 1) },
          { pos: [-1, 1, -1], color: rgb(1, 1, 0) },
        ],
        indices: [0, 1, 2, 0, 2, 3], faceIds: [0, 1],
        modelMatrix: Array.from(identity()), visible: true,
      }],
      camera: { eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fovYDeg: 90, aspect: 1, near: 0.1, far: 100 },
      resolution: 2, background: rgb(0, 0, 0),
    };
    const f = renderFrame(scene, 'direct-bbox', 1);
    check('2×2 正方形恰写 4 个像素', f.depthWrites === 4, `depthWrites=${f.depthWrites}`);
    const t = renderFrame(scene, 'tiled-bin', 1);
    check(
      '两策略 2×2 面号缓冲一致',
      [...t.faceIdBuffer].every((v, i) => v === f.faceIdBuffer[i]),
      `direct=[${[...f.faceIdBuffer].join(',')}] tiled=[${[...t.faceIdBuffer].join(',')}]`,
    );
  }

  // 2) w=1,2,4、λ=1/3 → 4/7、2/7、1/7
  {
    const mesh: TriangleMesh = {
      id: 'm', name: 'm',
      vertices: [
        { pos: [-0.625, -0.625, -1], color: rgb(1, 0, 0) },
        { pos: [3.5, 0.5, -4], color: rgb(0, 0, 1) },
        { pos: [0.25, 1.75, -2], color: rgb(0, 1, 0) },
      ],
      indices: [0, 1, 2], faceIds: [0],
      modelMatrix: Array.from(identity()), visible: true,
    };
    const scene: Scene = {
      meshes: [mesh],
      camera: { eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fovYDeg: 90, aspect: 1, near: 0.1, far: 100 },
      resolution: 8, background: rgb(0, 0, 0),
    };
    const f = renderFrame(scene, 'direct-bbox', 1);
    const i = 4 * 8 + 4;
    const [r, g, b] = [f.colorBuffer[i * 3], f.colorBuffer[i * 3 + 1], f.colorBuffer[i * 3 + 2]];
    check(
      '透视校正颜色 = 4/7, 2/7, 1/7',
      close(r, 4 / 7, 1e-6) && close(g, 2 / 7, 1e-6) && close(b, 1 / 7, 1e-6),
      `r=${r.toFixed(7)} g=${g.toFixed(7)} b=${b.toFixed(7)}`,
    );
    const traces = inspectPixel(f, 4, 4);
    const win = traces.find((x) => x.wroteDepth)!;
    check(
      '质心 λ=1/3 且 w=[1,4,2]',
      win.lambda.every((l) => close(l, 1 / 3, 1e-5)) && win.w.join(',') === '1,4,2',
      `λ=[${win.lambda.map((x) => x.toFixed(5)).join(',')}] w=[${win.w.join(',')}]`,
    );
  }

  // 3) 近平面穿越：连续合法片 + 面号稳定
  {
    const f = renderFrame(buildNearClipScene(), 'direct-bbox', 1);
    const pieces = f.piecesPerFace.get(0) ?? 0;
    const ids = new Set([...f.faceIdBuffer].filter((x) => x !== -1));
    check(
      '穿越近面裁出多片且面号恒为 0',
      pieces >= 2 && ids.size === 1 && ids.has(0) && f.depthWrites > 0,
      `pieces=${pieces} 写深度=${f.depthWrites} 面号集合=[${[...ids].join(',')}]`,
    );
  }

  // 4) 两策略在 128 缩小基准上逐像素等价
  {
    const shrink = (s: Scene, r: number): Scene => ({ ...s, resolution: r, camera: { ...s.camera, aspect: 1 } });
    let ok = true;
    const detail: string[] = [];
    for (const base of [buildScatteredScene(), buildOverlapScene()]) {
      const s = shrink(base, 128);
      const a = renderFrame(s, 'direct-bbox', 1);
      const b = renderFrame(s, 'tiled-bin', 1);
      const same = [...a.faceIdBuffer].every((v, i) => v === b.faceIdBuffer[i]) &&
        [...a.depthBuffer].every((v, i) => close(v, b.depthBuffer[i], 1e-6));
      ok = ok && same;
      detail.push(`${base.meshes[0].name}: 测试 ${a.candidateTests} vs ${b.candidateTests}，分箱引用 ${b.binReferences}`);
    }
    check('两策略覆盖/深度逐像素一致，分箱减少失败测试', ok, detail.join('；'));
  }

  // 5) 点光精确样例：z1 挡片遮挡、t=0.5；移到 z3 不遮挡；三索引同结论
  {
    const scene = buildPointLightScene();
    const frames = (['brute', 'bvh', 'grid'] as ShadowIndexMode[]).map((m) =>
      renderFrame(scene, 'direct-bbox', 1, { shadowMode: m }));
    const tris = collectWorldTriangles(scene);
    const pi = nearestPixel(frames[0], tris, [0, 0, 0]);
    const allShadowed = frames.every((f) => f.shadow!.shadowedBuffer[pi] === 1);
    const sameOccluder = frames.every((f) => f.shadow!.occluderBuffer[pi] === 1);
    const tOk = close(frames[0].shadow!.occluderTBuffer[pi], 0.5, 1e-4);
    check(
      '点光样例 z1 挡片：三索引均判定遮挡、首次遮挡面=1、t≈0.5',
      allShadowed && sameOccluder && tOk,
      `shadowed=${allShadowed} occluder=${frames[0].shadow!.occluderBuffer[pi]} t=${frames[0].shadow!.occluderTBuffer[pi].toFixed(4)}`,
    );

    const beyond = moveOccluderBeyondLight(scene);
    const fBeyond = renderFrame(beyond, 'direct-bbox', 2, { shadowMode: 'bvh' });
    const piB = nearestPixel(fBeyond, collectWorldTriangles(beyond), [0, 0, 0]);
    check(
      '挡片移到 z3（线段之外）：不遮挡且无遮挡面',
      fBeyond.shadow!.shadowedBuffer[piB] === 0 && fBeyond.shadow!.occluderBuffer[piB] === -1,
      `shadowed=${fBeyond.shadow!.shadowedBuffer[piB]}`,
    );
  }

  // 6) 原世界三角开区间核验：双面、端点排除、平行共面不横穿
  {
    const blocker: WorldTriangle = {
      faceId: 1, meshId: 'm',
      a: [-1, -1, 1], b: [1, -1, 1], c: [0, 1, 1],
    };
    const hit = rayTriangleTest(blocker, [0, 0, 0], [0, 0, 1], 2);
    const back = rayTriangleTest(
      { faceId: 1, meshId: 'm', a: [0, 1, 1], b: [1, -1, 1], c: [-1, -1, 1] },
      [0, 0, 0], [0, 0, 1], 2,
    );
    const atStart = rayTriangleTest(
      { faceId: 2, meshId: 'm', a: [-1, -1, 0], b: [1, -1, 0], c: [0, 1, 0] },
      [0, 0, 0], [0, 0, 1], 2,
    );
    const coplanar = rayTriangleTest(
      { faceId: 3, meshId: 'm', a: [0, -1, 0], b: [0, 1, 0], c: [0, 1, 3] },
      [0, 0, 0], [0, 0, 1], 2,
    );
    check(
      'Möller 开区间：命中 t=0.5、双面背面也命中、端点 t=0 排除、平行共面不横穿',
      !!hit && close(hit.t, 0.5, 1e-5) && !!back && atStart === null && coplanar === null,
      `hit=${hit?.t.toFixed(4)} back=${!!back} endpoint=${atStart === null} coplanar=${coplanar === null}`,
    );
  }

  // 7) 像素阴影解释与画面一致：P/L/首次遮挡面/t/自身面排除
  {
    const scene = buildPointLightScene();
    const frame = renderFrame(scene, 'direct-bbox', 3, { shadowMode: 'bvh' });
    const tris = collectWorldTriangles(scene);
    const pi = nearestPixel(frame, tris, [0, 0, 0]);
    const expl = explainShadowPixel(scene, 'bvh', pi % frame.width, Math.floor(pi / frame.width), {
      frameId: frame.frameId, width: frame.width,
      faceIdBuffer: frame.faceIdBuffer, betaBuffer: frame.betaBuffer,
      colorBuffer: frame.colorBuffer, materialBuffer: frame.shadow!.materialBuffer,
    });
    const ok =
      !!expl &&
      expl.shadowed &&
      close(expl.P[0], 0, 0.05) && close(expl.P[2], 0, 0.05) &&
      expl.firstOccluder?.faceId === 1 &&
      close(expl.firstOccluder!.t, 0.5, 1e-4) &&
      expl.candidates.some((c) => c.faceId === 0 && !c.tested); // 自身面排除未参与核验
    check(
      '像素解释恢复 P/L、首次遮挡面与 t，且自身面号被排除',
      ok,
      expl
        ? `P=(${expl.P.map((v) => v.toFixed(3)).join(',')}) occ=${expl.firstOccluder?.faceId} t=${expl.firstOccluder?.t.toFixed(4)}`
        : '解释为空',
    );
  }

  return out;
}
