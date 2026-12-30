# step-studio

STEP モデルをブラウザで確認・撮影するための参照専用ビューア。

- **検査モード**（`app/index.html`）: アセンブリ表示、断面、計測、レビュー注釈
- **撮影モード**（`app/photo.html`）: マテリアル、環境、場面プリセット、PNG撮影

## AI エージェントへ

運用・保守・機能変更の手順と確定仕様は **[AGENTS.md](AGENTS.md)** に集約されている。作業前に必ず読むこと。設計判断の経緯は `DESIGN.md`、場面スキーマは `PHOTO-SCENES.md`。

## このリポジトリに含まれないもの

バイナリ資産はスナップショットの対象外のため、実働環境側にのみ存在する:

- `app/assets/occt-import-js.wasm`（OCCT ランタイム）
- `app/photo/assets/studio.exr`（環境マップ。無くても RoomEnvironment にフォールバックする）

棚のデータ（STEP ファイル、`manifest.json`）と証明書も含まない。それらはストレージ＋配信サーバ側で管理される（手順は AGENTS.md）。
