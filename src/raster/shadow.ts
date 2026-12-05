// 点光硬阴影：世界空间开线段遮挡查询（不使用阴影贴图，不靠放大贴图掩盖漏采样）。
//
// 对每个已可见像素：由其对原三角的重心 β 恢复世界点 P，向点光 L 查开线段
// P + t(L-P)、0<t<1 上是否与“其他原世界三角形”相交。任一遮挡成立则只给
// 用户给定环境色；否则材质色 * max(n·L̂,0) + 环境色，每通道限制 [0,1]，无衰减。
//
// 相交核验一律使用原世界三角形而非屏幕深度：同一几何样本的遮挡事实不随相机
// 分辨率改变。明确采用双面遮挡，不随绕序漏背面；平行且共面的线段本模式不当横穿。

import {
  cross,
  dot3,
  normalize,
  sub3,
  transformPoint,
} from './math';
import type {
  PointLight,
  RayTriHit,
  RGB,
  Scene,
  ShadowCandidateTrace,
  ShadowExplanation,
  ShadowIndexMode,
  ShadowStats,
} from './types';

type Vec3 = [number, number, number];

// 相交判定的数值零容差。仅用于把浮点噪声分类为“平行/共面/端点”，
// 开区间 0<t<1 的语义本身不放松：端点 t≈0/1 一律不算横穿。
const PARALLEL_EPS = 1e-12;
const ENDPOINT_EPS = 1e-9;

/** 一个原世界三角形（面号与光栅器的全局面号同源） */
export interface WorldTriangle {
  faceId: number;
  meshId: string;
  a: Vec3;
  b: Vec3;
  c: Vec3;
}

/** 几何指纹：网格/变换/顶点/面编辑任一变化都会改变它，旧空间索引必须重建 */
export function geometryFingerprint(scene: Scene): string {
  const parts: string[] = [];
  for (const m of scene.meshes) {
    parts.push(
      [
        m.id,
        m.visible ? 'v' : 'h',
        // 模型矩阵与顶点决定世界几何
        m.modelMatrix.map((v) => v.toPrecision(10)).join(','),
        m.indices.join(','),
        ...m.vertices.map(
          (v) =>
            `${v.pos.map((p) => p.toPrecision(10)).join('/')}|` +
            `${v.color.r.toPrecision(6)},${v.color.g.toPrecision(6)},${v.color.b.toPrecision(6)}`,
        ),
      ].join(';'),
    );
  }
  return parts.join(';;');
}

/** 收集全部可见网格的原世界三角形，面号与 rasterizer 的全局编号规则一致 */
export function collectWorldTriangles(scene: Scene): WorldTriangle[] {
  const out: WorldTriangle[] = [];
  let globalFaceId = 0;
  for (const mesh of scene.meshes) {
    const triCount = mesh.indices.length / 3;
    if (!mesh.visible) {
      globalFaceId += triCount;
      continue;
    }
    const m = new Float32Array(mesh.modelMatrix);
    const world = mesh.vertices.map((mv) => {
      const h = transformPoint(m, mv.pos);
      return [h[0] / h[3], h[1] / h[3], h[2] / h[3]] as Vec3;
    });
    for (let f = 0; f < triCount; f++) {
      const faceId = mesh.faceIds ? mesh.faceIds[f] : globalFaceId;
      globalFaceId++;
      const i0 = mesh.indices[f * 3];
      const i1 = mesh.indices[f * 3 + 1];
      const i2 = mesh.indices[f * 3 + 2];
      out.push({
        faceId,
        meshId: mesh.id,
        a: world[i0],
        b: world[i1],
        c: world[i2],
      });
    }
  }
  return out;
}

/**
 * Möller–Trumbore 光线/三角核验，双面、开区间 0<t<1。
 * 入参 dir 必须为单位光向量（normalize(L-P)），rayLen=|L-P|；命中要求
 * 0 < tDist < rayLen，返回的 hit.t 归一化到线段参数 tDist/rayLen ∈ (0,1)。
 *
 * - det≈0：光线与三角平面平行。若同时共面（线段落在三角平面内），本模式不当横穿，
 *   返回未命中；不平行的常规情形按代数结果处理。
 * - 端点 t≈0（在自身面上）与 t≈1（灯点处）严格排除。
 * - 不检查绕序，背对面同样可遮挡（双面）。
 */
