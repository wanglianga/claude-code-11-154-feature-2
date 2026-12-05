// 全局类型定义：场景、网格、相机、管线产物

/** 线性 RGB 顶点颜色，各分量限定 [0,1]（sRGB 转换由显示层负责） */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** 场景中的一个顶点：模型空间位置 + 线性 RGB 颜色 */
export interface MeshVertex {
  pos: [number, number, number];
  color: RGB;
}

/**
 * 三角网格。
 * indices 中每 3 个顶点索引组成一个三角形；三角形在数组中的序号
 * （faceId = 该三角形在 faces 中的下标）在裁剪、分箱、像素追踪全程保持稳定，
 * 裁剪产生多个片段也不会改变其来源面号。
 */
export interface TriangleMesh {
  id: string;
  name: string;
  vertices: MeshVertex[];
  /** 长度为 3 的倍数 */
  indices: number[];
  /**
   * 可选稳定面号（每三角形一个，与 indices 中三角形顺序对齐）。
   * 编辑增删面时保留既有面号不变；缺省时由光栅器按序号分配。
   * 同深度仲裁与像素追踪都使用该号。
   */
  faceIds?: number[];
  /** 模型矩阵（列主序 4x4），把模型空间变到世界空间 */
  modelMatrix: number[];
  visible: boolean;
}

/** 透视相机：相机固定面向负 Z（右手系 lookAt 约定） */
export interface PerspectiveCamera {
  eye: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  /** 垂直视场角（度） */
  fovYDeg: number;
  aspect: number;
  /** 近/远平面，要求 0 < n < f */
  near: number;
  far: number;
}

export interface Scene {
  meshes: TriangleMesh[];
  camera: PerspectiveCamera;
  /** 输出正方形边长（像素），实验台固定 1024 */
  resolution: number;
  background: RGB;
  /**
   * 点光（点光阴影页使用）。缺省或 enabled=false 时走原来的顶点色管线；
   * enabled=true 时渲染流程在光栅化后追加世界空间开线段遮挡查询并重新着色。
   */
  pointLight?: PointLight;
}

/** 点光：位置即光源，ambient 为用户给定环境色，无距离衰减 */
export interface PointLight {
  position: [number, number, number];
  ambient: RGB;
  enabled: boolean;
}

/** 阴影查询的空间索引策略：蛮力无索引 / 三角 BVH / 均匀网格 DDA */
export type ShadowIndexMode = 'brute' | 'bvh' | 'grid';

/** 光线与单个原世界三角形的相交核验结果（Möller–Trumbore，开区间 0<t<1） */
export interface RayTriHit {
  faceId: number;
  meshId: string;
  /** 光线参数 t：命中点 = P + t(L-P)，严格 0<t<1 */
  t: number;
  /** 命中处在候选三角形上的重心坐标 (u,v,w)，和为 1 */
  bary: [number, number, number];
}

/** 齐次裁剪空间顶点（透视除法之前） */
export interface ClipVertex {
  /** 齐次坐标 [x,y,z,w] */
  v: [number, number, number, number];
  /** 随同一线性参数插值得到的线性 RGB */
  color: RGB;
  /** 对原三角形三个顶点的重心权重，之和为 1（裁剪边上线性插值保持） */
  bary: [number, number, number];
}

/** 裁剪输出的一个三角片段，faceId 始终指向原始三角形 */
export interface ClippedTriangle {
  faceId: number;
  meshId: string;
  verts: [ClipVertex, ClipVertex, ClipVertex];
}

