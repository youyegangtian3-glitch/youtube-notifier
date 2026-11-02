import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CHANNELS_FILE = path.join(ROOT_DIR, 'channels.json');
const SEEN_FILE = path.join(ROOT_DIR, 'seen_videos.json');

const DEFAULT_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const isDryRun = process.argv.includes('--dry-run');

/**
 * 動画が直近（24〜48時間以内）のものかを判定する
 * "5 か月前 に配信済み", "1 年前", "2 週間前" などの過去アーカイブ・動画は通知対象外にして静かに既読化する
 */
function isRecentVideo(timeText) {
  if (!timeText) return true;

  // 月前、年前、週間前、週前が含まれるものは完全に過去動画
  if (/か月前|ヶ月前|年前|週間前|週前/.test(timeText)) {
    return false;
  }

  // "○ 日前" の判定 (2日前までは直近扱い、3日以上前は除外)
  const dayMatch = timeText.match(/(\d+)\s*日前/);
  if (dayMatch) {
    const days = parseInt(dayMatch[1], 10);
    return days <= 2;
  }

  // "○ 分前", "○ 時間前", "配信中", "ライブ" などはすべて直近
  return true;
}

/**
 * 視聴者数（同接）テキストを数値に変換する
 * 例: "1.2万人", "1,450 人が視聴中", "84人が視聴中", "482"
 */
function parseViewerCount(text) {
  if (!text) return 0;
  const cleaned = text.replace(/,/g, '').trim();

  // 万人表記
  const manMatch = cleaned.match(/([\d\.]+)\s*万/);
  if (manMatch) {
    return Math.floor(parseFloat(manMatch[1]) * 10000);
  }

  // 通常数値
  const numMatch = cleaned.match(/(\d+)/);
  if (numMatch) {
    return parseInt(numMatch[1], 10);
  }

  return 0;
}

/**
 * YouTube HTMLから ytInitialData を抽出してパースする
 */
function extractYtInitialData(html) {
  const start = html.indexOf('var ytInitialData = ');
  if (start === -1) return null;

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

  if (jsonEnd === -1) return null;
  try {
    return JSON.parse(html.substring(jsonStart, jsonEnd));
  } catch {
    return null;
  }
}

/**
 * チャンネルの指定タブ (videos / streams) を巡回してアイテムを取得
 */
async function fetchChannelTab(channelEntry, tabName = 'videos') {
  const target = channelEntry.target || channelEntry.handle || channelEntry.id || channelEntry.url;
  let url = target;
  if (!url.startsWith('http')) {
    const handleOrId = target.startsWith('@')
      ? target
      : target.startsWith('UC')
        ? `channel/${target}`
        : `@${target}`;
    url = `https://www.youtube.com/${handleOrId}/${tabName}`;
  } else {
    url = url.replace(/\/(videos|streams|shorts)?\/?$/, '') + `/${tabName}`;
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
  const data = extractYtInitialData(html);
  if (!data) {
    throw new Error(`ytInitialData 抽出失敗: ${url}`);
  }

  const titleMatch = html.match(/<meta property="og:title" content="([^"]+)">/);
  const channelName = channelEntry.name || (titleMatch ? titleMatch[1] : 'YouTube Channel');
  const channelUrl = url.replace(/\/(videos|streams)$/, '');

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

  const items = [];
  for (const r of renderers) {
    const lockup = r.content?.lockupViewModel;
    if (lockup && lockup.contentId) {
      const title = lockup.metadata?.lockupMetadataViewModel?.title?.content || '無題';
      const parts =
        lockup.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows?.[0]
          ?.metadataParts || [];
      const timeText = parts.length > 1 ? parts[1].text?.content : parts[0]?.text?.content || '';
      const thumbnail = lockup.contentImage?.thumbnailViewModel?.image?.sources?.slice(-1)[0]?.url;

      items.push({
        videoId: lockup.contentId,
        title,
        timeText,
        thumbnail,
        url: `https://www.youtube.com/watch?v=${lockup.contentId}`,
        channelName,
        channelUrl,
        type: tabName === 'streams' ? 'ライブ配信/アーカイブ' : '通常動画',
      });
      continue;
    }

    const vr = r.content?.videoRenderer;
    if (vr && vr.videoId) {
      items.push({
        videoId: vr.videoId,
        title: vr.title?.runs?.[0]?.text || vr.title?.simpleText || '無題',
        timeText: vr.publishedTimeText?.simpleText || '',
        thumbnail: vr.thumbnail?.thumbnails?.slice(-1)[0]?.url,
        url: `https://www.youtube.com/watch?v=${vr.videoId}`,
        channelName,
        channelUrl,
        type: tabName === 'streams' ? 'ライブ配信/アーカイブ' : '通常動画',
      });
    }
  }

  return { channelName, items };
}

