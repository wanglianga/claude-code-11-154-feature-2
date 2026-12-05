// 场景工厂与网格编辑助手。所有随机数据用确定性 PRNG，保证基准可复现。

import { identity } from './math';
import type { PerspectiveCamera, RGB, Scene, TriangleMesh } from './types';

/** 可复现伪随机数生成器（mulberry32） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function defaultCamera(): PerspectiveCamera {
  return {
    eye: [0, 0, 0],
    target: [0, 0, -1],
    up: [0, 1, 0],
    fovYDeg: 60,
    aspect: 1,
    near: 0.5,
    far: 50,
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function rgb(r: number, g: number, b: number): RGB {
  return { r: clamp01(r), g: clamp01(g), b: clamp01(b) };
}

/**
 * 若三角形在 xy 平面（相机视角）上为顺时针，交换后两个顶点改为逆时针，
 * 避免随机生成的面被背面剔除。
 */
function ensureCCW(
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
): [[number, number, number], [number, number, number], [number, number, number]] {
  const cross2 =
    (p1[0] - p0[0]) * (p2[1] - p0[1]) -
    (p1[1] - p0[1]) * (p2[0] - p0[0]);
  return cross2 >= 0 ? [p0, p1, p2] : [p0, p2, p1];
}

/** 场景 A：1000 个分散小三角面，画面大片空白，直接扫框很轻 */
export function buildScatteredScene(seed = 42): Scene {
  const rnd = mulberry32(seed);
  const vertices: TriangleMesh['vertices'] = [];
  const indices: number[] = [];
  const faceIds: number[] = [];
  const palette: RGB[] = [
    rgb(0.95, 0.25, 0.2), rgb(0.2, 0.8, 0.35), rgb(0.25, 0.45, 0.95),
    rgb(0.95, 0.75, 0.15), rgb(0.7, 0.3, 0.95), rgb(0.15, 0.85, 0.85),
  ];
  for (let f = 0; f < 1000; f++) {
    const cx = (rnd() - 0.5) * 7;
    const cy = (rnd() - 0.5) * 7;
    const cz = -2 - rnd() * 8;
    const s = 0.08 + rnd() * 0.22;
    const a0 = rnd() * Math.PI * 2;
    const a1 = a0 + (1 / 3 + rnd() / 4) * Math.PI * 2;
    const a2 = a0 + (2 / 3 + rnd() / 4) * Math.PI * 2;
    const base = vertices.length;
    const pts = ensureCCW(
      [cx + Math.cos(a0) * s, cy + Math.sin(a0) * s, cz],
      [cx + Math.cos(a1) * s, cy + Math.sin(a1) * s, cz + (rnd() - 0.5) * s],
      [cx + Math.cos(a2) * s, cy + Math.sin(a2) * s, cz + (rnd() - 0.5) * s],
    );
    const col = palette[f % palette.length];
    for (const p of pts) {
      vertices.push({
        pos: p,
        color: rgb(
          clamp01(col.r + (rnd() - 0.5) * 0.2),
          clamp01(col.g + (rnd() - 0.5) * 0.2),
          clamp01(col.b + (rnd() - 0.5) * 0.2),
        ),
      });
    }
    indices.push(base, base + 1, base + 2);
    faceIds.push(f);
  }
  const mesh: TriangleMesh = {
    id: 'scattered-1000',
    name: '1000 个分散小面',
    vertices,
    indices,
    faceIds,
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  return {
    meshes: [mesh],
    camera: defaultCamera(),
    resolution: 1024,
    background: rgb(0.02, 0.02, 0.03),
  };
}

/** 场景 B：1000 条横跨屏幕的斜细长面，并夹若干大重叠面，屏块被反复访问 */
export function buildOverlapScene(seed = 7): Scene {
  const rnd = mulberry32(seed);
  const vertices: TriangleMesh['vertices'] = [];
  const indices: number[] = [];
  const faceIds: number[] = [];
  let fid = 0;

  const pushTri = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    c: RGB,
  ) => {
    const pts = ensureCCW(p0, p1, p2);
    const base = vertices.length;
    for (const p of pts) vertices.push({ pos: p, color: { ...c } });
    indices.push(base, base + 1, base + 2);
    faceIds.push(fid++);
  };

  for (let i = 0; i < 1000; i++) {
    // 沿对角线横跨视野的细长条：两端离屏很远，宽度很窄，深度随机
    const z0 = -2 - rnd() * 6;
    const z1 = z0 + (rnd() - 0.5) * 1.5;
    const t = rnd();
    const yOff = (rnd() - 0.5) * 2.4;
    const width = 0.02 + rnd() * 0.08;
    const p0: [number, number, number] = [-9, -9 + yOff, z0];
    const p1: [number, number, number] = [9, 9 + yOff, z1];
    const p2: [number, number, number] = [-9 + width * 4, -9 + yOff + width, z0 + 0.3];
    const col = rgb(0.2 + rnd() * 0.8, 0.2 + rnd() * 0.8, 0.2 + rnd() * 0.8);
    pushTri(p0, p1, p2, col);
    void t;
  }

  // 大重叠面：8 个覆盖大部分视野的四边形（每块 2 个三角形），深度穿插
  for (let q = 0; q < 8; q++) {
    const z = -2.5 - q * 0.9 - rnd() * 0.2;
    const half = 3.2 + rnd() * 1.2;
    const c1 = rgb(rnd(), rnd(), rnd());
    const c2 = rgb(rnd(), rnd(), rnd());
    const base = vertices.length;
    const corners: Array<[number, number, number]> = [
      [-half, -half, z], [half, -half, z], [half, half, z], [-half, half, z],
    ];
    for (const p of corners) vertices.push({ pos: p, color: { ...c1 } });
    (vertices[base + 2] as { color: RGB }).color = { ...c2 };
    (vertices[base + 3] as { color: RGB }).color = { ...c2 };
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    faceIds.push(fid++, fid++);
  }

  const mesh: TriangleMesh = {
    id: 'overlap-1000',
    name: '1000 斜细长面 + 大重叠面',
    vertices,
    indices,
    faceIds,
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  return {
    meshes: [mesh],
    camera: defaultCamera(),
    resolution: 1024,
    background: rgb(0.02, 0.02, 0.03),
  };
}

/**
 * 点光阴影样例场（题目精确数值）。
 * 接收点 P=(0,0,0)，灯 L=(0,0,2)；地面大三角经过原点（质心即 P），
 * 挡片在 z=1，顶点 (-1,-1,1)、(1,-1,1)、(0,1,1)，应遮挡 P。
 * 把挡片移到 z=3 后整面位于灯的另一侧（线段之外），不再遮挡。
 */
export function buildPointLightScene(): Scene {
  const ground: TriangleMesh = {
    id: 'ground',
    name: '接收面（含原点 P）',
    // 大三角，质心恰为 (0,0,0)，相机俯视可见
    vertices: [
      { pos: [-4, -4, 0], color: rgb(0.8, 0.8, 0.8) },
      { pos: [4, -4, 0], color: rgb(0.8, 0.8, 0.8) },
      { pos: [0, 4, 0], color: rgb(0.8, 0.8, 0.8) },
    ],
    indices: [0, 1, 2],
    faceIds: [0],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  const occluder: TriangleMesh = {
    id: 'occluder',
    name: '挡片三角（可在 z1 / z3 间移动）',
    vertices: [
      { pos: [-1, -1, 1], color: rgb(0.95, 0.35, 0.25) },
      { pos: [1, -1, 1], color: rgb(0.95, 0.35, 0.25) },
      { pos: [0, 1, 1], color: rgb(0.95, 0.35, 0.25) },
    ],
    indices: [0, 1, 2],
    faceIds: [1],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  const cam = defaultCamera();
  // 从 +Z 上方斜看，使 z=0 接收面与 z=1 挡片都在视锥内
  cam.eye = [0, -5.5, 2.2];
  cam.target = [0, 0, 0.6];
  cam.near = 0.1;
  cam.far = 60;
  return {
    meshes: [ground, occluder],
    camera: cam,
    resolution: 512,
    background: rgb(0.02, 0.02, 0.03),
    pointLight: {
      position: [0, 0, 2],
      ambient: rgb(0.08, 0.08, 0.12),
      enabled: true,
    },
  };
}

/**
 * 把点光样例场的挡片整体平移到 z=3（灯的另一侧，线段 P→L 之外）。
 * 通过修改挡片网格顶点产生新的几何指纹，旧空间索引必须重建。
 */
export function moveOccluderBeyondLight(scene: Scene): Scene {
  return {
    ...scene,
    meshes: scene.meshes.map((m) => {
      if (m.id !== 'occluder') return m;
      return {
        ...m,
        vertices: m.vertices.map((v) => ({
          pos: [v.pos[0], v.pos[1], v.pos[2] + 2] as [number, number, number],
          color: { ...v.color },
        })),
      };
    }),
  };
}

/** 把挡片移回 z=1（与 moveOccluderBeyondLight 互逆） */
export function moveOccluderBetween(scene: Scene): Scene {
  return {
    ...scene,
    meshes: scene.meshes.map((m) => {
      if (m.id !== 'occluder') return m;
      return {
        ...m,
        vertices: m.vertices.map((v) => ({
          pos: [v.pos[0], v.pos[1], v.pos[2] - 2] as [number, number, number],
          color: { ...v.color },
        })),
      };
    }),
  };
}

/**
 * 点光阴影压力场：10000 个小三角组成若干紧凑簇，外加 100 片横跨场景的细长挡片，
 * 以及一个接收地面。小而集中的面适合被空间盒/格整体排除，细长挡片穿过很多格、
 * 在均匀网格里被大量复制。全部为基础不透明场景，无透明页。
 */
export function buildShadowStressScene(seed = 11): Scene {
  const rnd = mulberry32(seed);
  const vertices: TriangleMesh['vertices'] = [];
  const indices: number[] = [];
  const faceIds: number[] = [];
  let fid = 0;

  const pushTri = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    c: RGB,
  ) => {
    const pts = ensureCCW(p0, p1, p2);
    const base = vertices.length;
    for (const p of pts) vertices.push({ pos: p, color: { ...c } });
    indices.push(base, base + 1, base + 2);
    faceIds.push(fid++);
  };

  // 1) 一万个小三角，聚成 8 个紧凑簇
  const CLUSTERS = 8;
  const clusterCenters: Array<[number, number, number]> = [];
  for (let k = 0; k < CLUSTERS; k++) {
    clusterCenters.push([
      (rnd() - 0.5) * 12,
      (rnd() - 0.5) * 12,
      -2 - rnd() * 8,
    ]);
  }
  for (let i = 0; i < 10000; i++) {
    const ctr = clusterCenters[i % CLUSTERS];
    const cx = ctr[0] + (rnd() - 0.5) * 1.6;
    const cy = ctr[1] + (rnd() - 0.5) * 1.6;
    const cz = ctr[2] + (rnd() - 0.5) * 1.6;
    const s = 0.04 + rnd() * 0.1;
    const a0 = rnd() * Math.PI * 2;
    const a1 = a0 + (1 / 3 + rnd() / 4) * Math.PI * 2;
    const a2 = a0 + (2 / 3 + rnd() / 4) * Math.PI * 2;
    const col = rgb(0.25 + rnd() * 0.6, 0.25 + rnd() * 0.6, 0.25 + rnd() * 0.6);
    pushTri(
      [cx + Math.cos(a0) * s, cy + Math.sin(a0) * s, cz],
      [cx + Math.cos(a1) * s, cy + Math.sin(a1) * s, cz + (rnd() - 0.5) * s],
      [cx + Math.cos(a2) * s, cy + Math.sin(a2) * s, cz + (rnd() - 0.5) * s],
      col,
    );
  }

  const clusterMesh: TriangleMesh = {
    id: 'clusters-10000',
    name: '一万小三角（8 簇）',
    vertices,
    indices,
    faceIds,
    modelMatrix: Array.from(identity()),
    visible: true,
  };

  // 2) 100 片横跨场景的细长挡片，深度散布在灯与接收区之间
  const bladeVerts: TriangleMesh['vertices'] = [];
  const bladeIdx: number[] = [];
  const bladeFaceIds: number[] = [];
  let bfid = fid;
  for (let i = 0; i < 100; i++) {
    const z = 1 + rnd() * 6;
    const yOff = (rnd() - 0.5) * 10;
    const width = 0.02 + rnd() * 0.06; // 极窄
    const base = bladeVerts.length;
    const c = rgb(0.95, 0.4, 0.3);
    const pts = ensureCCW(
      [-12, -12 + yOff, z],
      [12, 12 + yOff, z + (rnd() - 0.5) * 0.6],
      [-12 + width * 5, -12 + yOff + width, z + 0.2],
    );
    for (const p of pts) bladeVerts.push({ pos: p, color: { ...c } });
    bladeIdx.push(base, base + 1, base + 2);
    bladeFaceIds.push(bfid++);
  }
  const bladeMesh: TriangleMesh = {
    id: 'blades-100',
    name: '100 片横跨场景细长挡片',
    vertices: bladeVerts,
    indices: bladeIdx,
    faceIds: bladeFaceIds,
    modelMatrix: Array.from(identity()),
    visible: true,
  };

  // 3) 接收地面（z=0 大三角），面号排在最后
  const ground: TriangleMesh = {
    id: 'ground',
    name: '接收地面',
    vertices: [
      { pos: [-16, -16, 0], color: rgb(0.75, 0.75, 0.78) },
      { pos: [16, -16, 0], color: rgb(0.75, 0.75, 0.78) },
      { pos: [0, 16, 0], color: rgb(0.75, 0.75, 0.78) },
    ],
    indices: [0, 1, 2],
    faceIds: [bfid],
    modelMatrix: Array.from(identity()),
    visible: true,
  };

  const cam = defaultCamera();
  cam.eye = [0, -10, 6];
  cam.target = [0, 0, -2];
  cam.near = 0.1;
  cam.far = 80;
  return {
    meshes: [clusterMesh, bladeMesh, ground],
    camera: cam,
    resolution: 512,
    background: rgb(0.02, 0.02, 0.03),
    pointLight: {
      position: [0, 0, 9],
      ambient: rgb(0.07, 0.07, 0.1),
      enabled: true,
    },
  };
}

/** 近平面穿越场景：一个三角形跨在近平面两侧，应被连续裁出多片而非整面消失 */
export function buildNearClipScene(): Scene {
  const mesh: TriangleMesh = {
    id: 'near-clip',
    name: '穿越近平面的三角形',
    vertices: [
      // 一个顶点在相机与近平面之间（z=-0.2，near=0.5），另两个在远侧
      { pos: [-0.8, -0.8, -0.2], color: rgb(1, 0, 0) },
      { pos: [1.2, -0.6, -4], color: rgb(0, 1, 0) },
      { pos: [0.2, 1.2, -4], color: rgb(0, 0, 1) },
    ],
    indices: [0, 1, 2],
    faceIds: [0],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  const cam = defaultCamera();
  cam.near = 0.5;
  return {
    meshes: [mesh],
    camera: cam,
    resolution: 256,
    background: rgb(0.02, 0.02, 0.03),
  };
}

/** 默认启动场景：一个彩色立方体 + 一个地面网格 */
export function buildDefaultScene(): Scene {
  const cube = makeCube();
  return {
    meshes: [cube],
    camera: { ...defaultCamera(), eye: [2.2, 1.6, 3.2], target: [0, 0, 0] },
    resolution: 1024,
    background: rgb(0.03, 0.035, 0.05),
  };
}

export function makeCube(): TriangleMesh {
  type V = TriangleMesh['vertices'][number];
  const c = (r: number, g: number, b: number): RGB => rgb(r, g, b);
  const verts: V[] = [
    { pos: [-1, -1, -1], color: c(0.9, 0.2, 0.2) },
    { pos: [1, -1, -1], color: c(0.9, 0.5, 0.2) },
    { pos: [1, 1, -1], color: c(0.9, 0.9, 0.2) },
    { pos: [-1, 1, -1], color: c(0.2, 0.9, 0.3) },
    { pos: [-1, -1, 1], color: c(0.2, 0.5, 0.95) },
    { pos: [1, -1, 1], color: c(0.5, 0.2, 0.95) },
    { pos: [1, 1, 1], color: c(0.95, 0.3, 0.7) },
    { pos: [-1, 1, 1], color: c(0.2, 0.9, 0.9) },
  ];
  // 统一逆时针（从面外侧看）
  const indices = [
    0, 2, 1, 0, 3, 2, // 后
    4, 5, 6, 4, 6, 7, // 前
    0, 1, 5, 0, 5, 4, // 下
    3, 7, 6, 3, 6, 2, // 上
    0, 4, 7, 0, 7, 3, // 左
    1, 2, 6, 1, 6, 5, // 右
  ];
  return {
    id: 'cube',
    name: '彩色立方体',
    vertices: verts,
    indices,
    faceIds: indices.filter((_, i) => i % 3 === 0).map((_, i) => i),
    modelMatrix: Array.from(identity()),
    visible: true,
  };
}

// ---- 网格编辑：稳定面号 ----

/** 新增三角形，返回新网格；新面号 = 现有最大面号 + 1，旧面号一律不变 */
export function addTriangle(
  mesh: TriangleMesh,
  points: [TriangleMesh['vertices'][number], TriangleMesh['vertices'][number], TriangleMesh['vertices'][number]],
): TriangleMesh {
  const base = mesh.vertices.length;
  const existing = mesh.faceIds ?? [];
  const nextId = existing.length ? Math.max(...existing) + 1 : 0;
  return {
    ...mesh,
    vertices: [...mesh.vertices, ...points],
    indices: [...mesh.indices, base, base + 1, base + 2],
    faceIds: [...existing, nextId],
  };
}

/** 删除第 localFace 个三角形；其余面号保持不变 */
export function removeTriangle(mesh: TriangleMesh, localFace: number): TriangleMesh {
  const vertices = mesh.vertices.map((v) => ({ ...v, color: { ...v.color } }));
  const indices: number[] = [];
  const faceIds: number[] = [];
  const old = mesh.faceIds ?? mesh.indices.filter((_, i) => i % 3 === 0).map((_, i) => i);
  for (let f = 0; f < mesh.indices.length / 3; f++) {
    if (f === localFace) continue;
    indices.push(mesh.indices[f * 3], mesh.indices[f * 3 + 1], mesh.indices[f * 3 + 2]);
    faceIds.push(old[f]);
  }
  return { ...mesh, vertices, indices, faceIds };
}