/** 光栅化期间一个候选像素样本的完整追踪记录 */
export interface SampleTrace {
  /** 帧序号，每次渲染递增；旧帧解释必须显式标注 */
  frameId: number;
  px: number;
  py: number;
  faceId: number;
  meshId: string;
  /** 该样本来自裁剪后的第几个片段（同面号可能有多片） */
  clipPiece: number;
  /** 屏幕空间三个边函数值（像素中心代入） */
  edgeValues: [number, number, number];
  /** 屏幕空间重心坐标（边函数归一化），和为 1 */
  lambda: [number, number, number];
  /** 三个裁剪顶点的 w（透视除法前） */
  w: [number, number, number];
  /** 屏幕线性插值深度 z/w 再映射到 [0,1]，越小越近 */
  depth: number;
  /** 透视校正颜色 Σ(λ c / w) / Σ(λ / w)，线性 RGB */
  color: RGB;
  /** 该样本是否通过覆盖与绕序测试 */
  covered: boolean;
  /** 是否真正写入了深度/颜色缓冲 */
  wroteDepth: boolean;
  /** 未写入原因（被更近面遮挡 / 同深度面号更大 / 未覆盖） */
  rejectReason?: 'outside' | 'occluded' | 'tie-face';
  /** 遍历策略 */
  strategy: TraversalStrategy;
}

export type TraversalStrategy = 'direct-bbox' | 'tiled-bin';

/** 分块（bin）统计：固定屏块上的引用与测试计数 */
export interface TileStats {
  tileX: number;
  tileY: number;
  /** 首次分箱阶段写入的面引用条数（含跨块面在每个覆盖块各计一次） */
  binReferences: number;
  /** 块内实际执行的候选样本测试数 */
  candidateTests: number;
  /** 整块判定为全覆盖而省略逐样本覆盖判定的次数（面数） */
  fullCoverSkips: number;
  /** 块角边函数界排除整块的次数 */
  blockRejects: number;
}

/** 一帧阴影通道的访问计数：索引构建/复制绝不记在灯移动的免费账上 */
export interface ShadowStats {
  indexMode: ShadowIndexMode;
  /** 本次查询前是否发生了索引构建（含几何变更后的重建） */
  rebuilt: boolean;
  /** 索引构建耗时（毫秒）；未构建为 0 */
  buildMs: number;
  /** 构建期写入索引的面引用条数（BVH 节点引用 / 网格每格复制，各计一次） */
  indexReferences: number;
  /** 参与查询的已可见像素数（即发出的阴影光线条数） */
  shadowRays: number;
  /** 盒（BVH 节点包围盒）或格（均匀网格单元）访问次数 */
  boxOrCellVisits: number;
  /** 被盒/格整体排除的次数（访问了但无相交候选面） */
  boxOrCellSkips: number;
  /** 真正执行的原世界三角形 Möller–Trumbore 测试次数 */
  triangleTests: number;
  /** 命中（确认遮挡）的三角形测试次数 */
  triangleHits: number;
  /** 最终判定被遮挡的像素数 */
  shadowedPixels: number;
  /** 光向未定义（L 与 P 重合）而只给环境色的像素数 */
  undefinedDirPixels: number;
}

/** 沿阴影光线逐候选的排除依据（像素检查器用） */
export interface ShadowCandidateTrace {
  faceId: number;
  meshId: string;
  /** 该候选由哪条索引路径取出（蛮力=全部原面直检） */
  source: 'brute' | 'bvh-node' | 'grid-cell';
  /** 是否做了真三角核验；被自身面号/端点规则提前排除时为 false */
  tested: boolean;
  /** 核验命中且 t 严格位于 (0,1) */
  hit: boolean;
  /** 核验得到的光线参数 t（未测试或未命中为 null） */
  t: number | null;
  /** 排除/命中的人类可读依据 */
  reason: string;
}

/** 单个像素的点光阴影解释（随保存记录持久化，不依赖任何透明页） */
export interface ShadowExplanation {
  frameId: number;
  px: number;
  py: number;
  /** 由三角重心恢复的世界点 P */
  P: [number, number, number];
  /** 灯位 L */
  L: [number, number, number];
  /** P 所在原面号（自身面，候选排除用） */
  selfFaceId: number;
  /** 单位光向量；L=P 时为 null（光向未定义） */
  lightDir: [number, number, number] | null;
  /** 首次遮挡面与参数 t；无遮挡为 null */
  firstOccluder: RayTriHit | null;
  /** 最终是否只给环境色 */
  shadowed: boolean;
  /** 着色后的线性 RGB（已逐通道限制 [0,1]） */
  shaded: RGB;
  /** 材质色（该像素透视校正顶点色） */
  material: RGB;
  ambient: RGB;
  /** 沿 P→L 实际访问/核验过的候选及排除依据（按索引访问顺序） */
  candidates: ShadowCandidateTrace[];
  stats: ShadowStats;
}

