import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildStreamCatalog,
  extractStreamMetaFromRenderer,
  isWithinJstWeek,
  resolveItemTags,
  sanitizeChannelUrl,
  sanitizeThumbnailUrl,
  sanitizeWatchUrl,
  writeJsonAtomic,
} from '../src/streamCatalog.mjs';
import { createDashboardServer } from '../src/serve.mjs';
import {
  applyDailyDiscoveryCap,
  discoverPopularVideos,
  isWithinMaxAgeHours,
  normalizeConfig,
  shouldIncludeByKeywords,
} from '../src/index.mjs';

test('isWithinMaxAgeHours enforces 24h cutoff in JA and EN', () => {
  assert.equal(isWithinMaxAgeHours('30 分前', 24), true);
  assert.equal(isWithinMaxAgeHours('23 時間前', 24), true);
  assert.equal(isWithinMaxAgeHours('1 日前', 24), true);
  assert.equal(isWithinMaxAgeHours('2 日前', 24), false);
  assert.equal(isWithinMaxAgeHours('12 hours ago', 24), true);
  assert.equal(isWithinMaxAgeHours('2 days ago', 24), false);
  assert.equal(isWithinMaxAgeHours('', 24), false);
});

test('discoverPopularVideos keeps only horizontal videos >= 10,000 views and excludes live/shorts', async () => {
  const mockData = {
    contents: [
      {
        videoRenderer: {
          videoId: 'VID_OK_0001',
          title: { simpleText: '【VCR STORY】神回まとめ' },
          ownerText: { runs: [{ text: 'Creator1' }] },
          viewCountText: { simpleText: '2.5万 回視聴' },
          publishedTimeText: { simpleText: '1 日前' },
        },
      },
      {
        videoRenderer: {
          videoId: 'VID_LOW_002',
          title: { simpleText: '【VCR STORY】再生数少なめ' },
          ownerText: { runs: [{ text: 'Creator2' }] },
          viewCountText: { simpleText: '9,999 回視聴' },
        },
      },
      {
        videoRenderer: {
          videoId: 'VID_LIVE_03',
          title: { simpleText: '【VCR STORY】生配信中' },
          ownerText: { runs: [{ text: 'Creator3' }] },
          viewCountText: { runs: [{ text: '1.2万人 が視聴中' }] },
        },
      },
      {
        videoRenderer: {
          videoId: 'VID_SHRT_04',
          title: { simpleText: '【VCR STORY】ショート動画' },
          ownerText: { runs: [{ text: 'Creator4' }] },
          viewCountText: { simpleText: '5万 回視聴' },
          navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/shorts/VID_SHRT_04' } } },
        },
      },
      {
        videoRenderer: {
          videoId: 'VID_ARCH_05',
          title: { simpleText: '【VCR STORY】配信アーカイブ日本語' },
          ownerText: { runs: [{ text: 'Creator5' }] },
          viewCountText: { simpleText: '30万 回視聴' },
          publishedTimeText: { simpleText: '18 時間前 に配信済み' },
        },
      },
      {
        videoRenderer: {
          videoId: 'VID_ARCH_06',
          title: { simpleText: '【VCR STORY】Stream Archive EN' },
          ownerText: { runs: [{ text: 'Creator6' }] },
          viewCountText: { simpleText: '20万 回視聴' },
          publishedTimeText: { simpleText: 'Streamed 1 day ago' },
        },
      },
    ],
  };

  const fakeHtml = `<html><script>var ytInitialData = ${JSON.stringify(mockData)};</script></html>`;
  const results = await discoverPopularVideos(
    { query: 'VCR STORY', minViews: 10000, excludeArchives: true, includeKeywords: ['VCR STORY'] },
    {
      fetchFn: async () => ({ ok: true, status: 200, text: async () => fakeHtml }),
      verifyNotShortsFn: async () => true,
    },
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].videoId, 'VID_OK_0001');
  assert.equal(results[0].views, 25000);
  assert.equal(results[0].streamState, 'video');
});