export function rayTriangleTest(
  tri: WorldTriangle,
  origin: Vec3,
  dir: Vec3,
  rayLen: number,
): RayTriHit | null {
  const e1 = sub3(tri.b, tri.a);
  const e2 = sub3(tri.c, tri.a);
  const p = cross(dir, e2);
  const det = dot3(e1, p);
  if (Math.abs(det) < PARALLEL_EPS) {
    // 平行：包括平行且共面的线段——本模式明确不当横穿
    return null;
  }
  const invDet = 1 / det;
  const s = sub3(origin, tri.a);
  const u = dot3(s, p) * invDet;
  if (u < -ENDPOINT_EPS || u > 1 + ENDPOINT_EPS) return null;
  const q = cross(s, e1);
  const v = dot3(dir, q) * invDet;
  if (v < -ENDPOINT_EPS || u + v > 1 + ENDPOINT_EPS) return null;
  const tDist = dot3(e2, q) * invDet; // 沿 dir 的实际距离参数
  // 开区间：严格 0 < tDist < rayLen
  if (!(tDist > ENDPOINT_EPS && tDist < rayLen - ENDPOINT_EPS)) return null;
  // 数值贴边时夹回三角形内，避免 -1e-10 这类噪声
  const uu = Math.max(0, Math.min(1, u));
  const vv = Math.max(0, Math.min(1, uu + v > 1 ? 1 - uu : v));
  return {
    faceId: tri.faceId,
    meshId: tri.meshId,
    t: tDist / rayLen,
    bary: [1 - uu - vv, uu, vv],
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function shade(
  material: RGB,
  ambient: RGB,
  n: Vec3,
  lightDir: Vec3 | null,
): RGB {
  if (!lightDir) {
    // 光点与 P 重合：光向未定义，该点只给环境色
    return { r: clamp01(ambient.r), g: clamp01(ambient.g), b: clamp01(ambient.b) };
  }
  const ndl = Math.max(0, dot3(n, lightDir));
  return {
    r: clamp01(ambient.r + material.r * ndl),
    g: clamp01(ambient.g + material.g * ndl),
    b: clamp01(ambient.b + material.b * ndl),
  };
}

/** 三角形世界法线（按顶点顺序，双面光照用其与光向量点积，max(.,0) 兜底） */
function faceNormal(tri: WorldTriangle): Vec3 {
  return normalize(cross(sub3(tri.b, tri.a), sub3(tri.c, tri.a)));
}

// ---------------------------------------------------------------------------
// 空间索引
// ---------------------------------------------------------------------------

interface BBox {
  min: Vec3;
  max: Vec3;
}

function triBBox(t: WorldTriangle): BBox {
  const min: Vec3 = [
    Math.min(t.a[0], t.b[0], t.c[0]),
    Math.min(t.a[1], t.b[1], t.c[1]),
    Math.min(t.a[2], t.b[2], t.c[2]),
  ];
  const max: Vec3 = [
    Math.max(t.a[0], t.b[0], t.c[0]),
    Math.max(t.a[1], t.b[1], t.c[1]),
    Math.max(t.a[2], t.b[2], t.c[2]),
  ];
  return { min, max };
}

function unionBBox(a: BBox, b: BBox): BBox {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

/**
 * 线段与轴对齐包围盒的 slab 测试，开区间 (0,1)。
 * 返回 true 仅表示线段可能穿过盒子，盒内仍须逐三角核验。
 */
function segmentHitsBox(box: BBox, origin: Vec3, dir: Vec3, rayLen: number): boolean {
  let tmin = 0;
  let tmax = rayLen;
  for (let axis = 0; axis < 3; axis++) {
    const d = dir[axis];
    const o = origin[axis];
    if (Math.abs(d) < PARALLEL_EPS) {
      if (o < box.min[axis] - ENDPOINT_EPS || o > box.max[axis] + ENDPOINT_EPS) return false;
    } else {
      let t1 = (box.min[axis] - o) / d;
      let t2 = (box.max[axis] - o) / d;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax + ENDPOINT_EPS) return false;
    }
  }
  // 开区间：穿过点必须严格落在线段内部
  return tmax > ENDPOINT_EPS && tmin < rayLen - ENDPOINT_EPS;
}

interface BvhNode {
  box: BBox;
  /** 叶节点：候选原面下标列表；内部节点为 null */
  tris: number[] | null;
  left: BvhNode | null;
  right: BvhNode | null;
}

/**
 * 三角 BVH：按最长轴中点递归划分。树减少跨格面的重复引用，但查询要遍历沿途盒子；
 * 每个面只在一个叶子里，indexReferences 计数 = 写入叶子的面引用总数（=面数）。
 */
export function buildBvh(tris: WorldTriangle[]): { root: BvhNode; references: number; buildMs: number } {
  const t0 = performance.now();
  const boxes = tris.map(triBBox);
  let references = 0;

  const build = (ids: number[]): BvhNode => {
    let box: BBox = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const i of ids) box = unionBBox(box, boxes[i]);
    if (ids.length <= 4) {
      references += ids.length;
      return { box, tris: ids, left: null, right: null };
    }
    // 最长轴
    const extent: Vec3 = [
      box.max[0] - box.min[0],
      box.max[1] - box.min[1],
      box.max[2] - box.min[2],
    ];
    const axis = extent[0] >= extent[1] && extent[0] >= extent[2] ? 0 : extent[1] >= extent[2] ? 1 : 2;
    const mid = (box.min[axis] + box.max[axis]) * 0.5;
    const leftIds: number[] = [];
    const rightIds: number[] = [];
    for (const i of ids) {
      const center = (boxes[i].min[axis] + boxes[i].max[axis]) * 0.5;
      (center < mid ? leftIds : rightIds).push(i);
    }
    // 中点退化（全部落到一侧）时按数量对半切，保证递归终止
    if (leftIds.length === 0 || rightIds.length === 0) {
      const sorted = [...ids].sort(
        (i, j) => (boxes[i].min[axis] + boxes[i].max[axis]) - (boxes[j].min[axis] + boxes[j].max[axis]),
      );
      const half = sorted.length >> 1;
      return {
        box,
        tris: null,
        left: build(sorted.slice(0, half)),
        right: build(sorted.slice(half)),
      };
    }
    return { box, tris: null, left: build(leftIds), right: build(rightIds) };
  };

  const emptyRoot: BvhNode = {
    box: { min: [0, 0, 0], max: [0, 0, 0] }, tris: [], left: null, right: null,
  };
  const root = tris.length ? build(tris.map((_, i) => i)) : emptyRoot;
  return { root, references, buildMs: performance.now() - t0 };
}

interface UniformGrid {
  origin: Vec3;
  cellSize: Vec3;
  nx: number;
  ny: number;
  nz: number;
  /** 每个格内的原面下标；跨格大面在每个相交格各复制一次引用 */
  cells: number[][];
  references: number;
  buildMs: number;
}

/**
 * 均匀网格：邻接规整、DDA 顺序访问，但横跨场景的细长/大面会被复制进很多格，
 * 经过的空格也产生访问。references 计每个面在每个相交格的复制。
 */
export function buildUniformGrid(tris: WorldTriangle[], targetCells = 24): UniformGrid {
  const t0 = performance.now();
  if (tris.length === 0) {
    return {
      origin: [0, 0, 0], cellSize: [1, 1, 1], nx: 0, ny: 0, nz: 0,
      cells: [], references: 0, buildMs: performance.now() - t0,
    };
  }
  let bounds = triBBox(tris[0]);
  for (let i = 1; i < tris.length; i++) bounds = unionBBox(bounds, triBBox(tris[i]));
  const span: Vec3 = [
    Math.max(1e-6, bounds.max[0] - bounds.min[0]),
    Math.max(1e-6, bounds.max[1] - bounds.min[1]),
    Math.max(1e-6, bounds.max[2] - bounds.min[2]),
  ];
  // 让每轴格数与场景边长成比例，总体格数约 targetCells^3
  const maxSpan = Math.max(span[0], span[1], span[2]);
  const nx = Math.max(1, Math.round((targetCells * span[0]) / maxSpan));
  const ny = Math.max(1, Math.round((targetCells * span[1]) / maxSpan));
  const nz = Math.max(1, Math.round((targetCells * span[2]) / maxSpan));
  const cellSize: Vec3 = [span[0] / nx, span[1] / ny, span[2] / nz];
  const cells: number[][] = Array.from({ length: nx * ny * nz }, () => []);
  let references = 0;

  const idx = (ix: number, iy: number, iz: number) => ix + iy * nx + iz * nx * ny;
  const clampCell = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
  for (let ti = 0; ti < tris.length; ti++) {
    const b = triBBox(tris[ti]);
    // 边界点（如 z 恰为 bounds.max）浮点下可能算出 n，两端都夹到 [0,n-1]
    const x0 = clampCell(Math.floor((b.min[0] - bounds.min[0]) / cellSize[0]), nx);
    const x1 = clampCell(Math.floor((b.max[0] - bounds.min[0]) / cellSize[0]), nx);
    const y0 = clampCell(Math.floor((b.min[1] - bounds.min[1]) / cellSize[1]), ny);
    const y1 = clampCell(Math.floor((b.max[1] - bounds.min[1]) / cellSize[1]), ny);
    const z0 = clampCell(Math.floor((b.min[2] - bounds.min[2]) / cellSize[2]), nz);
    const z1 = clampCell(Math.floor((b.max[2] - bounds.min[2]) / cellSize[2]), nz);
    for (let iz = z0; iz <= z1; iz++) {
      for (let iy = y0; iy <= y1; iy++) {
        for (let ix = x0; ix <= x1; ix++) {
          cells[idx(ix, iy, iz)].push(ti);
          references++; // 大面/细长面在每个相交格各计一次复制
        }
      }
    }
  }
  return {
    origin: bounds.min, cellSize, nx, ny, nz, cells, references,
    buildMs: performance.now() - t0,
  };
}

/**
 * 3D DDA：沿开线段顺序枚举相交格（Amanatides & Woo）。
 * 对每个访问到的格调用 visit；线段离开网格或越过 t=rayLen 即停止。
 */
function ddaCells(
  grid: UniformGrid,
  origin: Vec3,
  dir: Vec3,
  rayLen: number,
  visit: (cellIndex: number) => void,
): void {
  const { origin: go, cellSize, nx, ny, nz } = grid;
  // 起点所在格（夹到网格内）
  let ix = Math.floor((origin[0] - go[0]) / cellSize[0]);
  let iy = Math.floor((origin[1] - go[1]) / cellSize[1]);
  let iz = Math.floor((origin[2] - go[2]) / cellSize[2]);
  const stepX = dir[0] > 0 ? 1 : dir[0] < 0 ? -1 : 0;
  const stepY = dir[1] > 0 ? 1 : dir[1] < 0 ? -1 : 0;
  const stepZ = dir[2] > 0 ? 1 : dir[2] < 0 ? -1 : 0;
  // 到下一垂直边界的距离参数
  const nextBound = (o: number, g: number, cs: number, i: number, step: number, d: number): number => {
    if (step === 0) return Infinity;
    const boundary = g + (i + (step > 0 ? 1 : 0)) * cs;
    return (boundary - o) / d;
  };
  let tMaxX = nextBound(origin[0], go[0], cellSize[0], ix, stepX, dir[0]);
  let tMaxY = nextBound(origin[1], go[1], cellSize[1], iy, stepY, dir[1]);
  let tMaxZ = nextBound(origin[2], go[2], cellSize[2], iz, stepZ, dir[2]);
  const tDeltaX = stepX === 0 ? Infinity : Math.abs(cellSize[0] / dir[0]);
  const tDeltaY = stepY === 0 ? Infinity : Math.abs(cellSize[1] / dir[1]);
  const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(cellSize[2] / dir[2]);

  // 起点在网格外时，先把线推进到入网点
  const inGrid = (x: number, y: number, z: number) =>
    x >= 0 && x < nx && y >= 0 && y < ny && z >= 0 && z < nz;
  let guard = 0;
  const maxSteps = nx + ny + nz + 2;
  while (!inGrid(ix, iy, iz) && guard++ <= maxSteps) {
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) { ix += stepX; tMaxX += tDeltaX; }
    else if (tMaxY <= tMaxZ) { iy += stepY; tMaxY += tDeltaY; }
    else { iz += stepZ; tMaxZ += tDeltaZ; }
  }
  guard = 0;
  while (inGrid(ix, iy, iz) && guard++ <= maxSteps) {
    visit(ix + iy * nx + iz * nx * ny);
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
      if (tMaxX >= rayLen) break;
      ix += stepX; tMaxX += tDeltaX;
    } else if (tMaxY <= tMaxZ) {
      if (tMaxY >= rayLen) break;
      iy += stepY; tMaxY += tDeltaY;
    } else {
      if (tMaxZ >= rayLen) break;
      iz += stepZ; tMaxZ += tDeltaZ;
    }
  }
}

