const WATCHED_KEY = 'yt_notifier_watched_ids_v1';
const ALLOWED_THUMB_HOSTS = new Set([
  'i.ytimg.com', 'i1.ytimg.com', 'i2.ytimg.com', 'i3.ytimg.com', 'i4.ytimg.com', 'i9.ytimg.com', 'yt3.ggpht.com'
]);

const state = {
  catalog: null,
  filter: 'all',
  sortBy: 'recent',
  unwatchedOnly: false,
  watchedIds: loadWatchedIds(),
};

function loadWatchedIds() {
  try {
    const raw = localStorage.getItem(WATCHED_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveWatchedIds() {
  try {
    localStorage.setItem(WATCHED_KEY, JSON.stringify([...state.watchedIds].slice(-500)));
  } catch {
    // Ignore storage quota errors
  }
}

function safeWatchUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.hostname !== 'www.youtube.com' || u.pathname !== '/watch') return null;
    const v = u.searchParams.get('v');
    return v && /^[A-Za-z0-9_-]{11}$/.test(v) ? `https://www.youtube.com/watch?v=${v}` : null;
  } catch {
    return null;
  }
}

function safeThumbUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && ALLOWED_THUMB_HOSTS.has(u.hostname.toLowerCase()) ? u.toString() : null;
  } catch {
    return null;
  }
}

function fmtJst(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '時刻不明';
  return new Date(iso).toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function jstDayKey(iso) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(iso));
  const pick = (t) => parts.find((p) => p.type === t)?.value || '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

function jstDayLabel(iso) {
  return new Date(iso).toLocaleDateString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  });
}

function matchesFilter(item) {
  if (state.unwatchedOnly && state.watchedIds.has(item.videoId)) return false;
  if (state.filter === 'vcrstory') {
    return item.tabKey === 'vcrstory';
  }
  // 別タブ（VCR STORY）専用の大容量枠は他タブを埋めないよう分離する
  if (item.tabKey === 'vcrstory') return false;
  if (state.filter === 'all') return true;
  if (state.filter === 'recommended') return Array.isArray(item.sources) && item.sources.includes('discovery');
  return Array.isArray(item.tags) && item.tags.includes(state.filter);
}

function createTag(text, cls = '') {
  const span = document.createElement('span');
  span.className = cls ? `tag ${cls}` : 'tag';
  span.textContent = text;
  return span;
}

