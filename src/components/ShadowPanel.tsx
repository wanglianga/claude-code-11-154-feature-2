import React, { useState } from 'react';
import type { FrameResult, PointLight, Scene, ShadowIndexMode } from '../raster/types';
import {
  buildPointLightScene,
  buildShadowStressScene,
  moveOccluderBetween,
  moveOccluderBeyondLight,
  rgb,
} from '../raster/scenes';
import { runShadowBenchmark, type ShadowBenchRow } from '../raster/shadowBench';
import { NumberField, Section, StatRow } from './controls';

interface Props {
  scene: Scene;
  onSceneChange: (s: Scene) => void;
  shadowMode: ShadowIndexMode;
  onShadowModeChange: (m: ShadowIndexMode) => void;
  frame: FrameResult | null;
  onRender: () => void;
  /** 用指定场景立即渲染（移动挡片后避免拿到旧 state 闭包） */
  onRenderScene: (s: Scene) => void;
  notify: (msg: string, ok?: boolean) => void;
}

const MODE_LABEL: Record<ShadowIndexMode, string> = {
  brute: '蛮力（无索引）',
  bvh: '三角 BVH',
  grid: '均匀网格 DDA',
};

/**
 * 点光阴影页控件：灯位/环境色、空间索引模式、挡片移动与“拖灯 20 次+移面”基准。
 * 阴影只用基础不透明场景，无透明页；所有遮挡核验基于原世界三角形。
 */