test('applyDailyDiscoveryCap enforces max 50 per JST day', () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ videoId: `id-${i}` }));
  const r1 = applyDailyDiscoveryCap(items, { quotaMap: {}, key: 'vcr', ymd: '2026-12-14', maxPerDay: 50 });
  assert.equal(r1.selected.length, 50);
  assert.equal(r1.nextCount, 50);

  const r2 = applyDailyDiscoveryCap(items, {
    quotaMap: { vcr: { '2026-12-14': 45 } },
    key: 'vcr',
    ymd: '2026-12-14',
    maxPerDay: 50,
  });
  assert.equal(r2.selected.length, 5);
  assert.equal(r2.nextCount, 50);
});

test('shouldIncludeByKeywords excludes Clash Royale and matches VCR STORY variants', () => {
  assert.deepEqual(
    shouldIncludeByKeywords('【クラロワ】新カード解説', { excludeKeywords: ['クラロワ', 'Clash Royale'] }),
    { allowed: false, reason: 'excluded' },
  );
  assert.deepEqual(
    shouldIncludeByKeywords('【VCR　STORY】初日配信', {
      includeKeywords: ['VCRSTORY', 'VCR STORY'],
      excludeKeywords: ['クラロワ'],
    }),
    { allowed: true, reason: null },
  );
  assert.deepEqual(
    shouldIncludeByKeywords('【VCRSTORY】初日にえぐいバグ', {
      includeKeywords: ['VCRSTORY', 'VCR STORY'],
      excludeKeywords: ['クラロワ'],
    }),
    { allowed: true, reason: null },
  );
});

test('normalizeConfig supports multiple discoveries while keeping discoveryConfig compatibility', () => {
  const res = normalizeConfig({
    channels: [{ target: '@test', excludeKeywords: ['クラロワ'] }],
    discoveries: [
      { enabled: true, query: '崩壊スターレイル', minViewers: 50 },
      { enabled: true, query: 'VCR STORY', minViewers: 50 },
    ],
  });
  assert.equal(res.discoveryConfigs.length, 2);
  assert.equal(res.discoveryConfig.query, '崩壊スターレイル');
});