/** 一帧渲染的完整可追踪产物 */
export interface FrameResult {
  frameId: number;
  width: number;
  height: number;
  /** 线性 RGB，长度 width*height，空白像素为背景色 */
  colorBuffer: Float32Array;
  /** 深度缓冲 [0,1]，未写像素为 1（最远） */
  depthBuffer: Float32Array;
  /** 每像素胜出面号，-1 表示背景 */
  faceIdBuffer: Int32Array;
  /**
   * 每像素胜出样本对“原三角形三顶点”的重心权重 β（每像素 3 个 float）。
   * 点光阴影页据此把屏幕样本恢复成世界点 P；背景像素为 0。
   * 注意它是对原三角的重心，裁剪片段上由裁剪顶点携带的 bary 仿射组合得到。
   */
  betaBuffer: Float32Array;
  /** 裁剪片段总数（含被背面/退化剔除的统计前的合法片） */
  clippedPieceCount: number;
  /** 退化（面积为 0）被丢弃的片段数 */
  degenerateCount: number;
  /** 背面（屏幕空间顺时针）剔除片数 */
  backFaceCount: number;
  /** 实际写入深度的像素数 */
  depthWrites: number;
  /** 候选样本测试总数（边函数评估次数） */
  candidateTests: number;
  /** 分箱引用总数（仅 tiled-bin 策略有意义） */
  binReferences: number;
  /** 常驻数组峰值占用（字节），即缓冲+分箱结构 */
  residentBytes: number;
  strategy: TraversalStrategy;
  tileStats: TileStats[];
  /** 裁剪阶段每个原始面号产出的片段数（验证面号连续性用） */
  piecesPerFace: Map<number, number>;
  /** 渲染耗时（毫秒，performance.now 差值） */
  elapsedMs: number;
  /** 点光阴影页产物；仅当 scene.pointLight?.enabled 时存在 */
  shadow?: ShadowFrameData;
}

/** 阴影通道帧产物：统计、每像素遮挡标记与首次遮挡面，供画面与检查器共用 */
export interface ShadowFrameData {
  stats: ShadowStats;
  /** 每像素是否被遮挡（只给环境色），长度 width*height */
  shadowedBuffer: Uint8Array;
  /** 每像素首次遮挡面号，-1 表示无遮挡/背景 */
  occluderBuffer: Int32Array;
  /** 每像素首次遮挡参数 t，NaN 表示无 */
  occluderTBuffer: Float32Array;
  /** 阴影通道构建所用的灯位（移动一片面后几何版本变化会强制重建） */
  lightPosition: [number, number, number];
  /** 几何版本号：网格/变换/面编辑使其 +1，旧空间索引据此拒绝复用 */
  geometryVersion: number;
  /** 着色前的材质色缓冲（透视校正顶点色），供检查器区分材质与最终阴影色 */
  materialBuffer: Float32Array;
}

/** IndexedDB 持久化的保存包 */
export interface SavedScene {
  id: string;
  name: string;
  savedAt: number;
  scene: Scene;
  /** 用户选中的像素坐标（随场景一起保存，重开后可重新解释） */
  selectedPixel?: { x: number; y: number };
  /** 保存时的帧序号 */
  frameId: number;
  /**
   * 保存时的灯位与该像素的阴影解释（原面来源、P/L、首次遮挡面与 t、逐候选依据）。
   * 显式随记录持久化，恢复后不依赖任何透明页或当帧内存即可复述来源。
   */
  shadowExplanation?: ShadowExplanation;
  /** 保存时使用的空间索引模式 */
  shadowIndexMode?: ShadowIndexMode;
}
