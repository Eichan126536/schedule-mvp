# 工程管理MVP（iPhone対応：PWA）

## できること
- 工程（task_id / 工程名 / 開始・終了 / 前提 / 状態）を追加・編集・削除
- 依存の簡易検証（重複ID、存在しない前提、循環依存、開始>終了など）
- 簡易ガント（週）表示
- JSONエクスポート/インポート
- PWA（オフライン対応）

## iPhoneで動かす方法（推奨）
このフォルダを **HTTPS** で配信してください。例：
- GitHub Pages
- Cloudflare Pages
- Vercel / Netlify
- 社内Webサーバ（HTTPS必須）

Safariで開き、共有ボタン → 「ホーム画面に追加」でアプリ化できます。

## ローカル確認（PC）
Pythonがあるなら：

```bash
python -m http.server 8000
```

http://localhost:8000 を開く。

※iPhoneのPWA化は HTTPS が必要です（localhostは例外的）。

## データ保存
端末内の localStorage に保存します（サーバ同期は未実装）。

## 次の拡張案
- CSV入出力（Excel互換）
- 変更差分ハイライト（前回計画との差分）
- 役所申請/図面/承諾の自動生成（ルール表＋工程表から派生）
- バックエンド（FastAPI + DB）で共有運用