/**
 * 崩壊スターレイル等の人気ライブ配信をYouTube検索から検知する
 */
async function discoverLiveStreams(config) {
  const query = encodeURIComponent(config.query || '崩壊スターレイル');
  const url = `https://www.youtube.com/results?search_query=${query}&sp=CAMSAkAB`;

  console.log(`[DISCOVERY] 人気配信を検索中: "${config.query}" (最低同接: ${config.minViewers || 50}人)`);

  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
    },
  });

  if (!res.ok) {
    console.warn(`[WARN] ライブ検索失敗: ${res.status}`);
    return [];
  }

  const html = await res.text();
  const data = extractYtInitialData(html);
  if (!data) return [];

  const videoRenderers = [];
  function search(node) {
    if (!node || typeof node !== 'object') return;
    if (node.videoRenderer) {
      videoRenderers.push(node.videoRenderer);
    }
    for (const v of Object.values(node)) {
      search(v);
    }
  }
  search(data);

  const matchedLives = [];
  const minViewers = config.minViewers || 50;

  for (const vr of videoRenderers) {
    const videoId = vr.videoId;
    if (!videoId) continue;

    const title = vr.title?.runs?.[0]?.text || '';
    const channelName = vr.ownerText?.runs?.[0]?.text || '配信者';
    const channelUrl = vr.ownerText?.runs?.[0]?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url
      ? `https://www.youtube.com${vr.ownerText.runs[0].navigationEndpoint.commandMetadata.webCommandMetadata.url}`
      : undefined;

    const viewCountRaw =
      vr.viewCountText?.runs?.map((r) => r.text).join('') || vr.viewCountText?.simpleText || '';
    const viewers = parseViewerCount(viewCountRaw);
    const thumbnail = vr.thumbnail?.thumbnails?.slice(-1)[0]?.url;

    if (viewers >= minViewers) {
      matchedLives.push({
        videoId,
        title,
        channelName,
        channelUrl,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        thumbnail,
        timeText: `🔴 視聴者数: 約 ${viewers.toLocaleString()} 人`,
        type: '注目ライブ配信',
      });
    }
  }

  return matchedLives;
}

/**
 * Shorts動画の除外確認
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
    return !res.url.includes('/shorts/');
  } catch {
    return true;
  }
}

/**
 * Discord Webhook送信
 */
