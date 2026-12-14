import fs from 'node:fs/promises';
import path from 'node:path';

export const STATE_PRIORITY = {
  live: 4,
  upcoming: 3,
  archive: 2,
  video: 1,
};

const ALLOWED_THUMB_HOSTS = new Set([
  'i.ytimg.com',
  'i1.ytimg.com',
  'i2.ytimg.com',
  'i3.ytimg.com',
  'i4.ytimg.com',
  'i9.ytimg.com',
  'yt3.ggpht.com',
]);

const GAME_KEYWORDS = ['スターレイル', '崩壊', 'ストグラ', 'vcrstory', 'vcr story', 'gta', 'ゲーム', '配信', 'valorant', 'apex', 'minecraft'];
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const LIVE_STALE_MS = 2 * 60 * 60 * 1000;

export function isValidVideoId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id);
}

export function sanitizeWatchUrl(videoId) {
  if (!isValidVideoId(videoId)) return null;
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function sanitizeChannelUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.hostname !== 'www.youtube.com' && parsed.hostname !== 'youtube.com') return null;
    if (!/^\/(@[^/]+|channel\/UC[A-Za-z0-9_-]+|c\/[^/]+|user\/[^/]+)\/?$/.test(parsed.pathname)) {
      return null;
    }
    return `https://www.youtube.com${parsed.pathname}`;
  } catch {
    return null;
  }
}

export function sanitizeThumbnailUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    if (!ALLOWED_THUMB_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * YouTubeのレンダラー（videoRenderer / lockupViewModel）から配信状態と開始予定時刻を抽出
 */
export function extractStreamMetaFromRenderer({ vr = null, lockup = null, tabName = 'videos', timeText = '' } = {}) {
  let scheduledStartAt = null;
  let streamState = tabName === 'streams' ? 'archive' : 'video';

  if (vr) {
    const startSec = Number(vr.upcomingEventData?.startTime);
    if (Number.isFinite(startSec) && startSec > 0) {
      scheduledStartAt = new Date(startSec * 1000).toISOString();
      streamState = 'upcoming';
    }

    const viewText = vr.viewCountText?.runs?.map((r) => r.text).join('') || vr.viewCountText?.simpleText || '';
    const badges = vr.badges || [];
    const hasLiveBadge = badges.some(
      (b) =>
        b?.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW' ||
        /^(?:LIVE|ライブ)$/i.test(String(b?.metadataBadgeRenderer?.label || '').trim()),
    );
    const hasUpcomingBadge = badges.some((b) =>
      /UPCOMING|予定|待機/i.test(String(b?.metadataBadgeRenderer?.style || b?.metadataBadgeRenderer?.label || '')),
    );

    if (/視聴中|watching/i.test(viewText) || (hasLiveBadge && !/待機|予定|waiting|upcoming|回視聴|views/i.test(viewText))) {
      streamState = 'live';
    } else if (scheduledStartAt || hasUpcomingBadge || /待機|予定|waiting|upcoming|公開予定/i.test(`${viewText} ${timeText}`)) {
      streamState = 'upcoming';
    }
  } else if (lockup) {
    const t = String(timeText || '');
    if (/視聴中|watching/i.test(t)) {
      streamState = 'live';
    } else if (/待機|予定|waiting|upcoming|公開予定/i.test(t)) {
      streamState = 'upcoming';
    }
  }

  return { streamState, scheduledStartAt };
}

/**
 * 複数タグ（oshi / game）を非排他的に決定する。
 * Webhook名による暗黙推定は行わない。
 */
export function resolveItemTags(channelEntry, title = '', sourceKind = 'channel') {
  const tags = new Set();
  if (channelEntry && Array.isArray(channelEntry.tags)) {
    for (const t of channelEntry.tags) {
      if (t === 'oshi' || t === 'game') tags.add(t);
    }
  }
  if (channelEntry && (channelEntry.category === 'oshi' || channelEntry.category === 'game')) {
    tags.add(channelEntry.category);
  }

  if (tags.size === 0 && sourceKind === 'channel') {
    tags.add('oshi');
  }

  const text = `${channelEntry?.name || ''} ${(channelEntry?.includeKeywords || []).join(' ')} ${title}`.toLowerCase();
  if (GAME_KEYWORDS.some((kw) => text.includes(kw))) {
    tags.add('game');
  }

  return [...tags];
}

export function getJstDateParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const pick = (t) => parts.find((p) => p.type === t)?.value || '';
  return {
    ymd: `${pick('year')}-${pick('month')}-${pick('day')}`,
    hm: `${pick('hour') === '24' ? '00' : pick('hour')}:${pick('minute')}`,
  };
}

