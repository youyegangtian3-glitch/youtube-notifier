import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  buildStreamCatalog,
  extractStreamMetaFromRenderer,
  readCatalogSafe,
  resolveItemTags,
  writeJsonAtomic,
} from './streamCatalog.mjs';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CHANNELS_FILE = path.join(ROOT_DIR, 'channels.json');
const SEEN_FILE = path.join(ROOT_DIR, 'seen_videos.json');
const QUOTA_FILE = path.join(ROOT_DIR, 'discovery_quota.json');
const CATALOG_FILE = path.join(ROOT_DIR, 'docs', 'data', 'streams.json');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_SEEN_IDS = 1500;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * タイムアウト・リトライ付き fetch
 */
export async function fetchWithRetry(
  url,
  options = {},
  { maxAttempts = 3, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = fetch, sleepFn = delay } = {},
) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchFn(url, {
        ...options,
        signal: options.signal ?? AbortSignal.timeout(timeoutMs),
      });

      if (res.status === 429) {
        let waitMs = 2000 * attempt;
        const retryAfterHeader = res.headers?.get?.('retry-after');
        if (retryAfterHeader && !Number.isNaN(Number(retryAfterHeader))) {
          waitMs = Math.min(30000, Math.max(500, Number(retryAfterHeader) * 1000));
        } else {
          try {
            const body = await res.clone().json();
            if (body && typeof body.retry_after === 'number') {
              waitMs = Math.min(30000, Math.max(500, body.retry_after * 1000));
            }
          } catch {
            // ignore non-JSON body
          }
        }
        if (attempt < maxAttempts) {
          await sleepFn(waitMs);
          continue;
        }
        return res;
      }

      if (res.status >= 500 && attempt < maxAttempts) {
        await sleepFn(Math.min(10000, 1000 * 2 ** attempt));
        continue;
      }

      return res;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await sleepFn(Math.min(10000, 1000 * 2 ** attempt));
        continue;
      }
      throw lastError;
    }
  }
  throw lastError || new Error(`fetch failed: ${url}`);
}

/**
 * 動画が直近（2日以内）のものかを日英両ロケールで判定する
 * "5 か月前", "1 年前", "2 週間前", "3 months ago", "2 weeks ago", "5 days ago" 等を除外
 */
export function isRecentVideo(timeText) {
  if (!timeText) return true;
  const text = String(timeText).trim();

  // 日本語の長期過去表現
  if (/か月前|ヶ月前|年前|週間前|週前/.test(text)) {
    return false;
  }

  // 英語ロケール（GitHub Actions米国ランナーでのフォールバック対策）
  if (/\b(?:years?|months?|weeks?)\s+ago\b/i.test(text)) {
    return false;
  }

  const jaDayMatch = text.match(/(\d+)\s*日前/);
  if (jaDayMatch) {
    return parseInt(jaDayMatch[1], 10) <= 2;
  }

  const enDayMatch = text.match(/\b(\d+)\s*days?\s+ago\b/i);
  if (enDayMatch) {
    return parseInt(enDayMatch[1], 10) <= 2;
  }

  return true;
}

/**
 * 視聴者数（同接）テキストを数値に変換する（日英対応）
 * 例: "1.2万人", "1,450 人が視聴中", "1.2K watching", "84人が視聴中", "482"
 */
export function parseViewerCount(text) {
  if (!text) return 0;
  const cleaned = String(text).replace(/,/g, '').trim();

  const manMatch = cleaned.match(/([\d.]+)\s*万/);
  if (manMatch) {
    return Math.floor(parseFloat(manMatch[1]) * 10000);
  }

  const enUnitMatch = cleaned.match(/([\d.]+)\s*([kKmM])\b/);
  if (enUnitMatch) {
    const mult = enUnitMatch[2].toLowerCase() === 'm' ? 1000000 : 1000;
    return Math.floor(parseFloat(enUnitMatch[1]) * mult);
  }

  const numMatch = cleaned.match(/(\d+)/);
  if (numMatch) {
    return parseInt(numMatch[1], 10);
  }

  return 0;
}

/**
 * YouTube HTMLから ytInitialData を文字列リテラル対応で安全に抽出する
 * （動画タイトルや説明文に '{' や '}' が含まれていても壊れない）
 */