// ---------------------------------------------------------------------------
// 查询器：统一封装三种索引，输出相同遮挡结论与各自访问计数
// ---------------------------------------------------------------------------

interface QueryCounters {
  boxOrCellVisits: number;
  boxOrCellSkips: number;
  triangleTests: number;
  triangleHits: number;
}

export interface ShadowIndex {
  mode: ShadowIndexMode;
  stats: { buildMs: number; indexReferences: number };
  /** 查询开线段；selfFaceId 的自身面号从候选排除。返回首个命中（t 最小）或 null */
  query: (
    origin: Vec3,
    dir: Vec3,
    rayLen: number,
    selfFaceId: number,
    counters: QueryCounters,
    record?: ShadowCandidateTrace[],
  ) => RayTriHit | null;
}

export function buildShadowIndex(mode: ShadowIndexMode, tris: WorldTriangle[]): ShadowIndex {
  if (mode === 'bvh') {
    const { root, references, buildMs } = buildBvh(tris);
    const query: ShadowIndex['query'] = (origin, dir, rayLen, selfFaceId, counters, record) => {
      let best: RayTriHit | null = null;
      const walk = (node: BvhNode): void => {
        counters.boxOrCellVisits++;
        if (!segmentHitsBox(node.box, origin, dir, rayLen)) {
          counters.boxOrCellSkips++;
          return;
        }
        if (node.tris) {
          for (const ti of node.tris) {
            const tri = tris[ti];
            if (tri.faceId === selfFaceId) {
              record?.push({
                faceId: tri.faceId, meshId: tri.meshId, source: 'bvh-node',
                tested: false, hit: false, t: null, reason: '自身面号，从候选排除',
              });
              continue;
            }
            counters.triangleTests++;
            const hit = rayTriangleTest(tri, origin, dir, rayLen);
            if (hit) {
              counters.triangleHits++;
              record?.push({
                faceId: tri.faceId, meshId: tri.meshId, source: 'bvh-node',
                tested: true, hit: true, t: hit.t,
                reason: `真三角核验命中，t=${hit.t.toPrecision(6)} 严格位于 (0,1)`,
              });
              if (!best || hit.t < best.t) best = hit;
            } else {
              record?.push({
                faceId: tri.faceId, meshId: tri.meshId, source: 'bvh-node',
                tested: true, hit: false, t: null,
                reason: '核验未命中：平行/共面、面外或交点在开区间之外',
              });
            }
          }
          return;
        }
        if (node.left) walk(node.left);
        if (node.right) walk(node.right);
      };
      walk(root);
      return best;
    };
    return { mode, stats: { buildMs, indexReferences: references }, query };
  }

  if (mode === 'grid') {
    const grid = buildUniformGrid(tris);
    const query: ShadowIndex['query'] = (origin, dir, rayLen, selfFaceId, counters, record) => {
      let best: RayTriHit | null = null;
      const seen = new Set<number>(); // 同一面被多格引用，每条光线内只核验一次
      ddaCells(grid, origin, dir, rayLen, (cellIndex) => {
        counters.boxOrCellVisits++;
        const cell = grid.cells[cellIndex];
        if (cell.length === 0) {
          counters.boxOrCellSkips++;
          return;
        }
        for (const ti of cell) {
          if (seen.has(ti)) continue;
          seen.add(ti);
          const tri = tris[ti];
          if (tri.faceId === selfFaceId) {
            record?.push({
              faceId: tri.faceId, meshId: tri.meshId, source: 'grid-cell',
              tested: false, hit: false, t: null, reason: '自身面号，从候选排除',
            });
            continue;
          }
          counters.triangleTests++;
          const hit = rayTriangleTest(tri, origin, dir, rayLen);
          if (hit) {
            counters.triangleHits++;
            record?.push({
              faceId: tri.faceId, meshId: tri.meshId, source: 'grid-cell',
              tested: true, hit: true, t: hit.t,
              reason: `DDA 格内真三角核验命中，t=${hit.t.toPrecision(6)} 严格位于 (0,1)`,
            });
            if (!best || hit.t < best.t) best = hit;
          } else {
            record?.push({
              faceId: tri.faceId, meshId: tri.meshId, source: 'grid-cell',
              tested: true, hit: false, t: null,
              reason: '格内核验未命中：平行/共面、面外或交点在开区间之外',
            });
          }
        }
      });
      return best;
    };
    return {
      mode,
      stats: { buildMs: grid.buildMs, indexReferences: grid.references },
      query,
    };
  }

  // brute：无空间索引，每个原面直检；盒/格访问计数恒为 0
  const query: ShadowIndex['query'] = (origin, dir, rayLen, selfFaceId, counters, record) => {
    let best: RayTriHit | null = null;
    for (const tri of tris) {
      if (tri.faceId === selfFaceId) {
        record?.push({
          faceId: tri.faceId, meshId: tri.meshId, source: 'brute',
          tested: false, hit: false, t: null, reason: '自身面号，从候选排除',
        });
        continue;
      }
      counters.triangleTests++;
      const hit = rayTriangleTest(tri, origin, dir, rayLen);
      if (hit) {
        counters.triangleHits++;
        record?.push({
          faceId: tri.faceId, meshId: tri.meshId, source: 'brute',
          tested: true, hit: true, t: hit.t,
          reason: `真三角核验命中，t=${hit.t.toPrecision(6)} 严格位于 (0,1)`,
        });
        if (!best || hit.t < best.t) best = hit;
      } else {
        record?.push({
          faceId: tri.faceId, meshId: tri.meshId, source: 'brute',
          tested: true, hit: false, t: null,
          reason: '核验未命中：平行/共面、面外或交点在开区间之外',
        });
      }
    }
    return best;
  };
  return { mode, stats: { buildMs: 0, indexReferences: 0 }, query };
}