test('URL and thumbnail sanitizers enforce strict protocol, host, and path', () => {
  assert.equal(sanitizeWatchUrl('dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(sanitizeWatchUrl('../evil'), null);
  assert.equal(sanitizeChannelUrl('https://www.youtube.com/@masui99'), 'https://www.youtube.com/@masui99');
  assert.equal(sanitizeChannelUrl('https://evil.example/@masui99'), null);
  assert.equal(sanitizeChannelUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeThumbnailUrl('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'), 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  assert.equal(sanitizeThumbnailUrl('https://evil.example/a.jpg'), null);
  assert.equal(sanitizeThumbnailUrl('http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'), null);
});

test('extractStreamMetaFromRenderer identifies upcoming with startTime, live, and archive', () => {
  const upcoming = extractStreamMetaFromRenderer({
    vr: { upcomingEventData: { startTime: '1797253200' } },
    tabName: 'streams',
  });
  assert.equal(upcoming.streamState, 'upcoming');
  assert.ok(upcoming.scheduledStartAt);

  const live = extractStreamMetaFromRenderer({
    vr: { viewCountText: { runs: [{ text: '120 人が視聴中' }] } },
    tabName: 'streams',
  });
  assert.equal(live.streamState, 'live');

  const archive = extractStreamMetaFromRenderer({
    vr: { viewCountText: { simpleText: '1,200 回視聴' } },
    tabName: 'streams',
  });
  assert.equal(archive.streamState, 'archive');
});

test('resolveItemTags supports non-exclusive oshi + game tags without webhook inference', () => {
  const tags = resolveItemTags(
    { name: '推しチャンネル', webhookEnv: 'DISCORD_WEBHOOK_STAR_RAIL' },
    '崩壊スターレイル雑談配信',
    'channel',
  );
  assert.deepEqual(tags.sort(), ['game', 'oshi']);

  const nonGame = resolveItemTags(
    { name: '日常組', webhookEnv: 'DISCORD_WEBHOOK_STAR_RAIL' },
    '料理企画',
    'channel',
  );
  assert.deepEqual(nonGame, ['oshi']);
});

test('buildStreamCatalog merges multi-source duplicates, transitions states safely, and handles stale/failures', () => {
  const t1 = new Date('2026-12-14T10:00:00Z');
  const first = buildStreamCatalog({
    now: t1,
    channelStatuses: {
      '@ch1': { name: 'Ch1', status: 'ok' },
      '@ch2': { name: 'Ch2', status: 'ok' },
      __discovery__: { name: 'Discovery', status: 'ok' },
    },
    currentItems: [
      {
        videoId: 'AAAAAAAAAAA',
        title: 'スターレイル配信',
        channelKey: '@ch1',
        channelName: 'Ch1',
        streamState: 'upcoming',
        scheduledStartAt: '2026-12-15T12:00:00Z',
        tags: ['oshi', 'game'],
        sourceKind: 'channel',
      },
      // Same videoId also discovered as live -> single record promoted to live with both sources
      {
        videoId: 'AAAAAAAAAAA',
        title: 'スターレイル配信',
        channelKey: '__discovery__',
        channelName: 'Ch1',
        streamState: 'live',
        viewers: 300,
        tags: ['game'],
        sourceKind: 'discovery',
      },
      {
        videoId: 'BBBBBBBBBBB',
        title: '消える予定枠',
        channelKey: '@ch2',
        channelName: 'Ch2',
        streamState: 'upcoming',
        scheduledStartAt: null,
        tags: ['oshi'],
        sourceKind: 'channel',
      },
    ],
  });

  assert.equal(first.items.length, 2);
  const a1 = first.items.find((i) => i.videoId === 'AAAAAAAAAAA');
  assert.equal(a1.streamState, 'live');
  assert.deepEqual(a1.sources.sort(), ['channel', 'discovery']);
  assert.deepEqual(a1.tags.sort(), ['game', 'oshi']);

  // Second run 3 hours later: A becomes archive, B disappears from successful @ch2 (not guessed as archive!)
  const t2 = new Date('2026-12-14T13:00:00Z');
  const second = buildStreamCatalog({
    previousCatalog: first,
    now: t2,
    channelStatuses: {
      '@ch1': { name: 'Ch1', status: 'ok' },
      '@ch2': { name: 'Ch2', status: 'ok' },
    },
    currentItems: [
      {
        videoId: 'AAAAAAAAAAA',
        title: 'スターレイル配信',
        channelKey: '@ch1',
        channelName: 'Ch1',
        streamState: 'archive',
        tags: ['oshi', 'game'],
        sourceKind: 'channel',
      },
    ],
  });

  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].videoId, 'AAAAAAAAAAA');
  assert.equal(second.items[0].streamState, 'archive');
  assert.equal(second.items[0].firstSeenAt, t1.toISOString());

  // JST week boundary check
  assert.equal(isWithinJstWeek('2026-12-14T15:00:00Z', new Date('2026-12-14T00:00:00Z')), true);
  assert.equal(isWithinJstWeek('2026-12-30T00:00:00Z', new Date('2026-12-14T00:00:00Z')), false);
});

test('dashboard server serves docs safely and blocks traversal / non-GET', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-dash-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'index.html'), '<h1>ok</h1>', 'utf8');
  await writeJsonAtomic(path.join(dir, 'data', 'streams.json'), { schemaVersion: 1, items: [] });

  const srv = createDashboardServer(dir);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => srv.close(r)));
  const { port } = srv.address();

  const req = (reqPath, method = 'GET') =>
    new Promise((resolve, reject) => {
      http
        .request({ hostname: '127.0.0.1', port, path: reqPath, method }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        })
        .on('error', reject)
        .end();
    });

  assert.equal((await req('/')).status, 200);
  assert.equal((await req('/data/streams.json')).status, 200);
  assert.equal((await req('/../package.json')).status, 403);
  assert.equal((await req('/', 'POST')).status, 405);
});