export function extractYtInitialData(html) {
  if (!html || typeof html !== 'string') return null;

  const markers = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];
  let jsonStart = -1;
  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx !== -1) {
      const braceIdx = html.indexOf('{', idx + marker.length);
      if (braceIdx !== -1 && braceIdx - (idx + marker.length) < 16) {
        jsonStart = braceIdx;
        break;
      }
    }
  }
  if (jsonStart === -1) return null;

  let braceCount = 0;
  let inString = false;
  let escaped = false;
  let jsonEnd = -1;

  for (let i = jsonStart; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      braceCount++;
    } else if (ch === '}') {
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
 * videoRenderer が現在進行中のライブ配信かを判定する
 * （過去のアーカイブや配信予定を同接として誤認するのを防ぐ）
 */
export function isActiveLiveRenderer(vr) {
  if (!vr || typeof vr !== 'object') return false;
  const viewCountRaw =
    vr.viewCountText?.runs?.map((r) => r.text).join('') || vr.viewCountText?.simpleText || '';

  // 視聴中 / watching の表記があれば確実にライブ中
  if (/視聴中|watching/i.test(viewCountRaw)) {
    return true;
  }

  // バッジに LIVE_NOW がある場合（ただし待機中・予定は除外）
  if (/待機|予定|waiting|upcoming/i.test(viewCountRaw)) {
    return false;
  }
  const badges = vr.badges || [];
  const hasLiveBadge = badges.some(
    (b) =>
      b?.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW' ||
      /^(?:LIVE|ライブ)$/i.test(String(b?.metadataBadgeRenderer?.label || '').trim()),
  );
  if (hasLiveBadge && !/回視聴|views/i.test(viewCountRaw)) {
    return true;
  }

  return false;
}

/**
 * 設定ファイル（channels.json）の構造検証と正規化
 */
export function normalizeConfig(parsedConfig) {
  const channels = Array.isArray(parsedConfig) ? parsedConfig : parsedConfig?.channels;
  if (!Array.isArray(channels)) {
    throw new Error('channels.json must be an array or an object containing a "channels" array');
  }
  for (const [idx, ch] of channels.entries()) {
    const target = ch?.target || ch?.handle || ch?.id || ch?.url;
    if (!target || typeof target !== 'string') {
      throw new Error(`channels[${idx}] is missing a valid target/handle/id/url`);
    }
    if (ch.tabs && !Array.isArray(ch.tabs)) {
      throw new Error(`channels[${idx}].tabs must be an array`);
    }
    if (ch.excludeKeywords && !Array.isArray(ch.excludeKeywords)) {
      throw new Error(`channels[${idx}].excludeKeywords must be an array`);
    }
  }
  const rawDiscoveries = Array.isArray(parsedConfig)
    ? []
    : Array.isArray(parsedConfig?.discoveries)
      ? parsedConfig.discoveries
      : Array.isArray(parsedConfig?.discovery)
        ? parsedConfig.discovery
        : parsedConfig?.discovery
          ? [parsedConfig.discovery]
          : [];
  return {
    channels,
    discoveryConfig: rawDiscoveries[0] || null,
    discoveryConfigs: rawDiscoveries,
  };
}

export function shouldIncludeByKeywords(title, { includeKeywords = [], excludeKeywords = [] } = {}) {
  const normalized = String(title || '').toLowerCase().replace(/\u3000/g, ' ');
  if (excludeKeywords.length > 0) {
    const excluded = excludeKeywords.some((kw) =>
      normalized.includes(String(kw || '').toLowerCase().replace(/\u3000/g, ' ')),
    );
    if (excluded) return { allowed: false, reason: 'excluded' };
  }
  if (includeKeywords.length > 0) {
    const included = includeKeywords.some((kw) =>
      normalized.includes(String(kw || '').toLowerCase().replace(/\u3000/g, ' ')),
    );
    if (!included) return { allowed: false, reason: 'not_included' };
  }
  return { allowed: true, reason: null };
}

/**
 * チャンネルの指定タブ (videos / streams) を巡回してアイテムを取得
 */
export async function fetchChannelTab(channelEntry, tabName = 'videos', { fetchFn = fetch } = {}) {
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

  const res = await fetchWithRetry(
    url,
    {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
      },
    },
    { fetchFn },
  );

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

      const meta = extractStreamMetaFromRenderer({ lockup, tabName, timeText });
      items.push({
        videoId: lockup.contentId,
        title,
        timeText,
        thumbnail,
        url: `https://www.youtube.com/watch?v=${lockup.contentId}`,
        channelName,
        channelUrl,
        streamState: meta.streamState,
        scheduledStartAt: meta.scheduledStartAt,
        type:
          meta.streamState === 'live'
            ? 'ライブ配信中'
            : meta.streamState === 'upcoming'
              ? '配信予定'
              : tabName === 'streams'
                ? 'ライブ配信/アーカイブ'
                : '通常動画',
      });
      continue;
    }

    const vr = r.content?.videoRenderer;
    if (vr && vr.videoId) {
      const timeText = vr.publishedTimeText?.simpleText || '';
      const meta = extractStreamMetaFromRenderer({ vr, tabName, timeText });
      items.push({
        videoId: vr.videoId,
        title: vr.title?.runs?.[0]?.text || vr.title?.simpleText || '無題',
        timeText,
        thumbnail: vr.thumbnail?.thumbnails?.slice(-1)[0]?.url,
        url: `https://www.youtube.com/watch?v=${vr.videoId}`,
        channelName,
        channelUrl,
        streamState: meta.streamState,
        scheduledStartAt: meta.scheduledStartAt,
        type:
          meta.streamState === 'live'
            ? 'ライブ配信中'
            : meta.streamState === 'upcoming'
              ? '配信予定'
              : tabName === 'streams'
                ? 'ライブ配信/アーカイブ'
                : '通常動画',
      });
    }
  }

  return { channelName, items };
}

