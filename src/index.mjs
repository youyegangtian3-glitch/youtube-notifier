import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CHANNELS_FILE = path.join(ROOT_DIR, 'channels.json');
const SEEN_FILE = path.join(ROOT_DIR, 'seen_videos.json');

const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const isDryRun = process.argv.includes('--dry-run');

/**
 * チャンネルの通常動画一覧を取得する (/videos タブから取得するためShortsは自動除外)
 */
async function fetchChannelVideos(channelEntry) {
  const target = channelEntry.target || channelEntry.handle || channelEntry.id || channelEntry.url;
  if (!target) {
    throw new Error(`無効なチャンネル設定です: ${JSON.stringify(channelEntry)}`);
  }

  let url = target;
  if (!url.startsWith('http')) {
    const handleOrId = target.startsWith('@')
      ? target
      : target.startsWith('UC')
        ? `channel/${target}`
        : `@${target}`;
    url = `https://www.youtube.com/${handleOrId}/videos`;
  } else if (!url.endsWith('/videos')) {
    url = url.replace(/\/+$/, '') + '/videos';
  }

  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
    },
  });

  if (!res.ok) {
    throw new Error(`チャンネル取得失敗 (${res.status}): ${url}`);
  }

  const html = await res.text();
  const start = html.indexOf('var ytInitialData = ');
  if (start === -1) {
    throw new Error('ytInitialData が見つかりませんでした');
  }

  const jsonStart = start + 'var ytInitialData = '.length;
  let braceCount = 0;
  let jsonEnd = -1;
  for (let i = jsonStart; i < html.length; i++) {
    if (html[i] === '{') braceCount++;
    else if (html[i] === '}') {
      braceCount--;
      if (braceCount === 0) {
        jsonEnd = i + 1;
        break;
      }
    }
  }

  if (jsonEnd === -1) {
    throw new Error('ytInitialData のJSON終端を検出できませんでした');
  }

  const data = JSON.parse(html.substring(jsonStart, jsonEnd));

  // チャンネル名の取得
  const titleMatch = html.match(/<meta property="og:title" content="([^"]+)">/);
  const channelName = channelEntry.name || (titleMatch ? titleMatch[1] : 'YouTube Channel');
  const channelUrl = url.replace(/\/videos$/, '');

  // 動画ノードの探索
  const renderers = [];
  function search(node) {
    if (!node || typeof node !== 'object') return;
    if (node.richItemRenderer) {
      renderers.push(node.richItemRenderer);
    }
    for (const v of Object.values(node)) {
      search(v);
    }
  }
  search(data);

  const videos = [];
  for (const r of renderers) {
    // 現代の lockupViewModel (2024〜)
    const lockup = r.content?.lockupViewModel;
    if (lockup && lockup.contentId) {
      const title = lockup.metadata?.lockupMetadataViewModel?.title?.content || '無題';
      const parts =
        lockup.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows?.[0]
          ?.metadataParts || [];
      const timeText = parts.length > 1 ? parts[1].text?.content : parts[0]?.text?.content || '';
      const thumbnail = lockup.contentImage?.thumbnailViewModel?.image?.sources?.slice(-1)[0]?.url;

      videos.push({
        videoId: lockup.contentId,
        title,
        timeText,
        thumbnail,
        url: `https://www.youtube.com/watch?v=${lockup.contentId}`,
        channelName,
        channelUrl,
      });
      continue;
    }

    // 従来の videoRenderer (フォールバック)
    const vr = r.content?.videoRenderer;
    if (vr && vr.videoId) {
      videos.push({
        videoId: vr.videoId,
        title: vr.title?.runs?.[0]?.text || vr.title?.simpleText || '無題',
        timeText: vr.publishedTimeText?.simpleText || '',
        thumbnail: vr.thumbnail?.thumbnails?.slice(-1)[0]?.url,
        url: `https://www.youtube.com/watch?v=${vr.videoId}`,
        channelName,
        channelUrl,
      });
    }
  }

  return { channelName, videos };
}

/**
 * 念のためのShorts二重確認判定
 */
async function verifyNotShorts(videoId) {
  try {
    const res = await fetch(`https://www.youtube.com/shorts/${videoId}`, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
    });
    // /shorts/ のままであればShorts動画
    return !res.url.includes('/shorts/');
  } catch {
    return true; // エラー時は除外せず残す
  }
}

/**
 * Discord Webhookへ送信する
 */
