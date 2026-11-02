# YouTube New Video Notifier (Shorts除外 & 1日3回ダイジェスト)

YouTubeのおすすめフィードの誘惑や「何を見るか迷う時間」をなくすため、**お気に入りチャンネルの新着（通常動画のみ）を1日3回Discordにダイジェスト通知するGitHub Actions自動化ツール** です。

---

## 特徴

1. **Shorts（ショート動画）を100%自動除外**:
   * チャンネルの `/videos` タブを直接巡回するため、Shorts（短尺動画）が通知欄を埋め尽くすことがありません。
2. **生活リズムに合わせた定時ダイジェスト配信**:
   * 朝（06:05, 08:05）、昼（12:05, 13:05）、夜（17:05〜24:05 毎時1回）にチェックします。
   * **何もない（新着0件）時は一切通知せず、完全無音で待機します**。
3. **APIキー不要・完全無料・サーバーレス**:
   * YouTube Data APIキーの取得や面倒なクォータ制限はありません。
   * GitHub Actions（無料枠内）で完結し、PCを起動していなくても稼働します。
4. **初回スパム爆撃ガード**:
   * 初回実行時は、過去動画を一気に通知せず「最新状態を既読登録するだけ」に自動制御されます。
5. **チャンネル指定が超簡単**:
   * `@googlejapan` のような **ハンドル名・チャンネルID・URLのどれでも指定可能** です。

---

## 導入手順（3ステップ・約5分）

### ステップ 1: DiscordのWebhook URLを取得する

1. Discordで通知を受け取りたいチャンネルの歯車アイコン（チャンネルの編集）を開きます。
2. **「連携サービス」** → **「ウェブフック」** → **「新しいウェブフック」** をクリック。
3. 名前（例: `YouTube新着通知`）を設定し、**「ウェブフックURLをコピー」** をクリックします。

---

### ステップ 2: 監視したいチャンネルを設定する

`channels.json` を開いて、通知を受け取りたいチャンネルを追加します。

```json
[
  {
    "name": "Google Japan",
    "target": "@GoogleJapan"
  },
  {
    "name": "お好きなチャンネル名",
    "target": "@YouTubeHandle"
  },
  {
    "name": "IDで指定する場合",
    "target": "UCxxxxxxxxxxxxxxxxxxxxxx"
  }
]
```
* `target` には `@ハンドル名`、`UC...` から始まるチャンネルID、またはチャンネルURLのいずれかを記載できます。

---

### ステップ 3: GitHubにプッシュしてSecretを設定する

1. GitHubで新しいプライベートリポジトリを作成します（例: `youtube-notifier`）。
2. このフォルダのコードをGitでプッシュします：
   ```bash
   git init
   git add .
   git commit -m "feat: initial commit"
   git branch -M main
   git remote add origin https://github.com/<あなたのユーザー名>/youtube-notifier.git
   git push -u origin main
   ```
3. GitHubリポジトリの **Settings** > **Secrets and variables** > **Actions** を開きます。
4. **「New repository secret」** をクリックし、以下を登録します：
   * **Name**: `DISCORD_WEBHOOK_URL`
   * **Secret**: ステップ1でコピーしたDiscordのWebhook URL

4. **GitHub Actionsの権限設定（必須）**:
   * 同じく **Settings** > **Actions** > **General** を開きます。
   * ページ下部の **Workflow permissions** で **「Read and write permissions」** を選択して「Save」をクリックします（既読リスト `seen_videos.json` を自動保存するために必要です）。

---

## 動作確認（手動実行）

設定完了後、すぐに動作を試したい場合は：
1. GitHubの **「Actions」** タブを開きます。
2. 左メニューの **「YouTube New Video Notifier」** を選択します。
3. **「Run workflow」** ボタンを押すと即座に実行されます。
   * 初回は「初期化完了（既読登録）」が行われます。
   * 以降、新着動画が投稿されるとDiscordへ綺麗に通知されます。