export function ShadowPanel({
  scene, onSceneChange, shadowMode, onShadowModeChange, frame, onRender, onRenderScene, notify,
}: Props): React.ReactElement {
  const [rows, setRows] = useState<ShadowBenchRow[]>([]);
  const [running, setRunning] = useState(false);
  const light = scene.pointLight;

  const patchLight = (patch: Partial<PointLight>): void => {
    const cur = light ?? { position: [0, 0, 2] as [number, number, number], ambient: rgb(0.08, 0.08, 0.12), enabled: true };
    onSceneChange({ ...scene, pointLight: { ...cur, ...patch } });
  };

  const patchPos = (axis: 0 | 1 | 2, v: number): void => {
    const pos: [number, number, number] = [...(light?.position ?? [0, 0, 2])] as [number, number, number];
    pos[axis] = v;
    patchLight({ position: pos });
  };

  const patchAmbient = (ch: 'r' | 'g' | 'b', v: number): void => {
    const amb = { ...(light?.ambient ?? rgb(0.08, 0.08, 0.12)) };
    amb[ch] = Math.min(1, Math.max(0, v));
    patchLight({ ambient: amb });
  };

  const hasOccluder = scene.meshes.some((m) => m.id === 'occluder');

  const runBench = async (): Promise<void> => {
    setRunning(true);
    setRows([]);
    await new Promise((r) => setTimeout(r, 30));
    try {
      // 低分辨率纯 CPU 基准：3 模式 × (1 构建 + 20 拖灯 + 1 移面)，光栅只做一次。
      // 蛮力无索引为 O(光线×面)，32 分辨率下仍需十几秒，用于凸显索引收益。
      const out = runShadowBenchmark(undefined, 32);
      setRows(out);
      notify('点光阴影基准完成（20 次拖灯复用索引，移面后强制重建）', true);
    } catch (e) {
      notify(`基准失败：${String(e)}`, false);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="shadow-panel">
      <Section title="点光与环境色（无距离衰减）">
        <label className="check">
          <input
            type="checkbox"
            checked={!!light?.enabled}
            onChange={(e) => patchLight({ enabled: e.target.checked })}
          />
          启用点光硬阴影（世界空间开线段核验，非阴影贴图）
        </label>
        <div className="grid3">
          {([0, 1, 2] as const).map((axis) => (
            <NumberField
              key={axis}
              label={`灯位 L ${['X', 'Y', 'Z'][axis]}`}
              value={light?.position[axis] ?? 0}
              step={0.2}
              onChange={(v) => patchPos(axis, v)}
            />
          ))}
        </div>
        <div className="grid3">
          {(['r', 'g', 'b'] as const).map((ch) => (
            <NumberField
              key={ch}
              label={`环境色 ${ch.toUpperCase()}`}
              value={light?.ambient[ch] ?? 0}
              step={0.02}
              min={0}
              max={1}
              onChange={(v) => patchAmbient(ch, v)}
            />
          ))}
        </div>
        <p className="muted small">
          着色：被遮挡只给环境色；否则 环境色 + 材质色·max(n·L̂,0)，每通道限制 [0,1]。
        </p>
      </Section>

      <Section title="空间索引（最终都须同一三角核验）">
        <div className="row-actions">
          {(['brute', 'bvh', 'grid'] as ShadowIndexMode[]).map((m) => (
            <button
              key={m}
              className={shadowMode === m ? 'chip active' : 'chip'}
              onClick={() => onShadowModeChange(m)}
            >
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
        <p className="muted small">
          BVH 减少跨格面引用但要遍历盒；均匀网格邻接规整却复制大面并经过空格。
          三种索引的遮挡结论逐像素一致，仅访问计数不同。
        </p>
      </Section>

      <Section title="预设与挡片移动">
        <div className="row-actions">
          <button onClick={() => onSceneChange(buildPointLightScene())}>点光样例场</button>
          <button onClick={() => onSceneChange(buildShadowStressScene())}>万面+100 细长挡片</button>
        </div>
        {hasOccluder && (
          <div className="row-actions">
            <button
              onClick={() => {
                const next = moveOccluderBeyondLight(scene);
                onSceneChange(next);
                onRenderScene(next); // 用新几何立即渲染，避免旧 state 闭包
              }}
              title="挡片移到 z=3，位于灯 L 另一侧、开线段之外"
            >
              挡片移到 z=3（线段之外）
            </button>
            <button
              onClick={() => {
                const next = moveOccluderBetween(scene);
                onSceneChange(next);
                onRenderScene(next);
              }}
              title="挡片移回 z=1，恢复遮挡"
            >
              挡片移回 z=1（恢复遮挡）
            </button>
          </div>
        )}
        <button className="primary" onClick={onRender}>应用并渲染一帧</button>
      </Section>

      <Section title="本帧阴影计数">
        {!frame?.shadow ? (
          <div className="inspector-empty">启用点光并渲染后显示阴影通道计数。</div>
        ) : (
          <>
            <StatRow label="索引模式" value={MODE_LABEL[frame.shadow.stats.indexMode]} />
            <StatRow
              label="本帧是否重建索引"
              value={frame.shadow.stats.rebuilt ? '是（几何变更）' : '否（拖灯复用）'}
              hint="拖灯不重建；移动一片面后几何指纹变化必须重建"
            />
            <StatRow label="索引构建耗时" value={`${frame.shadow.stats.buildMs.toFixed(3)} ms`} />
            <StatRow label="索引面引用数" value={frame.shadow.stats.indexReferences.toLocaleString()}
              hint="BVH 叶引用 / 网格每格复制，各计一次" />
            <StatRow label="阴影光线（可见像素）" value={frame.shadow.stats.shadowRays.toLocaleString()} />
            <StatRow label="盒/格访问" value={frame.shadow.stats.boxOrCellVisits.toLocaleString()} />
            <StatRow label="盒/格整体排除" value={frame.shadow.stats.boxOrCellSkips.toLocaleString()} />
            <StatRow label="真三角测试" value={frame.shadow.stats.triangleTests.toLocaleString()} />
            <StatRow label="三角命中（确认遮挡）" value={frame.shadow.stats.triangleHits.toLocaleString()} />
            <StatRow label="被遮挡像素" value={frame.shadow.stats.shadowedPixels.toLocaleString()} />
            <StatRow label="光向未定义(L=P)像素" value={frame.shadow.stats.undefinedDirPixels.toLocaleString()} />
          </>
        )}
      </Section>

      <Section title="基准：固定几何拖灯 20 次再移动一片面">
        <button className="primary" onClick={runBench} disabled={running}>
          {running ? '基准运行中…（蛮力模式较慢）' : '运行点光阴影基准（32 分辨率）'}
        </button>
        {rows.length > 0 && (
          <table className="bench-table">
            <thead>
              <tr>
                <th>索引</th><th>构建ms</th><th>面引用</th><th>20 拖灯重建</th>
                <th>盒/格访问</th><th>三角测试</th><th>移面重建</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.mode}>
                  <td>{MODE_LABEL[r.mode]}</td>
                  <td>{r.buildMs.toFixed(2)}</td>
                  <td>{r.indexReferences.toLocaleString()}</td>
                  <td>{r.rebuildsDuringMoves}</td>
                  <td>{r.totalBoxOrCellVisits.toLocaleString()}</td>
                  <td>{r.totalTriangleTests.toLocaleString()}</td>
                  <td>{r.movedFaceRebuilt ? '是' : '否'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted small">
          拖灯阶段 rebuilt 必须为 0、构建记账为 0；移动一片面后下一帧 rebuilt=是，
          重建与大面复制都单独记账，不记作灯移动免费。
        </p>
      </Section>
    </div>
  );
}
