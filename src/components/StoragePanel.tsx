import React, { useEffect, useState } from 'react';
import {
  deleteSavedScene,
  listSavedScenes,
  loadSavedScene,
  saveSceneRecord,
  isValidScene,
} from '../raster/storage';
import type { SavedScene, Scene, ShadowExplanation, ShadowIndexMode } from '../raster/types';

interface Props {
  scene: Scene;
  frameId: number;
  selectedPixel: { x: number; y: number } | null;
  onRestore: (record: SavedScene) => void;
  notify: (msg: string, ok?: boolean) => void;
  /** 当前像素的点光阴影解释（含原面来源），随记录持久化，不依赖透明页 */
  shadowExplanation?: ShadowExplanation | null;
  shadowIndexMode?: ShadowIndexMode;
}

export function StoragePanel({
  scene, frameId, selectedPixel, onRestore, notify, shadowExplanation, shadowIndexMode,
}: Props): React.ReactElement {
  const [items, setItems] = useState<SavedScene[]>([]);
  const [name, setName] = React.useState(`场景 ${new Date().toLocaleString()}`);

  const refresh = (): void => {
    listSavedScenes().then(setItems).catch((e) => notify(`读取失败：${String(e)}`, false));
  };
  useEffect(refresh, []);

  const save = async (): Promise<void> => {
    const record: SavedScene = {
      id: `scene-${Date.now()}-${Math.round(performance.now())}`,
      name,
      savedAt: Date.now(),
      scene: structuredClone(scene),
      selectedPixel: selectedPixel ?? undefined,
      frameId,
      // 显式保存灯位（已在 scene.pointLight 内）与阴影解释的原面来源
      shadowExplanation: shadowExplanation ? structuredClone(shadowExplanation) : undefined,
      shadowIndexMode,
    };
    try {
      await saveSceneRecord(record);
      refresh();
      notify(
        shadowExplanation
          ? '场景、所选像素与阴影解释（P/L/首次遮挡面/t/候选依据）已保存'
          : '场景与所选像素已保存到 IndexedDB',
        true,
      );
    } catch (e) {
      notify(`保存失败：${String(e)}`, false);
    }
  };

  const restore = async (id: string): Promise<void> => {
    const rec = await loadSavedScene(id);
    if (rec && isValidScene(rec.scene)) {
      onRestore(rec);
      notify(`已恢复「${rec.name}」，将按保存的帧参数重新绘制`, true);
    } else {
      notify('记录结构无效，无法恢复', false);
    }
  };

  return (
    <div className="storage">
      <div className="save-row">
        <input value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary" onClick={save}>保存场景+所选像素</button>
      </div>
      <p className="muted">持久化于浏览器 IndexedDB（库 {`cpu-raster-lab`}）；重新打开页面后可恢复并重绘。</p>
      <div className="saved-list">
        {items.length === 0 && <div className="inspector-empty">暂无保存记录。</div>}
        {items.map((it) => (
          <div className="saved-item" key={it.id}>
            <div>
              <div>{it.name}</div>
              <div className="muted small">
                {new Date(it.savedAt).toLocaleString()} · 帧 #{it.frameId}
                {it.selectedPixel ? ` · 像素 (${it.selectedPixel.x}, ${it.selectedPixel.y})` : ''}
              </div>
              {it.shadowExplanation && (
                <div className="muted small shadow-saved">
                  阴影解释：P=({it.shadowExplanation.P.map((v) => v.toFixed(2)).join(', ')}) ·
                  L=({it.shadowExplanation.L.map((v) => v.toFixed(2)).join(', ')}) ·
                  {it.shadowExplanation.firstOccluder
                    ? `首次遮挡面 ${it.shadowExplanation.firstOccluder.faceId}（t=${it.shadowExplanation.firstOccluder.t.toFixed(3)}）`
                    : '无遮挡'}
                </div>
              )}
            </div>
            <div className="row-actions">
              <button onClick={() => restore(it.id)}>恢复重绘</button>
              <button onClick={async () => { await deleteSavedScene(it.id); refresh(); }}>删除</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