// ---------------------------------------------------------------------------
// 世界点恢复与整帧阴影通道
// ---------------------------------------------------------------------------

export interface ShadowPassInput {
  scene: Scene;
  light: PointLight;
  mode: ShadowIndexMode;
  width: number;
  height: number;
  faceIdBuffer: Int32Array;
  betaBuffer: Float32Array;
  /** 光栅后的线性材质色缓冲（逐像素透视校正顶点色），将被就地改为阴影着色 */
  colorBuffer: Float32Array;
  /** 复用索引：几何指纹未变且模式相同时沿用，模拟灯移动不重建 */
  cached?: { fingerprint: string; mode: ShadowIndexMode; index: ShadowIndex } | null;
}

export interface ShadowPassOutput {
  data: {
    stats: ShadowStats;
    shadowedBuffer: Uint8Array;
    occluderBuffer: Int32Array;
    occluderTBuffer: Float32Array;
    lightPosition: [number, number, number];
    geometryVersion: number;
    materialBuffer: Float32Array;
  };
  index: ShadowIndex;
  fingerprint: string;
  rebuilt: boolean;
}

let geometryVersionCounter = 0;
const fingerprintVersions = new Map<string, number>();

function versionFor(fp: string): number {
  let v = fingerprintVersions.get(fp);
  if (v === undefined) {
    v = ++geometryVersionCounter;
    fingerprintVersions.set(fp, v);
  }
  return v;
}