/**
 * 崩壊スターレイル等の人気ライブ配信をYouTube検索から検知する
 */
export async function discoverLiveStreams(config, { fetchFn = fetch } = {}) {
  const query = encodeURIComponent(config.query || '崩壊スターレイル');
  const url = `https://www.youtube.com/results?search_query=${query}&sp=CAMSAkAB`;

  console.log(
    `[DISCOVERY] 人気配信を検索中: "${config.query}" (最低同接: ${config.minViewers || 50}人)`,
  );

  const res = await fetchWithRetry(
    url,
    {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
      },
    },
    { fetchFn },
  );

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

  const matchedMap = new Map();
  const minViewers = config.minViewers || 50;

  for (const vr of videoRenderers) {
    const videoId = vr.videoId;
    if (!videoId || matchedMap.has(videoId)) continue;
    if (!isActiveLiveRenderer(vr)) continue;

    const title = vr.title?.runs?.[0]?.text || vr.title?.simpleText || '';
    const channelName = vr.ownerText?.runs?.[0]?.text || '配信者';
    const navUrl =
      vr.ownerText?.runs?.[0]?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url;
    const channelUrl = navUrl ? `https://www.youtube.com${navUrl}` : undefined;

    const viewCountRaw =
      vr.viewCountText?.runs?.map((r) => r.text).join('') || vr.viewCountText?.simpleText || '';
    const viewers = parseViewerCount(viewCountRaw);
    const thumbnail = vr.thumbnail?.thumbnails?.slice(-1)[0]?.url;

    if (viewers >= minViewers) {
      matchedMap.set(videoId, {
        videoId,
        title,
        channelName,
        channelUrl,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        thumbnail,
        viewers,
        streamState: 'live',
        scheduledStartAt: null,
        timeText: `🔴 視聴者数: 約 ${viewers.toLocaleString()} 人`,
        type: '注目ライブ配信',
      });
    }
  }

  return Array.from(matchedMap.values()).sort((a, b) => b.viewers - a.viewers);
}