async function sendToDiscord(videos, webhookUrl, categoryTitle) {
  if (!webhookUrl) {
    console.warn(`[WARN] Webhook URLが設定されていないため、通知をスキップします: ${categoryTitle}`);
    return;
  }

  for (let i = 0; i < videos.length; i += 10) {
    const chunk = videos.slice(i, i + 10);
    const embeds = chunk.map((v) => ({
      title: v.title.length > 250 ? v.title.substring(0, 247) + '...' : v.title,
      url: v.url,
      color: v.type.includes('ライブ') ? 0xe91e63 : 0xed4245,
      author: {
        name: `${v.channelName} [${v.type}]`,
        url: v.channelUrl,
      },
      description: v.timeText ? `${v.timeText}` : undefined,
      thumbnail: v.thumbnail ? { url: v.thumbnail } : undefined,
      footer: {
        text: 'YouTube新着ダイジェスト (Shorts除外)',
      },
    }));

    if (isDryRun) {
      console.log(`[DRY-RUN] Discord送信 (${categoryTitle}):`, JSON.stringify(embeds, null, 2));
      continue;
    }

    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content:
          i === 0
            ? `🔔 **【${categoryTitle}】新着が ${videos.length} 件 届きました！**`
            : undefined,
        embeds,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[ERROR] Discord送信失敗 (${res.status}):`, errText);
    } else {
      console.log(`[SUCCESS] Discord (${categoryTitle}) へ ${chunk.length} 件送信完了。`);
    }
  }
}

async function main() {
  const nowJst = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  console.log(`=== YouTube Notifier 開始 (${nowJst}) ===`);

  // 設定読み込み
  const configRaw = await fs.readFile(CHANNELS_FILE, 'utf-8');
  const parsedConfig = JSON.parse(configRaw);
  const channels = Array.isArray(parsedConfig) ? parsedConfig : parsedConfig.channels || [];
  const discoveryConfig = parsedConfig.discovery || null;

  let seenVideos = [];
  try {
    const seenRaw = await fs.readFile(SEEN_FILE, 'utf-8');
    seenVideos = JSON.parse(seenRaw);
  } catch {
    seenVideos = [];
  }

  const isInitialRun = seenVideos.length === 0;
  if (isInitialRun) {
    console.log('[INFO] seen_videos.json が空です。初回実行のため既読登録を行いスパムを防止します。');
  }

  const seenSet = new Set(seenVideos);
  const channelNewVideos = [];
  const discoveryNewVideos = [];
  let registeredCount = 0;

  // 1. 各チャンネルの巡回
  for (const ch of channels) {
    const tabs = ch.tabs || ['videos'];
    const includeKeywords = ch.includeKeywords || [];
    const chName = ch.name || ch.target || 'チャンネル';

    for (const tab of tabs) {
      try {
        console.log(`[CHECK] 巡回中: ${chName} (${tab}タブ)`);
        const { items } = await fetchChannelTab(ch, tab);

        for (const item of items.slice(0, 8)) {
          if (seenSet.has(item.videoId)) continue;

          // 過去動画・古いアーカイブの掘り起こし防止（数日前〜数ヶ月前のものは通知せず静かに既読化）
          if (!isRecentVideo(item.timeText)) {
            console.log(`  └─ [SKIP-OLD] 過去動画のため通知除外 (${item.timeText}): ${item.title}`);
            seenSet.add(item.videoId);
            continue;
          }

          // キーワード絞り込み
          if (includeKeywords.length > 0) {
            const lowerTitle = item.title.toLowerCase();
            const hit = includeKeywords.some((kw) => lowerTitle.includes(kw.toLowerCase()));
            if (!hit) {
              // キーワード不一致はスキップ（既読には入れないか、既読に入れて無視）
              seenSet.add(item.videoId);
              continue;
            }
          }

          if (isInitialRun) {
            seenSet.add(item.videoId);
            registeredCount++;
            continue;
          }

          // 通常動画タブの場合のみShorts二重確認
          if (tab === 'videos') {
            const isNormal = await verifyNotShorts(item.videoId);
            if (!isNormal) {
              console.log(`  └─ [SKIP] Shorts除外: ${item.title}`);
              seenSet.add(item.videoId);
              continue;
            }
          }

          item.webhookEnv = ch.webhookEnv || null;
          console.log(`  └─ [MATCH] 新着検出: [${chName}] ${item.title}`);
          channelNewVideos.push(item);
          seenSet.add(item.videoId);
        }
      } catch (err) {
        console.error(`[ERROR] 巡回失敗 (${chName} - ${tab}):`, err.message);
      }
    }
  }

  // 2. スタレ等の人気ライブ配信ディスカバリー（場所を分ける枠）
  if (discoveryConfig && discoveryConfig.enabled) {
    try {
      const lives = await discoverLiveStreams(discoveryConfig);
      console.log(`  └─ 条件合致の人気配信: ${lives.length} 件`);

      for (const live of lives) {
        if (seenSet.has(live.videoId)) continue;

        if (isInitialRun) {
          seenSet.add(live.videoId);
          registeredCount++;
          continue;
        }

        console.log(`  └─ [MATCH-LIVE] 注目配信検出: [${live.channelName}] ${live.title}`);
        discoveryNewVideos.push(live);
        seenSet.add(live.videoId);
      }
    } catch (err) {
      console.error('[ERROR] ディスカバリー巡回失敗:', err.message);
    }
  }

  // 3. Discord通知（場所を分けて送信）
  const starRailWebhook =
    process.env[discoveryConfig?.webhookEnv || 'DISCORD_WEBHOOK_STAR_RAIL'] || DEFAULT_WEBHOOK_URL;

  if (isInitialRun) {
    console.log(`[INFO] 初回初期化完了: ${registeredCount} 件を既読登録しました。次回新着から通知されます。`);
  } else {
    // チャンネル新着を WebhookEnv ごとにグループ化して送信
    const grouped = new Map();
    for (const v of channelNewVideos) {
      const envKey = v.webhookEnv || 'DEFAULT';
      if (!grouped.has(envKey)) grouped.set(envKey, []);
      grouped.get(envKey).push(v);
    }

    for (const [envKey, list] of grouped.entries()) {
      const targetWebhook = envKey === 'DEFAULT' ? DEFAULT_WEBHOOK_URL : process.env[envKey] || DEFAULT_WEBHOOK_URL;
      const label = envKey === 'DISCORD_WEBHOOK_STAR_RAIL' ? '崩壊スターレイル公式・新着' : 'お気に入り新着';
      await sendToDiscord(list, targetWebhook, label);
    }

    // スタレ人気配信枠（場所を分けた専用枠）
    if (discoveryNewVideos.length > 0) {
      const title = discoveryConfig?.name || '崩壊スターレイル 注目配信';
      await sendToDiscord(discoveryNewVideos, starRailWebhook, title);
    }

    if (channelNewVideos.length === 0 && discoveryNewVideos.length === 0) {
      console.log('[INFO] 今回の実行では新着動画・新規配信はありませんでした。');
    }
  }

  // 4. seen_videos.json の保存
  const updatedSeen = Array.from(seenSet).slice(-1500);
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
