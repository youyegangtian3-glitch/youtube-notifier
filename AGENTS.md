# YouTube Notifier (`youtube-notifier`) — プロジェクト中核運用方針

YouTube 新着動画（Shorts除外・ダイジェスト・配信カタログ）を検出し Discord へ通知する Node.js ボット。

## 安全境界とテスト規約

- `npm test` は `node --import ./test/no-network-guard.mjs` により、テストモジュール読込み前に未モックの外部 `globalThis.fetch`（localhost からの外部リダイレクト含む）を構造的に遮断する。
- 本番 Discord Webhook (`DISCORD_WEBHOOK_URL` / `DISCORD_WEBHOOK_STAR_RAIL` / `DISCORD_WEBHOOK_VCR_STORY`) へテストから実送信してはならない。
- 状態ファイル（`seen_videos.json` / `discovery_quota.json`）はテスト実行で一切書き換えない。

## 検証コマンド

```powershell
npm test
```

完了報告前は固定証跡ランナーで検証し、レシートを残す：
```powershell
node "C:\Users\youye\Desktop\SecondBrain-Workspace\scripts\agent-evidence-runner.cjs" --target youtube-notifier
```
