# 撮影モード JSON → Blender 本番レンダリング

STEPビューア撮影モードが書き出す設定 JSON（`step-viewer-photo` v3 / v2）を
Blender / Cycles で読んで本番画質で描く消費者スクリプト。
「スタジオ（three）で画角とライティングの当たりを取り、最後だけ Cycles」
という役割分担の後段。

## 使い方

```bash
blender -b -P render_from_photo_json.py -- \
  --json  minimap36-photo-20261109.json \
  --model minimap36.glb \
  --out   render.png \
  [--samples 128] [--scale 100] [--light-scale 1.0] [--env-scale 1.0] \
  [--env studio.exr] [--save-blend scene.blend]
```

- `--model` は Blender が読める形式（glb/gltf/stl/obj/fbx）。STEP は直接
  読めないので OCCT 等で glTF 化したものを渡す。内蔵 minimap36 の製品構成は
  既存の glTF/STL アセット（render-spike 側で組み立てたもの等）を使う。
- `--env` 省略時、JSON の `environmentSource` が `studio.exr` なら
  `../app/photo/assets/studio.exr` を自動で使う。
- 解像度は JSON の `capture.size` が正本。`--scale` は % 指定（試写用）。

## 変換の方針

- カメラ・ライト位置は JSON の `blender*` 参考値（(x,-z,y) 変換済み）を正とする。
- ライト強さ: three の照度 I/d² と数値が揃うよう放射強度 (W/sr) = I (cd)
  とみなし `energy = I × Ω`（Ω はスポット立体角）。ACES と AgX の差があるため
  最終的には `--light-scale` / `--env-scale` で目視校正する前提。
- 露出は `exposureEV` を Blender の exposure（EV）へそのまま入れる。
- マテリアルは photo.js の PRESETS 表（linear RGB）を埋め込みで再現。
  `preset=step` は取り込んだ素材のまま、`custom` は hex を linear 化して
  JSON の metal/rough を使う。部品の対応付けは key/name 由来のトークンで照合し、
  合わない部品は WARN を出して飛ばす。
- セット（台座・壁・床）と分解（explode）は photo.js の寸法式・並び式を移植。
  wall の姿勢は three の Rx(+90°) と等価な Blender X 軸 +90° 回転（モデル中心まわり）。

## 検証済み（2026-11-10、Blender 4.5.15 ヘッドレス / この VM）

- museum: minimap36.glb + v3 形式のテスト JSON で、台座・3灯・環境・
  カメラが再現され、ケースが台座上に正しく描画されることを目視確認。
- wall: 同モデルで壁掛け姿勢（上面がカメラ向き）・暗背景・左右スポットを目視確認。
- テスト成果物: `~/workspace/render-spike/photo-json-test.png` /
  `photo-json-test-wall.png`（設定 JSON も同フォルダ）。

## 未検証・既知の制限

- three 側の実書き出し JSON での通し確認はまだ（テスト JSON は exportState の
  形式を再現して手組みしたもの）。実ファイルが手に入ったら一度通すこと。
- 明るさの絶対値は three と一致しない（トーンマッピング差）。初回は
  `--light-scale` / `--env-scale` の校正が要る。今回のテスト画も three 側より
  やや暗めに出ている。
- ビーズブラストの微細ノイズ（roughnessMap/bump）は未再現。粗さの平均値のみ。
- explode は複数部品モデルでの実地確認がまだ。
- 製品構成（スイッチ＋キャップ付き）の glTF を渡した場合の部品名照合は、
  実アセットのオブジェクト名に合わせてトークンの調整が要る可能性がある。
- 正本の置き場所は未決定。この `tools/` はローカル下書きで、cube / OneDrive
  側への配布は通常の step-viewer 配布フローに合わせて別途行うこと。