export function getJstYmd(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const pick = (t) => parts.find((p) => p.type === t)?.value || '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

export function isShortsRenderer(vr) {
  if (!vr || typeof vr !== 'object') return false;
  const navUrl = vr.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || '';
  if (String(navUrl).includes('/shorts/')) return true;
  if (vr.navigationEndpoint?.reelWatchEndpoint) return true;
  const overlays = vr.thumbnailOverlays || [];
  if (
    overlays.some(
      (o) =>
        o?.thumbnailOverlayTimeStatusRenderer?.style === 'SHORTS' ||
        /SHORTS/i.test(String(o?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText || '')),
    )
  ) {
    return true;
  }
  return false;
}

export function isStreamArchiveRenderer(vr) {
  if (!vr || typeof vr !== 'object') return false;
  const publishedText =
    vr.publishedTimeText?.simpleText ||
    vr.publishedTimeText?.runs?.map((r) => r.text).join('') ||
    '';
  return /配信済み|\bStreamed\b/i.test(publishedText);
}

/**
 * 公開時刻テキストが指定時間（例: 24時間）以内かを日英両ロケールで判定する
 */
export function isWithinMaxAgeHours(timeText, maxAgeHours) {
  if (!maxAgeHours || maxAgeHours <= 0) return true;
  if (!timeText) return false;
  const text = String(timeText).trim();

  if (/秒前|分前|\bseconds?\s+ago\b|\bminutes?\s+ago\b/i.test(text)) {
    return true;
  }
  const jaHour = text.match(/(\d+)\s*時間前/);
  if (jaHour) {
    return parseInt(jaHour[1], 10) <= maxAgeHours;
  }
  const enHour = text.match(/\b(\d+)\s*hours?\s+ago\b/i);
  if (enHour) {
    return parseInt(enHour[1], 10) <= maxAgeHours;
  }
  const jaDay = text.match(/(\d+)\s*日前/);
  if (jaDay) {
    return parseInt(jaDay[1], 10) * 24 <= maxAgeHours;
  }
  const enDay = text.match(/\b(\d+)\s*days?\s+ago\b/i);
  if (enDay) {
    return parseInt(enDay[1], 10) * 24 <= maxAgeHours;
  }
  return false;
}

/**
 * 指定クエリ群の人気横動画（通常動画のみ・Shorts/ライブ/任意でアーカイブ除外・視聴数閾値以上）を検索検知する
 */
export async function discoverPopularVideos(
  config,
  { fetchFn = fetch, verifyNotShortsFn = verifyNotShorts, maxCandidates = 50 } = {},
) {
  const queries = Array.isArray(config.queries) && config.queries.length > 0
    ? config.queries
    : [config.query || 'VCR STORY'];
  const sortParams = Array.isArray(config.sortParams) && config.sortParams.length > 0
    ? config.sortParams
    : config.maxAgeHours && Number(config.maxAgeHours) <= 24
      ? ['CAMSBAgCEAE%253D', 'EgQIAhAB', 'CAISBAgCEAE%253D'] // 今日(24h)・視聴回数順 / 関連度順 / 新着順
      : ['CAMSBAgDEAE%253D', 'EgIIAw%253D%253D']; // 今週・視聴回数順 / 関連度順
  const minViews = Number(config.minViews || 10000);
  const maxAgeHours = Number(config.maxAgeHours || 0);
  const limit = Math.max(1, Math.min(200, Number(maxCandidates || 50)));

  console.log(
    `[DISCOVERY-VIDEO] 人気横動画を検索中: ${queries.map((q) => `"${q}"`).join(', ')} (最低視聴数: ${minViews.toLocaleString()}回 / 上限: ${limit}件)`,
  );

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

  for (const q of queries) {
    const encoded = encodeURIComponent(q);
    for (const sp of sortParams) {
      const url = `https://www.youtube.com/results?search_query=${encoded}&sp=${sp}`;
      try {
        const res = await fetchWithRetry(
          url,
          {
            headers: {
              'User-Agent': USER_AGENT,
              'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
            },
          },
          { fetchFn },
        );
        if (!res.ok) {
          console.warn(`[WARN] 横動画検索失敗 (${q} / ${res.status})`);
          continue;
        }
        const html = await res.text();
        const data = extractYtInitialData(html);
        if (data) search(data);
      } catch (err) {
        console.warn(`[WARN] 横動画検索例外 (${q}): ${err.message}`);
      }
    }
  }

  const candidates = [];
  const seenLocal = new Set();
  const includeKeywords = Array.isArray(config.includeKeywords) ? config.includeKeywords : [];
  const excludeKeywords = Array.isArray(config.excludeKeywords) ? config.excludeKeywords : [];

  for (const vr of videoRenderers) {
    const videoId = vr.videoId;
    if (!videoId || seenLocal.has(videoId)) continue;
    seenLocal.add(videoId);

    // ライブ中・待機枠・Shorts・（指定時は）配信アーカイブを除外
    if (isActiveLiveRenderer(vr) || vr.upcomingEventData || isShortsRenderer(vr)) continue;
    if (config.excludeArchives && isStreamArchiveRenderer(vr)) continue;

    const title = vr.title?.runs?.[0]?.text || vr.title?.simpleText || '';
    const kwCheck = shouldIncludeByKeywords(title, { includeKeywords, excludeKeywords });
    if (!kwCheck.allowed) continue;

    const viewCountRaw =
      vr.viewCountText?.runs?.map((r) => r.text).join('') || vr.viewCountText?.simpleText || '';
    if (/視聴中|watching|待機|予定|waiting|upcoming/i.test(viewCountRaw)) continue;
    const views = parseViewerCount(viewCountRaw);
    if (views < minViews) continue;

    const publishedText = vr.publishedTimeText?.simpleText || '';
    if (maxAgeHours > 0 && !isWithinMaxAgeHours(publishedText, maxAgeHours)) continue;
    const channelName = vr.ownerText?.runs?.[0]?.text || 'YouTube Channel';
    const navUrl =
      vr.ownerText?.runs?.[0]?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url;
    const channelUrl = navUrl ? `https://www.youtube.com${navUrl}` : undefined;
    const thumbnail = vr.thumbnail?.thumbnails?.slice(-1)[0]?.url;

    candidates.push({
      videoId,
      title,
      channelName,
      channelUrl,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      thumbnail,
      views,
      streamState: 'video',
      scheduledStartAt: null,
      timeText: `👁️ ${views.toLocaleString()} 回視聴${publishedText ? ` · ${publishedText}` : ''}`,
      type: '人気横動画',
    });
  }

  candidates.sort((a, b) => b.views - a.views);

  // Shorts 除外の最終確認（HEADチェック）
  const verified = [];
  for (const item of candidates) {
    if (verified.length >= limit) break;
    const isNormal = await verifyNotShortsFn(item.videoId, { fetchFn });
    if (!isNormal) continue;
    verified.push(item);
  }

  return verified;
}

export function applyDailyDiscoveryCap(items, { quotaMap = {}, key, ymd, maxPerDay = 50 }) {
  const cap = Math.max(1, Number(maxPerDay || 50));
  const used = Number(quotaMap?.[key]?.[ymd] || 0);
  const remaining = Math.max(0, cap - used);
  const selected = items.slice(0, remaining);
  return {
    selected,
    remainingBefore: remaining,
    nextCount: used + selected.length,
  };
}

/**
 * Shorts動画の除外確認（軽量HEAD + redirect:manual 優先、非対応時のみGETフォールバック）
 */
export async function verifyNotShorts(videoId, { fetchFn = fetch } = {}) {
  const shortsUrl = `https://www.youtube.com/shorts/${videoId}`;
  try {
    const headRes = await fetchWithRetry(
      shortsUrl,
      {
        method: 'HEAD',
        redirect: 'manual',
        headers: { 'User-Agent': USER_AGENT },
      },
      { maxAttempts: 2, timeoutMs: 10000, fetchFn },
    );
    if (headRes.status >= 300 && headRes.status < 400) {
      const location = headRes.headers?.get?.('location') || '';
      if (location.includes('/watch')) return true;
      if (location.includes('/shorts/')) return false;
    }
    if (headRes.status === 200) {
      return false;
    }
  } catch {
    // fall through to GET fallback
  }

  try {
    const res = await fetchWithRetry(
      shortsUrl,
      {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': USER_AGENT },
      },
      { maxAttempts: 2, timeoutMs: 10000, fetchFn },
    );
    return !String(res.url || '').includes('/shorts/');
  } catch {
    return true;
  }
}

function truncateText(text, maxLen) {
  const str = String(text || '');
  return str.length > maxLen ? `${str.substring(0, maxLen - 1)}…` : str;
}

export function buildDiscordEmbed(video) {
  return {
    title: truncateText(video.title || '無題', 250),
    url: video.url,
    color: String(video.type || '').includes('ライブ') ? 0xe91e63 : 0xed4245,
    author: {
      name: truncateText(`${video.channelName} [${video.type}]`, 250),
      url: video.channelUrl,
    },
    description: video.timeText ? truncateText(video.timeText, 1000) : undefined,
    thumbnail: video.thumbnail ? { url: video.thumbnail } : undefined,
    footer: {
      text: 'YouTube新着ダイジェスト (Shorts除外)',
    },
  };
}

/**
 * Discord Webhook送信（送信成功した videoId だけを返し、失敗分は既読にしない）
 */
export async function sendToDiscord(
  videos,
  webhookUrl,
  categoryTitle,
  { isDryRun = false, fetchFn = fetch, sleepFn = delay } = {},
) {
  const sentIds = [];
  let failedCount = 0;

  if (!webhookUrl) {
    console.warn(`[WARN] Webhook URLが設定されていないため、通知をスキップします: ${categoryTitle}`);
    return { sentIds, failedCount: videos.length };
  }

  for (let i = 0; i < videos.length; i += 10) {
    const chunk = videos.slice(i, i + 10);
    const embeds = chunk.map(buildDiscordEmbed);

    if (isDryRun) {
      console.log(`[DRY-RUN] Discord送信 (${categoryTitle}):`, JSON.stringify(embeds, null, 2));
      sentIds.push(...chunk.map((v) => v.videoId));
      continue;
    }

    try {
      const res = await fetchWithRetry(
        webhookUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content:
              i === 0
                ? `🔔 **【${categoryTitle}】新着が ${videos.length} 件 届きました！**`
                : undefined,
            allowed_mentions: { parse: [] },
            embeds,
          }),
        },
        { maxAttempts: 3, timeoutMs: DEFAULT_TIMEOUT_MS, fetchFn, sleepFn },
      );

      if (!res.ok) {
        const errText = await res.text();
        console.error(`[ERROR] Discord送信失敗 (${res.status}):`, errText.slice(0, 300));
        failedCount += chunk.length;
      } else {
        console.log(`[SUCCESS] Discord (${categoryTitle}) へ ${chunk.length} 件送信完了。`);
        sentIds.push(...chunk.map((v) => v.videoId));
      }
    } catch (err) {
      console.error(`[ERROR] Discord送信例外 (${categoryTitle}):`, err.message);
      failedCount += chunk.length;
    }

    if (i + 10 < videos.length) {
      await sleepFn(1000);
    }
  }

  return { sentIds, failedCount };
}