/** 整帧阴影通道：恢复每个可见像素的 P，查开线段，按规则就地着色并产出统计 */
export function runShadowPass(input: ShadowPassInput): ShadowPassOutput {
  const { scene, light, mode, width, height, faceIdBuffer, betaBuffer, colorBuffer } = input;
  const n = width * height;
  const fp = geometryFingerprint(scene);
  const geometryVersion = versionFor(fp);
  const tris = collectWorldTriangles(scene);

  let index: ShadowIndex;
  let rebuilt: boolean;
  if (input.cached && input.cached.fingerprint === fp && input.cached.mode === mode) {
    index = input.cached.index;
    rebuilt = false;
  } else {
    index = buildShadowIndex(mode, tris);
    rebuilt = true;
  }
  const triByFace = new Map(tris.map((t) => [t.faceId, t]));

  // 保留着色前材质色，供检查器区分“材质色”与“最终阴影着色”
  const materialBuffer = new Float32Array(colorBuffer);

  const shadowedBuffer = new Uint8Array(n);
  const occluderBuffer = new Int32Array(n).fill(-1);
  const occluderTBuffer = new Float32Array(n).fill(NaN);

  const counters: QueryCounters = {
    boxOrCellVisits: 0,
    boxOrCellSkips: 0,
    triangleTests: 0,
    triangleHits: 0,
  };
  let shadowRays = 0;
  let shadowedPixels = 0;
  let undefinedDirPixels = 0;
  const L = light.position;

  for (let pi = 0; pi < n; pi++) {
    const faceId = faceIdBuffer[pi];
    if (faceId < 0) continue; // 背景像素不发阴影光线
    const tri = triByFace.get(faceId);
    if (!tri) continue;
    const b0 = betaBuffer[pi * 3];
    const b1 = betaBuffer[pi * 3 + 1];
    const b2 = betaBuffer[pi * 3 + 2];
    const P: Vec3 = [
      b0 * tri.a[0] + b1 * tri.b[0] + b2 * tri.c[0],
      b0 * tri.a[1] + b1 * tri.b[1] + b2 * tri.c[1],
      b0 * tri.a[2] + b1 * tri.b[2] + b2 * tri.c[2],
    ];
    const normal = faceNormal(tri);
    const material: RGB = {
      r: colorBuffer[pi * 3],
      g: colorBuffer[pi * 3 + 1],
      b: colorBuffer[pi * 3 + 2],
    };

    const toLight = sub3(L, P);
    const rayLen = Math.hypot(toLight[0], toLight[1], toLight[2]);
    let lightDir: Vec3 | null;
    if (rayLen < PARALLEL_EPS) {
      // 光点与 P 重合：光向未定义，只给环境色，不发相交查询
      undefinedDirPixels++;
      lightDir = null;
      const c = shade(material, light.ambient, normal, null);
      colorBuffer[pi * 3] = c.r;
      colorBuffer[pi * 3 + 1] = c.g;
      colorBuffer[pi * 3 + 2] = c.b;
      shadowedBuffer[pi] = 1;
      shadowedPixels++;
      continue;
    }
    lightDir = normalize(toLight);
    shadowRays++;
    // 查询用单位光向量：Möller 的 t 即距离，与 rayLen 比较得到开区间 (0,1)
    const hit = index.query(P, lightDir, rayLen, faceId, counters);

    let out: RGB;
    if (hit) {
      shadowedBuffer[pi] = 1;
      occluderBuffer[pi] = hit.faceId;
      occluderTBuffer[pi] = hit.t;
      shadowedPixels++;
      out = { r: clamp01(light.ambient.r), g: clamp01(light.ambient.g), b: clamp01(light.ambient.b) };
    } else {
      out = shade(material, light.ambient, normal, lightDir);
    }
    colorBuffer[pi * 3] = out.r;
    colorBuffer[pi * 3 + 1] = out.g;
    colorBuffer[pi * 3 + 2] = out.b;
  }

  const stats: ShadowStats = {
    indexMode: mode,
    rebuilt,
    buildMs: rebuilt ? index.stats.buildMs : 0,
    indexReferences: rebuilt ? index.stats.indexReferences : 0,
    shadowRays,
    boxOrCellVisits: counters.boxOrCellVisits,
    boxOrCellSkips: counters.boxOrCellSkips,
    triangleTests: counters.triangleTests,
    triangleHits: counters.triangleHits,
    shadowedPixels,
    undefinedDirPixels,
  };

  return {
    data: {
      stats,
      shadowedBuffer,
      occluderBuffer,
      occluderTBuffer,
      lightPosition: [L[0], L[1], L[2]],
      geometryVersion,
      materialBuffer,
    },
    index,
    fingerprint: fp,
    rebuilt,
  };
}