async function sendToDiscord(videos) {
  if (!DISCORD_WEBHOOK_URL) {
    console.warn('[WARN] DISCORD_WEBHOOK_URL が設定されていないため、通知をスキップします。');
    return;
  }

  // Discordの仕様上、1リクエストあたりEmbedは最大10個まで
  for (let i = 0; i < videos.length; i += 10) {
    const chunk = videos.slice(i, i + 10);
    const embeds = chunk.map((v) => ({
      title: v.title.length > 250 ? v.title.substring(0, 247) + '...' : v.title,
      url: v.url,
      color: 0xed4245, // YouTube Red
      author: {
        name: v.channelName,
        url: v.channelUrl,
      },
      description: v.timeText ? `⏱ **公開**: ${v.timeText}` : undefined,
      thumbnail: v.thumbnail ? { url: v.thumbnail } : undefined,
      footer: {
        text: 'YouTube新着ダイジェスト (Shorts除外)',
      },
    }));

    if (isDryRun) {
      console.log('[DRY-RUN] Discord送信予定データ:', JSON.stringify(embeds, null, 2));
      continue;
    }

    const res = await fetch(DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content:
          i === 0
            ? `📺 **お気に入りチャンネルの新着動画ダイジェスト（${videos.length}本）**`
            : undefined,
        embeds,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[ERROR] Discord送信失敗 (${res.status}):`, errText);
    } else {
      console.log(`[SUCCESS] Discordへ ${chunk.length} 件の動画を通知しました。`);
    }
  }
}

async function main() {
  const nowJst = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  console.log(`=== YouTube Notifier 開始 (${nowJst}) ===`);

  // 1. ファイル読み込み
  const channelsRaw = await fs.readFile(CHANNELS_FILE, 'utf-8');
  const channels = JSON.parse(channelsRaw);

  let seenVideos = [];
  try {
    const seenRaw = await fs.readFile(SEEN_FILE, 'utf-8');
    seenVideos = JSON.parse(seenRaw);
  } catch {
    seenVideos = [];
  }

  const isInitialRun = seenVideos.length === 0;
  if (isInitialRun) {
    console.log(
      '[INFO] seen_videos.json が空です。初回実行のため、現在の最新動画を既読登録し、通知爆撃を防止します。'
    );
  }

  const seenSet = new Set(seenVideos);
  const newVideos = [];
  let registeredCount = 0;

  // 2. 各チャンネルの通常動画を巡回
  for (const ch of channels) {
    const identifier = ch.name || ch.target || ch.handle || ch.id;
    try {
      console.log(`[CHECK] チャンネル確認中: ${identifier}`);
      const { channelName, videos } = await fetchChannelVideos(ch);
      console.log(`  └─ 最新動画 ${videos.length} 件を取得`);

      // 直近上位（最新数件）を検査
      for (const video of videos.slice(0, 10)) {
        if (seenSet.has(video.videoId)) {
          continue; // すでに既読
        }

        // 初回実行時：既読セットに入れるだけ
        if (isInitialRun) {
          seenSet.add(video.videoId);
          registeredCount++;
          continue;
        }

        // 新着発見：念のためShorts二重確認
        const isNormal = await verifyNotShorts(video.videoId);
        if (!isNormal) {
          console.log(`  └─ [SKIP] Shorts動画のため除外: ${video.title}`);
          seenSet.add(video.videoId);
          continue;
        }

        console.log(`  └─ [MATCH] 新着通常動画を発見: "${video.title}"`);
        newVideos.push(video);
        seenSet.add(video.videoId);
      }
    } catch (err) {
      console.error(`[ERROR] チャンネル巡回失敗 (${identifier}):`, err.message);
    }
  }

  // 3. 通知処理
  if (isInitialRun) {
    console.log(`[INFO] 初回初期化完了: ${registeredCount} 件の動画を既読登録しました。次回以降の新着から通知されます。`);
  } else if (newVideos.length > 0) {
    console.log(`[INFO] 新着動画 ${newVideos.length} 件をDiscordへ通知します。`);
    await sendToDiscord(newVideos);
  } else {
    console.log('[INFO] 新着の通常動画はありませんでした。通知をスキップします。');
  }

  // 4. seen_videos.json の保存（最新1000件）
  const updatedSeen = Array.from(seenSet).slice(-1000);
  if (!isDryRun) {
    await fs.writeFile(SEEN_FILE, JSON.stringify(updatedSeen, null, 2), 'utf-8');
    console.log(`[INFO] seen_videos.json を更新しました（既読総数: ${updatedSeen.length}）`);
  }

  console.log('=== YouTube Notifier 完了 ===');
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
