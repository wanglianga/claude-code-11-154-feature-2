import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CanvasView } from './components/CanvasView';
import { SceneEditor } from './components/SceneEditor';
import { PixelInspector } from './components/PixelInspector';
import { StatsPanel } from './components/StatsPanel';
import { BenchmarkPanel } from './components/BenchmarkPanel';
import { StoragePanel } from './components/StoragePanel';
import { ShadowPanel } from './components/ShadowPanel';
import { renderFrame, inspectPixel, type RenderOutput } from './raster/rasterizer';
import { explainShadowPixel } from './raster/shadow';
import {
  buildDefaultScene,
  buildNearClipScene,
  buildOverlapScene,
  buildPointLightScene,
  buildScatteredScene,
  buildShadowStressScene,
} from './raster/scenes';
import { runValidations, type ValidationCase } from './raster/validation';
import { exportColorPng, exportDepthBin, exportDepthCsv, exportDepthPng } from './raster/display';
import { isValidScene, listSavedScenes } from './raster/storage';
import type { SavedScene, Scene, ShadowExplanation, ShadowIndexMode, TraversalStrategy } from './raster/types';

type Tab = 'edit' | 'shadow' | 'inspect' | 'stats' | 'validate' | 'storage';

export default function App(): React.ReactElement {
  const [scene, setScene] = useState<Scene>(() => buildDefaultScene());
  const [strategy, setStrategy] = useState<TraversalStrategy>('direct-bbox');
  const [shadowMode, setShadowMode] = useState<ShadowIndexMode>('bvh');
  const [showDepth, setShowDepth] = useState(false);
  const [frame, setFrame] = useState<RenderOutput | null>(null);
  const [selectedPixel, setSelectedPixel] = useState<{ x: number; y: number } | null>(null);
  const [stale, setStale] = useState(false);
  const [tab, setTab] = useState<Tab>('edit');
  const [autoRender, setAutoRender] = useState(false);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const [validations, setValidations] = useState<ValidationCase[] | []>([]);
  const [selectedMeshId, setSelectedMeshId] = useState<string>('');
  const frameSeq = useRef(0);
  const autoTimer = useRef<number | null>(null);
  // 阴影索引跨帧缓存：同几何同模式拖灯时复用，移动一片面后由指纹判定强制重建
  const shadowCacheRef = useRef<RenderOutput['shadowCache']>(null);

  const notify = (msg: string, ok = true): void => {
    setToast({ msg, ok });
    window.setTimeout(() => setToast(null), 3200);
  };

  const cameraValid = scene.camera.near > 0 && scene.camera.far > scene.camera.near;

  // 重新打开页面时自动恢复最近保存的场景（含所选像素）并立即重绘
  useEffect(() => {
    let cancelled = false;
    listSavedScenes()
      .then((items) => {
        const rec = items[0];
        if (cancelled || !rec || !isValidScene(rec.scene)) return;
        setScene(rec.scene);
        setSelectedPixel(rec.selectedPixel ?? null);
        if (rec.shadowIndexMode) setShadowMode(rec.shadowIndexMode);
        frameSeq.current += 1;
        const f = renderFrame(rec.scene, strategy, frameSeq.current, {
          shadowMode: rec.shadowIndexMode ?? shadowMode,
          shadowCache: null,
        });
        shadowCacheRef.current = f.shadowCache ?? null;
        setFrame(f);
        setStale(false);
        notify(`已自动恢复最近保存的场景「${rec.name}」并按帧 #${frameSeq.current} 重绘`, true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doRender = (nextScene: Scene, nextStrategy: TraversalStrategy): void => {
    if (!(nextScene.camera.near > 0 && nextScene.camera.far > nextScene.camera.near)) {
      notify('相机近远参数非法（要求 0 < n < f），已拒绝渲染', false);
      return;
    }
    frameSeq.current += 1;
    const f = renderFrame(nextScene, nextStrategy, frameSeq.current, {
      shadowMode,
      shadowCache: shadowCacheRef.current,
    });
    shadowCacheRef.current = f.shadowCache ?? null;
    setFrame(f);
    setStale(false);
  };

  const changeShadowMode = (m: ShadowIndexMode): void => {
    setShadowMode(m);
    shadowCacheRef.current = null; // 换索引模式必须重建
    if (frame) {
      frameSeq.current += 1;
      const f = renderFrame(scene, strategy, frameSeq.current, { shadowMode: m, shadowCache: null });
      shadowCacheRef.current = f.shadowCache ?? null;
      setFrame(f);
    }
  };

  const updateScene = (next: Scene): void => {
    setScene(next);
    setStale(true);
    if (autoRender) {
      if (autoTimer.current) window.clearTimeout(autoTimer.current);
      autoTimer.current = window.setTimeout(() => doRender(next, strategy), 180);
    }
  };

  const changeStrategy = (s: TraversalStrategy): void => {
    setStrategy(s);
    if (frame) doRender(scene, s); // 同场景同相机，仅换遍历策略
  };

  const traces = useMemo(
    () => (frame && selectedPixel ? inspectPixel(frame, selectedPixel.x, selectedPixel.y) : []),
    [frame, selectedPixel],
  );

  // 点光阴影解释：与画面同一套原世界三角核验，恢复 P/L/首次遮挡面/t/逐候选依据
  const shadowExplain = useMemo<ShadowExplanation | null>(() => {
    if (!frame || !selectedPixel || !scene.pointLight?.enabled || !frame.shadow) return null;
    return explainShadowPixel(
      scene,
      shadowMode,
      selectedPixel.x,
      selectedPixel.y,
      {
        frameId: frame.frameId,
        width: frame.width,
        faceIdBuffer: frame.faceIdBuffer,
        betaBuffer: frame.betaBuffer,
        colorBuffer: frame.colorBuffer,
        materialBuffer: frame.shadow.materialBuffer,
      },
    );
  }, [frame, selectedPixel, scene, shadowMode]);

  const loadPreset = (builder: () => Scene): void => {
    const s = builder();
    setScene(s);
    setSelectedPixel(null);
    setStale(true);
    shadowCacheRef.current = null; // 预设切换几何，索引不可复用
    if (autoRender) doRender(s, strategy);
  };

  const restore = (rec: SavedScene): void => {
    setScene(rec.scene);
    setSelectedPixel(rec.selectedPixel ?? null);
    setStale(true);
    shadowCacheRef.current = null;
    doRender(rec.scene, strategy);
    setTab('inspect');
  };

  const nudgeEye = (axis: 0 | 1 | 2, delta: number): void => {
    const eye: [number, number, number] = [...scene.camera.eye];
    eye[axis] += delta;
    updateScene({ ...scene, camera: { ...scene.camera, eye } });
  };

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>三维光栅实验台</h1>
          <span className="subtitle">纯 CPU 管线 · 齐次裁剪 → 透视除法 → 边函数光栅 · Canvas ImageData · IndexedDB</span>
        </div>
        <div className="topbar-actions">
          {(['direct-bbox', 'tiled-bin'] as TraversalStrategy[]).map((s) => (
            <button key={s} className={strategy === s ? 'chip active' : 'chip'} onClick={() => changeStrategy(s)}>
              {s === 'direct-bbox' ? '逐面直接扫框' : '固定屏块分箱'}
            </button>
          ))}
          <label className="check">
            <input type="checkbox" checked={showDepth} onChange={(e) => setShowDepth(e.target.checked)} />
            显示深度图
          </label>
          <label className="check">
            <input type="checkbox" checked={autoRender} onChange={(e) => setAutoRender(e.target.checked)} />
            自动渲染
          </label>
          <button className="primary" onClick={() => doRender(scene, strategy)} disabled={!cameraValid}>
            渲染一帧
          </button>
        </div>
      </header>

      <div className="main">
        <div className="left-pane">
          <div className="preset-row">
            <button onClick={() => loadPreset(buildDefaultScene)}>彩色立方体</button>
            <button onClick={() => loadPreset(buildScatteredScene)}>1000 分散小面</button>
            <button onClick={() => loadPreset(buildOverlapScene)}>1000 斜细长面+重叠</button>
            <button onClick={() => loadPreset(buildNearClipScene)}>穿越近面</button>
            <button onClick={() => loadPreset(buildPointLightScene)}>点光阴影样例</button>
            <button onClick={() => loadPreset(buildShadowStressScene)}>万面+细长挡片</button>
          </div>
          <CanvasView
            frame={frame}
            showDepth={showDepth}
            selectedPixel={selectedPixel}
            stale={stale}
            onPick={(x, y) => {
              setSelectedPixel({ x, y });
              setTab('inspect');
            }}
          />
          <div className="camera-nudge">
            <span>移动相机 eye：</span>
            {([0, 1, 2] as const).map((axis) => (
              <React.Fragment key={axis}>
                <button onClick={() => nudgeEye(axis, -0.2)}>{['−X', '−Y', '−Z'][axis]}</button>
                <button onClick={() => nudgeEye(axis, 0.2)}>{['+X', '+Y', '+Z'][axis]}</button>
              </React.Fragment>
            ))}
          </div>
          <div className="export-row">
            <button disabled={!frame} onClick={() => frame && exportColorPng(frame)}>导出颜色 PNG</button>
            <button disabled={!frame} onClick={() => frame && exportDepthPng(frame)}>导出深度 PNG</button>
            <button disabled={!frame} onClick={() => frame && exportDepthCsv(frame)}>导出深度 CSV</button>
            <button disabled={!frame} onClick={() => frame && exportDepthBin(frame)}>导出深度+面号 BIN</button>
          </div>
        </div>

        <aside className="right-pane">
          <nav className="tabs">
            {([
              ['edit', '场景编辑'],
              ['shadow', '点光阴影'],
              ['inspect', '像素追踪'],
              ['stats', '帧统计/基准'],
              ['validate', '内置验证'],
              ['storage', '保存/恢复'],
            ] as Array<[Tab, string]>).map(([key, label]) => (
              <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>
                {label}
              </button>
            ))}
          </nav>
          <div className="tab-body">
            {tab === 'edit' && (
              <SceneEditor
                scene={scene}
                selectedMesh={selectedMeshId || scene.meshes[0]?.id || ''}
                onSelectMesh={setSelectedMeshId}
                onSceneChange={updateScene}
              />
            )}
            {tab === 'shadow' && (
              <ShadowPanel
                scene={scene}
                onSceneChange={updateScene}
                shadowMode={shadowMode}
                onShadowModeChange={changeShadowMode}
                frame={frame}
                onRender={() => doRender(scene, strategy)}
                onRenderScene={(s) => doRender(s, strategy)}
                notify={notify}
              />
            )}
            {tab === 'inspect' && (
              <PixelInspector pixel={selectedPixel} traces={traces}
                frameId={frame?.frameId ?? 0} stale={stale} shadow={shadowExplain} />
            )}
            {tab === 'stats' && (
              <>
                <StatsPanel frame={frame} />
                <BenchmarkPanel />
              </>
            )}
            {tab === 'validate' && (
              <div className="validate">
                <button className="primary" onClick={() => setValidations(runValidations())}>
                  运行内置数值验证
                </button>
                <ul className="validation-list">
                  {validations.map((v) => (
                    <li key={v.name} className={v.pass ? 'pass' : 'fail'}>
                      <b>{v.pass ? '✓' : '✗'} {v.name}</b>
                      <span className="muted">{v.detail}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {tab === 'storage' && (
              <StoragePanel scene={scene} frameId={frame?.frameId ?? 0}
                selectedPixel={selectedPixel} onRestore={restore} notify={notify}
                shadowExplanation={shadowExplain} shadowIndexMode={shadowMode} />
            )}
          </div>
        </aside>
      </div>

      {toast && <div className={`toast ${toast.ok ? 'ok' : 'err'}`}>{toast.msg}</div>}
    </div>
  );
}
