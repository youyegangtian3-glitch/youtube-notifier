import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractYtInitialData,
  isRecentVideo,
  parseViewerCount,
  isActiveLiveRenderer,
  normalizeConfig,
  verifyNotShorts,
  sendToDiscord,
} from '../src/index.mjs';

test('extractYtInitialData handles braces and escaped quotes inside strings', () => {
  const payload = {
    title: '【検証】{中括弧}や"引用符"と\\バックスラッシュ}を含む動画',
    nested: { ok: true, items: ['{a}', '}b{'] },
  };
  const html = `<html><script>var ytInitialData = ${JSON.stringify(payload)};</script></html>`;
  const parsed = extractYtInitialData(html);
  assert.deepEqual(parsed, payload);
});

test('isRecentVideo filters old Japanese and English relative timestamps', () => {
  assert.equal(isRecentVideo('3 時間前'), true);
  assert.equal(isRecentVideo('2 日前'), true);
  assert.equal(isRecentVideo('3 日前'), false);
  assert.equal(isRecentVideo('2 週間前'), false);
  assert.equal(isRecentVideo('5 か月前 に配信済み'), false);
  assert.equal(isRecentVideo('1 年前'), false);

  // English runner fallback
  assert.equal(isRecentVideo('4 hours ago'), true);
  assert.equal(isRecentVideo('2 days ago'), true);
  assert.equal(isRecentVideo('3 days ago'), false);
  assert.equal(isRecentVideo('2 weeks ago'), false);
  assert.equal(isRecentVideo('1 month ago'), false);
  assert.equal(isRecentVideo('1 year ago'), false);
});

test('parseViewerCount parses Japanese and English counts', () => {
  assert.equal(parseViewerCount('1.2万人'), 12000);
  assert.equal(parseViewerCount('1,450 人が視聴中'), 1450);
  assert.equal(parseViewerCount('1.5K watching'), 1500);
  assert.equal(parseViewerCount('2.3M watching'), 2300000);
  assert.equal(parseViewerCount('84人が視聴中'), 84);
  assert.equal(parseViewerCount(''), 0);
});

test('isActiveLiveRenderer distinguishes live streams from normal VODs and waiting rooms', () => {
  assert.equal(
    isActiveLiveRenderer({
      viewCountText: { runs: [{ text: '1,234' }, { text: ' 人が視聴中' }] },
    }),
    true,
  );
  assert.equal(
    isActiveLiveRenderer({
      viewCountText: { simpleText: '500 watching' },
    }),
    true,
  );
  assert.equal(
    isActiveLiveRenderer({
      viewCountText: { simpleText: '1.2万 回視聴' },
    }),
    false,
  );
  assert.equal(
    isActiveLiveRenderer({
      viewCountText: { simpleText: '300 人が待機中' },
      badges: [{ metadataBadgeRenderer: { label: 'LIVE' } }],
    }),
    false,
  );
});

test('normalizeConfig validates channels.json structure', () => {
  const res = normalizeConfig({
    channels: [{ name: 'A', target: '@a', tabs: ['videos'] }],
    discovery: { enabled: true, query: 'q' },
  });
  assert.equal(res.channels.length, 1);
  assert.equal(res.discoveryConfig.enabled, true);

  assert.throws(() => normalizeConfig({ channels: [{ name: 'bad' }] }));
  assert.throws(() => normalizeConfig({}));
});

test('verifyNotShorts uses lightweight HEAD redirect check', async () => {
  const normal = await verifyNotShorts('abc', {
    fetchFn: async (_url, opts) => {
      assert.equal(opts.method, 'HEAD');
      return {
        status: 303,
        headers: new Headers({ location: 'https://www.youtube.com/watch?v=abc' }),
      };
    },
  });
  assert.equal(normal, true);

  const short = await verifyNotShorts('xyz', {
    fetchFn: async () => ({ status: 200, headers: new Headers() }),
  });
  assert.equal(short, false);
});

test('sendToDiscord only marks delivered videos as seen and retries on 429', async () => {
  let calls = 0;
  const videos = [
    {
      videoId: 'v1',
      title: 'Test Video',
      url: 'https://www.youtube.com/watch?v=v1',
      channelName: 'Ch',
      type: '通常動画',
    },
  ];
  const resOk = await sendToDiscord(videos, 'https://discord.com/api/webhooks/1/x', 'Test', {
    fetchFn: async (_url, opts) => {
      calls++;
      const parsedBody = JSON.parse(opts.body);
      assert.deepEqual(parsedBody.allowed_mentions, { parse: [] });
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'retry-after': '0.1' }),
          clone() {
            return this;
          },
          json: async () => ({ retry_after: 0.1 }),
          text: async () => 'rate limited',
        };
      }
      return { ok: true, status: 204, text: async () => '' };
    },
    sleepFn: async () => {},
  });
  assert.deepEqual(resOk, { sentIds: ['v1'], failedCount: 0 });
  assert.equal(calls, 2);

  // When Discord returns 400 permanently, video must NOT be marked as seen
  const resFail = await sendToDiscord(videos, 'https://discord.com/api/webhooks/1/x', 'Test', {
    fetchFn: async () => ({ ok: false, status: 400, text: async () => 'bad payload' }),
    sleepFn: async () => {},
  });
  assert.deepEqual(resFail, { sentIds: [], failedCount: 1 });
});