function buildCard(item, { showWatchedToggle = false } = {}) {
  const article = document.createElement('article');
  article.className = state.watchedIds.has(item.videoId) ? 'card watched' : 'card';

  const thumbUrl = safeThumbUrl(item.thumbnail);
  const stableFallback = /^[A-Za-z0-9_-]{11}$/.test(item.videoId || '')
    ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`
    : null;
  if (thumbUrl || stableFallback) {
    const img = document.createElement('img');
    img.className = 'thumb';
    img.src = thumbUrl || stableFallback;
    img.alt = '';
    img.loading = 'lazy';
    if (stableFallback && img.src !== stableFallback) {
      img.addEventListener('error', () => {
        if (img.src !== stableFallback) img.src = stableFallback;
      }, { once: true });
    }
    article.append(img);
  }

  const body = document.createElement('div');
  body.className = 'card-body';

  const tagsRow = document.createElement('div');
  tagsRow.className = 'tags';
  if (item.streamState === 'live') {
    tagsRow.append(
      createTag(item.stale ? '前回確認時は配信中（現在未確認）' : '配信中', item.stale ? 'warn' : 'live')
    );
  } else if (item.streamState === 'upcoming') {
    tagsRow.append(createTag(item.scheduledStartAt ? `予定 ${fmtJst(item.scheduledStartAt)}` : '予定（時刻未定）'));
  }
  if (Array.isArray(item.tags) && item.tags.includes('oshi')) tagsRow.append(createTag('推し'));
  if (Array.isArray(item.tags) && item.tags.includes('game')) tagsRow.append(createTag('ゲーム'));
  if (Array.isArray(item.sources) && item.sources.includes('discovery')) tagsRow.append(createTag('推薦', 'rec'));
  body.append(tagsRow);

  const watchUrl = safeWatchUrl(item.url);
  const titleEl = document.createElement(watchUrl ? 'a' : 'p');
  titleEl.className = 'card-title';
  titleEl.textContent = item.title || '無題';
  if (watchUrl) {
    titleEl.href = watchUrl;
    titleEl.target = '_blank';
    titleEl.rel = 'noopener noreferrer';
  }
  body.append(titleEl);

  const meta = document.createElement('p');
  meta.className = 'card-meta';
  const details = [item.channelName || 'YouTube'];
  if (typeof item.viewers === 'number') details.push(`約${item.viewers.toLocaleString()}人`);
  if (typeof item.views === 'number') details.push(`${item.views.toLocaleString()}回視聴`);
  if (item.timeText && item.streamState !== 'live' && typeof item.views !== 'number') details.push(item.timeText);
  if (item.observedAt) details.push(`確認 ${fmtJst(item.observedAt)}`);
  meta.textContent = details.join(' · ');
  body.append(meta);

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  if (watchUrl) {
    const a = document.createElement('a');
    a.className = 'open-link';
    a.href = watchUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = 'YouTubeで開く';
    actions.append(a);
  }
  if (showWatchedToggle) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'watch-btn';
    const isWatched = state.watchedIds.has(item.videoId);
    btn.textContent = isWatched ? '視聴済みを戻す' : '視聴済みにする';
    btn.onclick = () => {
      if (state.watchedIds.has(item.videoId)) state.watchedIds.delete(item.videoId);
      else state.watchedIds.add(item.videoId);
      saveWatchedIds();
      render();
    };
    actions.append(btn);
  }
  body.append(actions);
  article.append(body);
  return article;
}

function setEmpty(container, message) {
  const p = document.createElement('p');
  p.className = 'empty';
  p.textContent = message;
  container.replaceChildren(p);
}

function render() {
  const data = state.catalog;
  if (!data) return;

  const updatedEl = document.getElementById('updated-at');
  updatedEl.textContent = `最終巡回: ${fmtJst(data.generatedAt)} JST`;

  const allItems = Array.isArray(data.items) ? data.items : [];
  const vcrCount = allItems.filter((i) => i.tabKey === 'vcrstory').length;
  const vcrChip = document.getElementById('chip-vcrstory');
  if (vcrChip) vcrChip.textContent = `VCR STORY (${vcrCount})`;

  const items = allItems.filter(matchesFilter);
  const liveItems = items.filter((i) => i.streamState === 'live');
  const upcomingItems = items.filter((i) => i.streamState === 'upcoming');
  const missedItems = items.filter((i) => i.streamState === 'archive' || i.streamState === 'video');

  if (state.sortBy === 'views') {
    liveItems.sort((a, b) => (b.viewers ?? -1) - (a.viewers ?? -1));
    missedItems.sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || Date.parse(b.firstSeenAt || 0) - Date.parse(a.firstSeenAt || 0));
  } else {
    missedItems.sort((a, b) => Date.parse(b.firstSeenAt || 0) - Date.parse(a.firstSeenAt || 0) || (b.views ?? -1) - (a.views ?? -1));
  }

  // 配信中
  const liveList = document.getElementById('live-list');
  document.getElementById('count-live').textContent = String(liveItems.length);
  if (liveItems.length === 0) setEmpty(liveList, '現在、該当する配信中アイテムはありません。');
  else liveList.replaceChildren(...liveItems.map((it) => buildCard(it)));

  // 週間表（JST 7日間）＋時刻未定
  const nowMs = Date.now();
  const todayKey = jstDayKey(new Date(nowMs).toISOString());
  const startMs = Date.parse(`${todayKey}T00:00:00+09:00`);
  const endMs = startMs + 7 * 24 * 60 * 60 * 1000 - 1;

  const scheduledWeek = upcomingItems.filter((it) => {
    const ts = Date.parse(it.scheduledStartAt || '');
    return Number.isFinite(ts) && ts >= startMs && ts <= endMs;
  });
  const tbdItems = upcomingItems.filter((it) => !it.scheduledStartAt);

  document.getElementById('count-week').textContent = String(scheduledWeek.length);
  const weekList = document.getElementById('week-list');
  if (scheduledWeek.length === 0) {
    setEmpty(weekList, '今後7日間の配信予定はありません。');
  } else {
    const byDay = new Map();
    for (const it of scheduledWeek) {
      const k = jstDayKey(it.scheduledStartAt);
      if (!byDay.has(k)) byDay.set(k, { label: jstDayLabel(it.scheduledStartAt), list: [] });
      byDay.get(k).list.push(it);
    }
    const groups = [...byDay.values()].map((g) => {
      const box = document.createElement('div');
      box.className = 'day-group';
      const h3 = document.createElement('h3');
      h3.textContent = `${g.label}（${g.list.length}件）`;
      const grid = document.createElement('div');
      grid.className = 'grid';
      grid.append(...g.list.map((it) => buildCard(it)));
      box.append(h3, grid);
      return box;
    });
    weekList.replaceChildren(...groups);
  }

  const tbdWrap = document.getElementById('tbd-wrap');
  const tbdList = document.getElementById('tbd-list');
  if (tbdItems.length > 0) {
    tbdWrap.hidden = false;
    tbdList.replaceChildren(...tbdItems.map((it) => buildCard(it)));
  } else {
    tbdWrap.hidden = true;
    tbdList.replaceChildren();
  }

  // 見逃し・新着
  const missedList = document.getElementById('missed-list');
  document.getElementById('count-missed').textContent = String(missedItems.length);
  if (missedItems.length === 0) setEmpty(missedList, '該当する見逃し・新着動画はありません。');
  else missedList.replaceChildren(...missedItems.map((it) => buildCard(it, { showWatchedToggle: true })));

  // 巡回状況
  const statusList = document.getElementById('channel-status-list');
  const entries = Object.values(data.channelStatuses || {});
  if (entries.length === 0) {
    const li = document.createElement('li');
    li.textContent = '巡回履歴がまだありません。';
    statusList.replaceChildren(li);
  } else {
    statusList.replaceChildren(
      ...entries.map((st) => {
        const li = document.createElement('li');
        const label = st.status === 'ok' ? '正常' : '取得失敗';
        li.textContent = `${st.name}：${label}（最終成功 ${fmtJst(st.lastSucceededAt)}）`;
        return li;
      })
    );
  }
}

async function loadCatalog() {
  const banner = document.getElementById('error-banner');
  banner.hidden = true;
  try {
    const res = await fetch('./data/streams.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.catalog = await res.json();
    render();
  } catch (err) {
    banner.hidden = false;
    banner.textContent = `データの読み込みに失敗しました（${err.message}）。先に npm run build-catalog を実行してください。`;
  }
}

document.querySelectorAll('.chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.filter = btn.dataset.filter || 'all';
    // VCR STORY タブ切替時は視聴数順をデフォルト適用
    if (state.filter === 'vcrstory') {
      state.sortBy = 'views';
      const sel = document.getElementById('sort-select');
      if (sel) sel.value = 'views';
    }
    render();
  });
});

document.getElementById('sort-select').addEventListener('change', (e) => {
  state.sortBy = e.target.value === 'views' ? 'views' : 'recent';
  render();
});

document.getElementById('unwatched-only').addEventListener('change', (e) => {
  state.unwatchedOnly = Boolean(e.target.checked);
  render();
});

document.getElementById('reload-btn').addEventListener('click', () => {
  void loadCatalog();
});

void loadCatalog();