export function isWithinJstWeek(isoString, now = new Date()) {
  if (!isoString) return false;
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return false;
  const { ymd } = getJstDateParts(now);
  const startMs = Date.parse(`${ymd}T00:00:00+09:00`);
  const endMs = startMs + 7 * 24 * 60 * 60 * 1000 - 1;
  return ts >= startMs && ts <= endMs;
}

/**
 * 同一巡回内のアイテムを videoId 単位で統合し、前回の観測スナップショットと安全にマージする。
 * - 同一巡回内の競合解消: live > upcoming > archive > video
 * - 過去データとのマージ: 取得成功チャンネルは新しい観測を優先し、取得失敗チャンネルは stale として保持
 */
export function buildStreamCatalog({
  previousCatalog = null,
  currentItems = [],
  channelStatuses = {},
  now = new Date(),
} = {}) {
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  // 1. 同一巡回内の重複統合（videoId単位）
  const currentById = new Map();
  for (const raw of currentItems) {
    if (!raw || !isValidVideoId(raw.videoId)) continue;
    const url = sanitizeWatchUrl(raw.videoId);
    if (!url) continue;

    const state = STATE_PRIORITY[raw.streamState] ? raw.streamState : 'video';
    const tags = Array.isArray(raw.tags) ? raw.tags.filter((t) => t === 'oshi' || t === 'game') : [];
    const sourceKind = raw.sourceKind === 'discovery' ? 'discovery' : 'channel';
    const scheduledStartAt =
      typeof raw.scheduledStartAt === 'string' && Number.isFinite(Date.parse(raw.scheduledStartAt))
        ? new Date(raw.scheduledStartAt).toISOString()
        : null;

    const existing = currentById.get(raw.videoId);
    if (!existing) {
      currentById.set(raw.videoId, {
        videoId: raw.videoId,
        title: String(raw.title || '無題').slice(0, 200),
        channelKey: raw.channelKey || null,
        channelName: String(raw.channelName || 'YouTube Channel').slice(0, 120),
        channelUrl: sanitizeChannelUrl(raw.channelUrl),
        url,
        thumbnail: sanitizeThumbnailUrl(raw.thumbnail),
        streamState: state,
        scheduledStartAt,
        timeText: String(raw.timeText || '').slice(0, 120),
        viewers: typeof raw.viewers === 'number' && Number.isFinite(raw.viewers) ? raw.viewers : null,
        views: typeof raw.views === 'number' && Number.isFinite(raw.views) ? raw.views : null,
        tabKey: typeof raw.tabKey === 'string' && raw.tabKey.trim() ? raw.tabKey.trim() : null,
        tags: [...new Set(tags)],
        sources: [sourceKind],
        firstSeenAt: nowIso,
        observedAt: nowIso,
        stale: false,
      });
    } else {
      // 同一巡回内の競合解消: 優先度が高い状態を採用、タグと取得元は和集合
      if (STATE_PRIORITY[state] > STATE_PRIORITY[existing.streamState]) {
        existing.streamState = state;
      }
      if (!existing.scheduledStartAt && scheduledStartAt) {
        existing.scheduledStartAt = scheduledStartAt;
      }
      if (typeof raw.viewers === 'number' && (existing.viewers === null || raw.viewers > existing.viewers)) {
        existing.viewers = raw.viewers;
      }
      if (typeof raw.views === 'number' && (existing.views === null || raw.views > existing.views)) {
        existing.views = raw.views;
      }
      if (!existing.tabKey && typeof raw.tabKey === 'string' && raw.tabKey.trim()) {
        existing.tabKey = raw.tabKey.trim();
      }
      if (!existing.channelKey && raw.channelKey) existing.channelKey = raw.channelKey;
      if (!existing.thumbnail) existing.thumbnail = sanitizeThumbnailUrl(raw.thumbnail);
      existing.tags = [...new Set([...existing.tags, ...tags])];
      if (!existing.sources.includes(sourceKind)) existing.sources.push(sourceKind);
    }
  }

  // 2. 前回スナップショットとのマージ
  const merged = new Map();
  const prevItems = Array.isArray(previousCatalog?.items) ? previousCatalog.items : [];
  const prevById = new Map(prevItems.filter((it) => it && isValidVideoId(it.videoId)).map((it) => [it.videoId, it]));

  // 今回観測されたアイテムを反映（firstSeenAtは前回値を引き継ぐ）
  for (const [id, cur] of currentById.entries()) {
    const prev = prevById.get(id);
    if (prev) {
      cur.firstSeenAt = prev.firstSeenAt || nowIso;
      if (!cur.scheduledStartAt && prev.scheduledStartAt && cur.streamState === 'upcoming') {
        cur.scheduledStartAt = prev.scheduledStartAt;
      }
      cur.tags = [...new Set([...(Array.isArray(prev.tags) ? prev.tags : []), ...cur.tags])];
    }
    merged.set(id, cur);
  }

  // 今回観測されなかった前回アイテムの保持判定
  for (const [id, prev] of prevById.entries()) {
    if (merged.has(id)) continue;
    const firstSeenMs = Date.parse(prev.firstSeenAt || prev.observedAt || '');
    const retentionMs = prev.tabKey === 'vcrstory' ? 24 * 60 * 60 * 1000 : RETENTION_MS;
    if (!Number.isFinite(firstSeenMs) || nowMs - firstSeenMs > retentionMs) {
      continue;
    }

    const chStatus = prev.channelKey ? channelStatuses[prev.channelKey]?.status : null;
    const prevObservedMs = Date.parse(prev.observedAt || '');
    const isOldLive = prev.streamState === 'live' && (!Number.isFinite(prevObservedMs) || nowMs - prevObservedMs > LIVE_STALE_MS);

    if (prev.streamState === 'live' || prev.streamState === 'upcoming') {
      // 取得成功チャンネルの一覧から消えた場合、推測でアーカイブ化せずドロップする
      if (chStatus === 'ok') {
        continue;
      }
      // 取得失敗チャンネルまたはディスカバリー枠なら、2時間以内の未確認(stale)として一時保持
      if (!isOldLive && chStatus !== null) {
        merged.set(id, { ...prev, stale: true });
      }
      continue;
    }

    // archive / video は直近7日間の見逃し一覧として保持
    merged.set(id, { ...prev, stale: chStatus !== null && chStatus !== 'ok' });
  }

  // 3. 鮮度フラグの最終整理（2時間超の live は stale=true にしてUIで「現在未確認」と明示）
  const items = [...merged.values()].map((item) => {
    const obsMs = Date.parse(item.observedAt || '');
    const liveUncertain =
      item.streamState === 'live' && (!Number.isFinite(obsMs) || nowMs - obsMs > LIVE_STALE_MS);
    return {
      ...item,
      stale: Boolean(item.stale || liveUncertain),
    };
  });

  // ソート: live(同接降順) -> upcoming(開始予定昇順) -> archive/video(初回観測降順)
  items.sort((a, b) => {
    if (STATE_PRIORITY[b.streamState] !== STATE_PRIORITY[a.streamState]) {
      return STATE_PRIORITY[b.streamState] - STATE_PRIORITY[a.streamState];
    }
    if (a.streamState === 'live') {
      return (b.viewers ?? -1) - (a.viewers ?? -1);
    }
    if (a.streamState === 'upcoming') {
      if (a.scheduledStartAt && b.scheduledStartAt) {
        return Date.parse(a.scheduledStartAt) - Date.parse(b.scheduledStartAt);
      }
      if (a.scheduledStartAt) return -1;
      if (b.scheduledStartAt) return 1;
    }
    const timeDiff = Date.parse(b.firstSeenAt || 0) - Date.parse(a.firstSeenAt || 0);
    if (timeDiff !== 0) return timeDiff;
    return (b.views ?? -1) - (a.views ?? -1);
  });

  const normalizedStatuses = {};
  const prevStatuses = previousCatalog?.channelStatuses || {};
  for (const [key, st] of Object.entries(channelStatuses)) {
    const prevSt = prevStatuses[key] || {};
    normalizedStatuses[key] = {
      name: st.name || prevSt.name || key,
      status: st.status || 'fetch_error',
      lastCheckedAt: nowIso,
      lastSucceededAt: st.status === 'ok' ? nowIso : prevSt.lastSucceededAt || null,
    };
  }

  return {
    schemaVersion: 1,
    generatedAt: nowIso,
    retentionPolicy: {
      missedDays: 7,
      missedDateBasis: 'firstSeenAt (終了日時不明時の代替基準)',
      liveStaleMinutes: 120,
    },
    counts: {
      total: items.length,
      live: items.filter((i) => i.streamState === 'live').length,
      upcoming: items.filter((i) => i.streamState === 'upcoming').length,
      upcomingWeek: items.filter((i) => i.streamState === 'upcoming' && isWithinJstWeek(i.scheduledStartAt, now)).length,
      missed: items.filter((i) => i.streamState === 'archive' || i.streamState === 'video').length,
    },
    channelStatuses: normalizedStatuses,
    items,
  };
}

export async function writeJsonAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  await fs.rename(tmpPath, filePath);
}

export async function readCatalogSafe(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.items)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}
