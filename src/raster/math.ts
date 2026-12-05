// 最小 4x4 列主序矩阵与向量数学（全部纯 CPU，无 WebGL 参与）

export type Mat4 = Float32Array; // 长度 16，列主序
export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

export function identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  // 结果 = a * b（列主序）
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[k * 4 + row] * b[col * 4 + k];
      }
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

export function transformPoint(m: Mat4, p: Vec3): Vec4 {
  const [x, y, z] = p;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
    m[3] * x + m[7] * y + m[11] * z + m[15],
  ];
}

export function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/**
 * 右手系 lookAt：相机位于 eye，朝向 target，即相机看向自身局部 -Z。
 * 与 WebGL/OpenGL 约定一致。
 */
export function lookAt(eye: Vec3, target: Vec3, upHint: Vec3): Mat4 {
  const f = normalize(sub3(target, eye)); // 相机 -Z 方向
  const s = normalize(cross(f, upHint)); // 相机 +X
  const u = cross(s, f); // 相机 +Y
  const m = identity();
  // 旋转部分（行主写法转列主序存储）
  m[0] = s[0]; m[4] = s[1]; m[8] = s[2];
  m[1] = u[0]; m[5] = u[1]; m[9] = u[2];
  m[2] = -f[0]; m[6] = -f[1]; m[10] = -f[2];
  // 平移
  m[12] = -dot3(s, eye);
  m[13] = -dot3(u, eye);
  m[14] = dot3(f, eye);
  return m;
}

/**
 * OpenGL 风格透视投影，输出裁剪坐标，约定：
 *   -w <= x,y,z <= w 为可见视锥（w>0 时）
 *   近平面 n、远平面 f，0 < n < f；相机面向 -Z。
 * 裁剪空间 z_clip 范围 [-w, w]，透视除法后 NDC z ∈ [-1,1]。
 */
export function perspective(fovYDeg: number, aspect: number, n: number, f: number): Mat4 {
  if (!(n > 0 && f > n)) {
    throw new Error(`透视参数非法：要求 0 < near < far，当前 near=${n}, far=${f}`);
  }
  const t = 1 / Math.tan((fovYDeg * Math.PI) / 360); // fov/2 的 tan 倒数
  const m = new Float32Array(16);
  m[0] = t / aspect;
  m[5] = t;
  m[10] = (f + n) / (n - f);
  m[11] = -1;
  m[14] = (2 * f * n) / (n - f);
  return m;
}

/** 平移 × 旋转（欧拉角，弧度，XYZ 顺序）× 缩放 合成的模型矩阵 */
export function modelMatrix(
  translation: Vec3,
  rotRad: Vec3,
  scale: Vec3,
): Mat4 {
  const [rx, ry, rz] = rotRad;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  // Rx
  const Rx = identity();
  Rx[5] = cx; Rx[6] = -sx; Rx[9] = sx; Rx[10] = cx;
  // Ry
  const Ry = identity();
  Ry[0] = cy; Ry[2] = sy; Ry[8] = -sy; Ry[10] = cy;
  // Rz
  const Rz = identity();
  Rz[0] = cz; Rz[4] = -sz; Rz[1] = sz; Rz[5] = cz;
  const R = multiply(multiply(Rz, Ry), Rx);

  const S = identity();
  S[0] = scale[0]; S[5] = scale[1]; S[10] = scale[2];

  const T = identity();
  T[12] = translation[0];
  T[13] = translation[1];
  T[14] = translation[2];

  return multiply(multiply(T, R), S);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
