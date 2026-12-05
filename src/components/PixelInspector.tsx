import React from 'react';
import type { SampleTrace, ShadowExplanation } from '../raster/types';
import { linearToSrgb } from '../raster/display';

interface Props {
  pixel: { x: number; y: number } | null;
  traces: SampleTrace[];
  frameId: number;
  stale: boolean;
  /** 点光阴影页对该像素的解释（无点光/背景像素时为 null） */
  shadow?: ShadowExplanation | null;
}

function swatch(c: { r: number; g: number; b: number }): string {
  return `rgb(${Math.round(linearToSrgb(c.r) * 255)}, ${Math.round(linearToSrgb(c.g) * 255)}, ${Math.round(linearToSrgb(c.b) * 255)})`;
}

const fmt = (v: number | null | undefined): string =>
  v === null || v === undefined || Number.isNaN(v) ? '—' : v.toPrecision(6);
const fmtV = (v: number[]): string => `[${v.map((x) => x.toPrecision(5)).join(', ')}]`;

/** 点光阴影解释卡：P/L、首次遮挡面与 t、逐候选排除依据 */
function ShadowSection({ s }: { s: ShadowExplanation }): React.ReactElement {
  return (
    <div className={`shadow-explain ${s.shadowed ? 'is-shadow' : 'is-lit'}`}>
      <div className="trace-title">
        <span className={`status ${s.shadowed ? 'lose' : 'win'}`}>
          {s.shadowed ? '只给环境色（被遮挡）' : '受光（无遮挡）'}
        </span>
        {s.lightDir === null && <span className="status out">光向未定义（L=P）</span>}
        <span className="color-swatch" style={{ background: swatch(s.shaded) }} title="最终阴影着色" />
      </div>
      <dl className="trace-grid">
        <dt>世界点 P（β 恢复）</dt><dd className="mono">{fmtV(s.P)}</dd>
        <dt>灯位 L</dt><dd className="mono">{fmtV(s.L)}</dd>
        <dt>自身面号（候选排除）</dt><dd>{s.selfFaceId}</dd>
        <dt>单位光向量 L̂</dt><dd className="mono">{s.lightDir ? fmtV(s.lightDir) : '未定义'}</dd>
        <dt>首次遮挡面 / t</dt>
        <dd>
          {s.firstOccluder
            ? `面 ${s.firstOccluder.faceId}（${s.firstOccluder.meshId}）· t=${fmt(s.firstOccluder.t)}`
            : '无（开线段 0<t<1 内无其他原三角）'}
        </dd>
        <dt>材质色</dt><dd className="mono">({fmt(s.material.r)}, {fmt(s.material.g)}, {fmt(s.material.b)})</dd>
        <dt>环境色</dt><dd className="mono">({fmt(s.ambient.r)}, {fmt(s.ambient.g)}, {fmt(s.ambient.b)})</dd>
        <dt>最终着色</dt><dd className="mono">({fmt(s.shaded.r)}, {fmt(s.shaded.g)}, {fmt(s.shaded.b)})</dd>
      </dl>
      <div className="cand-head">沿 P→L 逐候选核验（{s.candidates.length} 条，按索引访问顺序）</div>
      <div className="cand-list">
        {s.candidates.length === 0 && <div className="muted small">本索引路径未取出候选（如光线未进入任何格）。</div>}
        {s.candidates.slice(0, 40).map((c, i) => (
          <div key={`${c.faceId}-${i}`} className={`cand-row ${c.hit ? 'hit' : c.tested ? 'miss' : 'skip'}`}>
            <span className="face-chip">面 {c.faceId}</span>
            <span className="muted small">{c.source}</span>
            <span className="muted small">
              {c.tested ? (c.hit ? `命中 t=${fmt(c.t)}` : '核验未命中') : '未测试'}
            </span>
            <span className="cand-reason">{c.reason}</span>
          </div>
        ))}
        {s.candidates.length > 40 && <div className="muted small">…仅显示前 40 条，完整计数见统计面板。</div>}
      </div>
    </div>
  );
}

export function PixelInspector({ pixel, traces, frameId, stale, shadow }: Props): React.ReactElement {
  if (!pixel) {
    return <div className="inspector-empty">点击画布选取一个像素，查看该像素上全部候选样本。</div>;
  }
  return (
    <div className="inspector">
      <div className={`inspector-head${stale ? ' stale' : ''}`}>
        <div>
          像素 <b>({pixel.x}, {pixel.y})</b>（左下原点） · 解释帧 <b>#{frameId}</b>
        </div>
        {stale && <div className="warn">场景已修改但未重渲染：以下解释明确属于旧帧 #{frameId}</div>}
      </div>

      {shadow && <ShadowSection s={shadow} />}

      {traces.length === 0 && <div className="inspector-empty">该像素不在任何片段包围框内（背景）。</div>}
      {traces.length > 60 && (
        <p className="muted small">该像素候选样本 {traces.length} 条，仅展开前 60 条（胜出样本已置顶）；完整数据可导出 BIN/CSV。</p>
      )}
      <div className="trace-list">
        {traces.slice(0, 60).map((t) => (
          <div
            key={`${t.faceId}-${t.clipPiece}`}
            className={`trace-card${t.wroteDepth ? ' winner' : ''}${!t.covered ? ' outside' : ''}`}
          >
            <div className="trace-title">
              <span className="face-chip">面 {t.faceId}</span>
              <span className="piece-chip">裁剪片 #{t.clipPiece}</span>
              <span className="mesh-chip">{t.meshId}</span>
              {t.wroteDepth && <span className="status win">实际写入深度</span>}
              {!t.covered && <span className="status out">未覆盖（{t.rejectReason}）</span>}
              {t.covered && !t.wroteDepth && (
                <span className="status lose">
                  {t.rejectReason === 'tie-face' ? '同深度负于更小面号' : '被更近面遮挡'}
                </span>
              )}
              <span className="color-swatch" style={{ background: swatch(t.color) }} title="线性 RGB 经 sRGB 编码的色块" />
            </div>
            <dl className="trace-grid">
              <dt>边函数 E0,E1,E2</dt>
              <dd>{t.edgeValues.map((e) => fmt(e)).join(', ')}</dd>
              <dt>屏幕重心 λ</dt>
              <dd>[{t.lambda.map((e) => fmt(e)).join(', ')}]</dd>
              <dt>裁剪顶点 w</dt>
              <dd>[{t.w.map((e) => fmt(e)).join(', ')}]</dd>
              <dt>深度 z/w→[0,1]</dt>
              <dd>{fmt(t.depth)}（越小越近，屏幕线性）</dd>
              <dt>线性 RGB</dt>
              <dd>
                ({fmt(t.color.r)}, {fmt(t.color.g)}, {fmt(t.color.b)})
                <span className="muted"> 透视校正 Σ(λc/w)/Σ(λ/w)</span>
              </dd>
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}
