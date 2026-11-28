# YouTube New Video Notifier (Shorts除外 & ライブ配信検知)

YouTubeのおすすめフィードの誘惑や「何を見るか迷う時間」をなくすため、**お気に入りチャンネルの新着（通常動画・ライブ配信、Shorts除外）と指定ゲームの注目ライブ配信をDiscordに通知するGitHub Actions自動化ツール** です。

## 特徴

1. **Shorts（ショート動画）を自動除外**:
   - `/videos` タブを巡回し、さらに軽量 `HEAD` リクエスト（リダイレクト判定）で Shorts を除外します。
2. **生活リズムに合わせた定時配信 & 無音待機**:
   - JST 06:19 / 12:19 / 17:19 / 19:19 / 21:19 / 23:19（混雑しにくい19分オフセット）にチェック。
   - 新着0件時は無音で終了します。
3. **複数Webhookルーティング & 人気ライブ検知**:
   - `channels.json` でチャンネルごとの監視タブ（`videos` / `streams`）、キーワードフィルタ（`includeKeywords`）、送信先Webhook環境変数（`webhookEnv`）を指定可能。
   - `discovery` 設定で指定クエリの現在進行中のライブ配信（同接閾値以上）を検知します。
4. **高い配信信頼性**:
   - Discord 送信に成功した動画 ID だけを `seen_videos.json` へ既読登録（送信失敗時は次回自動リトライ）。
   - 日英両ロケールの過去動画判定、429/5xx リトライ、メンション無効化、同時実行制御（`concurrency`）を備えます。

## 設定例（`channels.json`）

```json
{
  "channels": [
    {
      "name": "チャンネル名",
      "target": "@YouTubeHandle",
      "tabs": ["videos", "streams"],
      "includeKeywords": ["任意キーワード"],
      "webhookEnv": "DISCORD_WEBHOOK_STAR_RAIL"
    }
  ],
  "discovery": {
    "enabled": true,
    "name": "注目配信検知",
    "query": "崩壊スターレイル",
    "minViewers": 50,
    "webhookEnv": "DISCORD_WEBHOOK_STAR_RAIL"
  }
}
```

## ローカル検証・テスト

```powershell
npm ci
npm test          # ユニットテスト (node --test)
npm run dry-run   # 実サイト巡回のドライラン（Discord送信なし）
```

## GitHub Actions シークレット設定

- `DISCORD_WEBHOOK_URL`: 既定の通知先 Discord Webhook URL
- `DISCORD_WEBHOOK_STAR_RAIL`: スターレイル専用チャンネルの Webhook URL（未設定時は既定へフォールバック）
- **Workflow permissions**: `Read and write permissions`（`seen_videos.json` の自動保存に必要）