export async function main() {
  const isDryRun = process.argv.includes('--dry-run');
  const shouldWriteCatalog = !isDryRun || process.argv.includes('--write-catalog');
  const defaultWebhookUrl = process.env.DISCORD_WEBHOOK_URL;
  const nowJst = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  console.log(`=== YouTube Notifier 開始 (${nowJst}) ===`);

  const configRaw = await fs.readFile(CHANNELS_FILE, 'utf-8');
  const { channels, discoveryConfigs } = normalizeConfig(JSON.parse(configRaw));

  let seenVideos = [];
  try {
    const seenRaw = await fs.readFile(SEEN_FILE, 'utf-8');
    seenVideos = JSON.parse(seenRaw);
  } catch {
    seenVideos = [];
  }

  let quotaMap = {};
  try {
    const quotaRaw = await fs.readFile(QUOTA_FILE, 'utf-8');
    const parsedQuota = JSON.parse(quotaRaw);
    if (parsedQuota && typeof parsedQuota === 'object' && !Array.isArray(parsedQuota)) {
      quotaMap = parsedQuota;
    }
  } catch {
    quotaMap = {};
  }
  const todayYmd = getJstYmd(new Date());

  const isInitialRun = seenVideos.length === 0;
  if (isInitialRun) {
    console.log(
      '[INFO] seen_videos.json が空です。初回実行のため既読登録を行いスパムを防止します。',
    );
  }

  const seenSet = new Set(seenVideos);
  const queuedIds = new Set();
  const channelNewVideos = [];
  const discoveryBatches = [];
  const catalogItems = [];
  const channelStatuses = {};
  let registeredCount = 0;
  let totalTabsAttempted = 0;
  let totalTabsFailed = 0;

  // 1. 各チャンネルの巡回
  for (const ch of channels) {
    const tabs = ch.tabs || ['videos'];
    const includeKeywords = ch.includeKeywords || [];
    const excludeKeywords = ch.excludeKeywords || [];
    const chName = ch.name || ch.target || 'チャンネル';
    const channelKey = ch.target || ch.handle || ch.id || ch.url || chName;
    let channelSucceeded = false;

    for (const tab of tabs) {
      totalTabsAttempted++;
      try {
        console.log(`[CHECK] 巡回中: ${chName} (${tab}タブ)`);
        const { items } = await fetchChannelTab(ch, tab);
        channelSucceeded = true;

        for (const item of items.slice(0, 8)) {
          const kwCheck = shouldIncludeByKeywords(item.title, { includeKeywords, excludeKeywords });

          if (kwCheck.allowed && (item.streamState === 'live' || item.streamState === 'upcoming' || isRecentVideo(item.timeText))) {
            catalogItems.push({
              ...item,
              channelKey,
              sourceKind: 'channel',
              tags: resolveItemTags(ch, item.title, 'channel'),
            });
          }

          if (seenSet.has(item.videoId) || queuedIds.has(item.videoId)) continue;

          if (!isRecentVideo(item.timeText)) {
            console.log(`  └─ [SKIP-OLD] 過去動画のため通知除外 (${item.timeText}): ${item.title}`);
            seenSet.add(item.videoId);
            continue;
          }

          if (!kwCheck.allowed) {
            if (kwCheck.reason === 'excluded') {
              console.log(`  └─ [SKIP-EXCLUDE] 除外キーワード一致: ${item.title}`);
            }
            seenSet.add(item.videoId);
            continue;
          }

          if (isInitialRun) {
            seenSet.add(item.videoId);
            registeredCount++;
            continue;
          }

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
          queuedIds.add(item.videoId);
        }
      } catch (err) {
        totalTabsFailed++;
        console.error(`[ERROR] 巡回失敗 (${chName} - ${tab}):`, err.message);
      }
    }
    channelStatuses[channelKey] = {
      name: chName,
      status: channelSucceeded ? 'ok' : 'fetch_error',
    };
  }

  // 2. ディスカバリー巡回（ライブ配信 / 人気横動画の両対応・日次上限キャップ付き）
  for (const disc of discoveryConfigs) {
    if (!disc || !disc.enabled) continue;
    const mode = disc.mode === 'video' ? 'video' : 'live';
    const discKey = `__discovery__:${disc.tabKey || disc.query || disc.name || 'default'}`;
    const discExclude = Array.isArray(disc.excludeKeywords) ? disc.excludeKeywords : [];
    const discInclude = Array.isArray(disc.includeKeywords) ? disc.includeKeywords : [];
    const maxPerDay = Number(disc.maxPerDay || 50);

    try {
      const discovered =
        mode === 'video'
          ? await discoverPopularVideos(disc, { maxCandidates: maxPerDay })
          : await discoverLiveStreams(disc);
      console.log(`  └─ 条件合致 (${disc.name || disc.query}): ${discovered.length} 件`);
      channelStatuses[discKey] = {
        name: disc.name || disc.query || '注目検知',
        status: 'ok',
      };

      const filtered = [];
      for (const item of discovered) {
        const kwCheck = shouldIncludeByKeywords(item.title, {
          includeKeywords: discInclude,
          excludeKeywords: discExclude,
        });
        if (!kwCheck.allowed) continue;
        filtered.push(item);
      }

      // カタログには最大 maxPerDay 件まで反映
      for (const item of filtered.slice(0, maxPerDay)) {
        catalogItems.push({
          ...item,
          channelKey: discKey,
          sourceKind: 'discovery',
          tabKey: disc.tabKey || null,
          tags: resolveItemTags({ name: disc.query || '' }, item.title, 'discovery'),
        });
      }

      const unseenCandidates = filtered.filter(
        (item) => !seenSet.has(item.videoId) && !queuedIds.has(item.videoId),
      );
      const { selected: capped, remainingBefore } = applyDailyDiscoveryCap(unseenCandidates, {
        quotaMap,
        key: discKey,
        ymd: todayYmd,
        maxPerDay,
      });

      if (unseenCandidates.length > capped.length) {
        console.log(
          `  └─ [CAP] 本日の上限（残り ${remainingBefore} / ${maxPerDay} 件）により ${capped.length} 件に制限`,
        );
      }

      const matchedForBatch = [];
      for (const item of capped) {
        if (isInitialRun) {
          seenSet.add(item.videoId);
          registeredCount++;
          continue;
        }
        console.log(
          `  └─ [MATCH-${mode.toUpperCase()}] 検出: [${item.channelName}] ${item.title}`,
        );
        matchedForBatch.push(item);
        queuedIds.add(item.videoId);
      }

      if (matchedForBatch.length > 0) {
        discoveryBatches.push({ config: disc, key: discKey, videos: matchedForBatch });
      }
    } catch (err) {
      channelStatuses[discKey] = {
        name: disc.name || disc.query || '注目検知',
        status: 'fetch_error',
      };
      console.error(`[ERROR] ディスカバリー巡回失敗 (${disc.name || disc.query}):`, err.message);
    }
  }

  // 3. Discord通知（送信成功したIDだけを既読化する）
  let totalSendFailures = 0;

  if (isInitialRun) {
    console.log(
      `[INFO] 初回初期化完了: ${registeredCount} 件を既読登録しました。次回新着から通知されます。`,
    );
  } else {
    const grouped = new Map();
    for (const v of channelNewVideos) {
      const envKey = v.webhookEnv || 'DEFAULT';
      if (!grouped.has(envKey)) grouped.set(envKey, []);
      grouped.get(envKey).push(v);
    }

    for (const [envKey, list] of grouped.entries()) {
      const targetWebhook =
        envKey === 'DEFAULT' ? defaultWebhookUrl : process.env[envKey] || defaultWebhookUrl;
      const label =
        envKey === 'DISCORD_WEBHOOK_STAR_RAIL' ? '崩壊スターレイル公式・新着' : 'お気に入り新着';
      const { sentIds, failedCount } = await sendToDiscord(list, targetWebhook, label, {
        isDryRun,
      });
      for (const id of sentIds) seenSet.add(id);
      totalSendFailures += failedCount;
    }

    for (const batch of discoveryBatches) {
      const targetWebhook =
        (batch.config.webhookEnv && process.env[batch.config.webhookEnv]) || defaultWebhookUrl;
      const title = batch.config.name || `${batch.config.query || '注目'} 配信`;
      const { sentIds, failedCount } = await sendToDiscord(batch.videos, targetWebhook, title, {
        isDryRun,
      });
      for (const id of sentIds) seenSet.add(id);
      if (sentIds.length > 0 && batch.key) {
        quotaMap[batch.key] = { [todayYmd]: Number(quotaMap?.[batch.key]?.[todayYmd] || 0) + sentIds.length };
      }
      totalSendFailures += failedCount;
    }

    if (channelNewVideos.length === 0 && discoveryBatches.length === 0) {
      console.log('[INFO] 今回の実行では新着動画・新規配信はありませんでした。');
    }
  }

  // 4. seen_videos.json・日次クォータの保存（送信成功分・フィルタ除外分のみ確定反映）
  const updatedSeen = Array.from(seenSet).slice(-MAX_SEEN_IDS);
  if (!isDryRun) {
    await fs.writeFile(SEEN_FILE, JSON.stringify(updatedSeen, null, 2) + '\n', 'utf-8');
    await writeJsonAtomic(QUOTA_FILE, quotaMap);
    console.log(`[INFO] seen_videos.json を更新しました（既読総数: ${updatedSeen.length}）`);
  }

  // 5. 専用ページ用カタログ（docs/data/streams.json）の原子的更新
  if (shouldWriteCatalog) {
    const previousCatalog = await readCatalogSafe(CATALOG_FILE);
    const catalog = buildStreamCatalog({
      previousCatalog,
      currentItems: catalogItems,
      channelStatuses,
      now: new Date(),
    });
    await writeJsonAtomic(CATALOG_FILE, catalog);
    console.log(
      `[INFO] docs/data/streams.json を更新しました（配信中: ${catalog.counts.live} / 予定: ${catalog.counts.upcoming} / 見逃し: ${catalog.counts.missed}）`,
    );
  }

  if (totalTabsAttempted > 0 && totalTabsFailed === totalTabsAttempted) {
    console.error('[ERROR] すべてのチャンネル巡回に失敗しました。');
    process.exitCode = 1;
  } else if (totalSendFailures > 0) {
    console.error(
      `[ERROR] ${totalSendFailures} 件のDiscord送信に失敗しました（未読のまま保持し次回再試行します）。`,
    );
    process.exitCode = 1;
  }

  console.log('=== YouTube Notifier 完了 ===');
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  main().catch((err) => {
    console.error('[FATAL]', err);
    process.exit(1);
  });
}