/**
 * 单像素阴影解释：恢复 P/L/首次遮挡面与 t，并逐候选记录排除依据。
 * 与整帧通道使用同一套索引与相交核验，保证画面阴影与具体三角见证一致。
 */
export function explainShadowPixel(
  scene: Scene,
  mode: ShadowIndexMode,
  px: number,
  py: number,
  frame: {
    frameId: number;
    width: number;
    faceIdBuffer: Int32Array;
    betaBuffer: Float32Array;
    colorBuffer: Float32Array;
    /** 阴影帧提供着色前材质色；缺省（未开点光）退回颜色缓冲 */
    materialBuffer?: Float32Array;
  },
): ShadowExplanation | null {
  const light = scene.pointLight;
  if (!light) return null;
  const pi = py * frame.width + px;
  const faceId = frame.faceIdBuffer[pi];
  if (faceId < 0) return null;
  const tris = collectWorldTriangles(scene);
  const tri = tris.find((t) => t.faceId === faceId);
  if (!tri) return null;

  const b0 = frame.betaBuffer[pi * 3];
  const b1 = frame.betaBuffer[pi * 3 + 1];
  const b2 = frame.betaBuffer[pi * 3 + 2];
  const P: Vec3 = [
    b0 * tri.a[0] + b1 * tri.b[0] + b2 * tri.c[0],
    b0 * tri.a[1] + b1 * tri.b[1] + b2 * tri.c[1],
    b0 * tri.a[2] + b1 * tri.b[2] + b2 * tri.c[2],
  ];
  const normal = faceNormal(tri);
  const matSrc = frame.materialBuffer ?? frame.colorBuffer;
  const material: RGB = {
    r: matSrc[pi * 3],
    g: matSrc[pi * 3 + 1],
    b: matSrc[pi * 3 + 2],
  };
  const L = light.position;
  const toLight = sub3(L, P);
  const rayLen = Math.hypot(toLight[0], toLight[1], toLight[2]);
  const candidates: ShadowCandidateTrace[] = [];
  const counters: QueryCounters = {
    boxOrCellVisits: 0, boxOrCellSkips: 0, triangleTests: 0, triangleHits: 0,
  };

  let lightDir: Vec3 | null = null;
  let firstOccluder: RayTriHit | null = null;
  let shaded: RGB;
  let shadowed = false;

  if (rayLen < PARALLEL_EPS) {
    shaded = { r: clamp01(light.ambient.r), g: clamp01(light.ambient.g), b: clamp01(light.ambient.b) };
    shadowed = true;
  } else {
    lightDir = normalize(toLight);
    const index = buildShadowIndex(mode, tris);
    firstOccluder = index.query(P, lightDir, rayLen, faceId, counters, candidates);
    if (firstOccluder) {
      shadowed = true;
      shaded = { r: clamp01(light.ambient.r), g: clamp01(light.ambient.g), b: clamp01(light.ambient.b) };
    } else {
      shaded = shade(material, light.ambient, normal, lightDir);
    }
  }

  const stats: ShadowStats = {
    indexMode: mode,
    rebuilt: true,
    buildMs: 0,
    indexReferences: mode === 'brute' ? 0 : countReferences(mode, tris),
    shadowRays: rayLen < PARALLEL_EPS ? 0 : 1,
    boxOrCellVisits: counters.boxOrCellVisits,
    boxOrCellSkips: counters.boxOrCellSkips,
    triangleTests: counters.triangleTests,
    triangleHits: counters.triangleHits,
    shadowedPixels: shadowed ? 1 : 0,
    undefinedDirPixels: rayLen < PARALLEL_EPS ? 1 : 0,
  };

  return {
    frameId: frame.frameId,
    px, py,
    P,
    L: [L[0], L[1], L[2]],
    selfFaceId: faceId,
    lightDir,
    firstOccluder,
    shadowed,
    shaded,
    material,
    ambient: { ...light.ambient },
    candidates,
    stats,
  };
}

function countReferences(mode: ShadowIndexMode, tris: WorldTriangle[]): number {
  if (mode === 'bvh') return buildBvh(tris).references;
  if (mode === 'grid') return buildUniformGrid(tris).references;
  return 0;
}

/** 供 UI/基准直接构造一次索引（20 次拖灯复用同一索引的基准在 benchmark 模块） */
export function makeIndexForScene(scene: Scene, mode: ShadowIndexMode): {
  index: ShadowIndex;
  tris: WorldTriangle[];
  fingerprint: string;
} {
  const tris = collectWorldTriangles(scene);
  const index = buildShadowIndex(mode, tris);
  return { index, tris, fingerprint: geometryFingerprint(scene) };
}
