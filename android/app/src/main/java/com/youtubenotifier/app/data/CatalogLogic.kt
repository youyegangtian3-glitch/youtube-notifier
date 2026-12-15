package com.youtubenotifier.app.data

import java.net.URI
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

data class DayScheduleGroup(
    val dayKey: String,
    val label: String,
    val items: List<StreamItem>,
)

data class BoardSections(
    val live: List<StreamItem>,
    val weekGroups: List<DayScheduleGroup>,
    val tbdUpcoming: List<StreamItem>,
    val missed: List<StreamItem>,
    val vcrCount: Int,
)

object CatalogLogic {
    private val jstZone: ZoneId = ZoneId.of("Asia/Tokyo")
    private val dateTimeFormatter: DateTimeFormatter =
        DateTimeFormatter.ofPattern("M/d(E) HH:mm", Locale.JAPANESE).withZone(jstZone)
    private val dayLabelFormatter: DateTimeFormatter =
        DateTimeFormatter.ofPattern("M/d(E)", Locale.JAPANESE).withZone(jstZone)
    private val videoIdRegex = Regex("^[A-Za-z0-9_-]{11}$")
    private val allowedThumbHosts = setOf(
        "i.ytimg.com",
        "i1.ytimg.com",
        "i2.ytimg.com",
        "i3.ytimg.com",
        "i4.ytimg.com",
        "i9.ytimg.com",
        "yt3.ggpht.com",
    )

    private val jaAgeRegex = Regex("(\\d+)\\s*(秒|分|時間|日|週間|か月|ヶ月|年)前")
    private val enAgeRegex = Regex("(\\d+)\\s*(second|minute|hour|day|week|month|year)s?\\s+ago", RegexOption.IGNORE_CASE)

    fun extractRelativeAge(timeText: String?): String? {
        if (timeText.isNullOrBlank()) return null
        jaAgeRegex.find(timeText)?.let { return it.value }
        enAgeRegex.find(timeText)?.let { return it.value }
        return null
    }

    /**
     * timeText（「7 時間前」「2 日前」等）と observedAt から推定投稿時刻（epoch millis）を算出する。
     * 同一巡回で発見された動画同士でも「新着順」で正しく並び替えられるようにするため。
     */
    fun estimatedPublishedAtMillis(item: StreamItem): Long {
        val baseMs = parseInstantOrNull(item.observedAt)?.toEpochMilli()
            ?: parseInstantOrNull(item.firstSeenAt)?.toEpochMilli()
            ?: 0L
        val raw = item.timeText.orEmpty()
        val ageMs = parseAgeMillis(raw)
        return if (ageMs != null && baseMs > 0L) {
            baseMs - ageMs
        } else {
            baseMs
        }
    }

    private fun parseAgeMillis(text: String): Long? {
        jaAgeRegex.find(text)?.let { m ->
            val n = m.groupValues[1].toLongOrNull() ?: return null
            val unitMs = when (m.groupValues[2]) {
                "秒" -> 1_000L
                "分" -> 60_000L
                "時間" -> 3_600_000L
                "日" -> 86_400_000L
                "週間" -> 7 * 86_400_000L
                "か月", "ヶ月" -> 30 * 86_400_000L
                "年" -> 365 * 86_400_000L
                else -> return null
            }
            return n * unitMs
        }
        enAgeRegex.find(text)?.let { m ->
            val n = m.groupValues[1].toLongOrNull() ?: return null
            val unitMs = when (m.groupValues[2].lowercase(Locale.ROOT)) {
                "second" -> 1_000L
                "minute" -> 60_000L
                "hour" -> 3_600_000L
                "day" -> 86_400_000L
                "week" -> 7 * 86_400_000L
                "month" -> 30 * 86_400_000L
                "year" -> 365 * 86_400_000L
                else -> return null
            }
            return n * unitMs
        }
        return null
    }

    fun safeWatchUrl(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        return try {
            val uri = URI(raw)
            if (uri.scheme != "https" || uri.host != "www.youtube.com" || uri.path != "/watch") {
                return null
            }
            val v = uri.rawQuery
                ?.split("&")
                ?.mapNotNull { part ->
                    val idx = part.indexOf('=')
                    if (idx > 0) part.substring(0, idx) to part.substring(idx + 1) else null
                }
                ?.firstOrNull { it.first == "v" }
                ?.second
            if (v != null && videoIdRegex.matches(v)) {
                "https://www.youtube.com/watch?v=$v"
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    fun safeThumbUrl(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        return try {
            val uri = URI(raw)
            if (uri.scheme == "https" && uri.host?.lowercase(Locale.ROOT) in allowedThumbHosts) {
                uri.toString()
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    /**
     * サムネイル取得候補（優先順）。
     * YouTube の A/B テスト用 `_custom_` サムネイルや署名期限切れで 404 になった場合も
     * 自動的に安定URL（hq720.jpg → hqdefault.jpg）へフォールバックする。
     */
    fun thumbnailCandidates(item: StreamItem): List<String> {
        val list = linkedSetOf<String>()
        val original = safeThumbUrl(item.thumbnail)
        if (original != null) {
            list.add(original)
        }
        if (videoIdRegex.matches(item.videoId)) {
            list.add("https://i.ytimg.com/vi/${item.videoId}/hq720.jpg")
            list.add("https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg")
        }
        return list.toList()
    }

    fun parseInstantOrNull(iso: String?): Instant? {
        if (iso.isNullOrBlank()) return null
        return try {
            Instant.parse(iso)
        } catch (_: Exception) {
            null
        }
    }

    fun formatJstDateTime(iso: String?): String {
        val instant = parseInstantOrNull(iso) ?: return "時刻不明"
        return dateTimeFormatter.format(instant)
    }

    fun matchesFilter(
        item: StreamItem,
        filter: CategoryFilter,
        unwatchedOnly: Boolean,
        watchedIds: Set<String>,
        searchQuery: String,
        favoritesOnly: Boolean = false,
        favoriteIds: Set<String> = emptySet(),
    ): Boolean {
        if (unwatchedOnly && item.videoId in watchedIds) return false
        if (favoritesOnly && item.videoId !in favoriteIds) return false

        val query = searchQuery.trim()
        if (query.isNotEmpty()) {
            val hitTitle = item.title.contains(query, ignoreCase = true)
            val hitChannel = item.channelName.contains(query, ignoreCase = true)
            if (!hitTitle && !hitChannel) return false
        }

        if (filter == CategoryFilter.VCR_STORY) {
            return item.tabKey == "vcrstory"
        }
        // 「すべて」＋「お気に入りのみ」のときは VCR STORY のお気に入りも横断表示する
        if (item.tabKey == "vcrstory" && !(favoritesOnly && filter == CategoryFilter.ALL)) {
            return false
        }

        return when (filter) {
            CategoryFilter.ALL -> true
            CategoryFilter.RECOMMENDED -> "discovery" in item.sources
            CategoryFilter.OSHI -> "oshi" in item.tags
            CategoryFilter.GAME -> "game" in item.tags
            CategoryFilter.VCR_STORY -> true
        }
    }

    fun buildSections(
        catalog: StreamCatalog?,
        filter: CategoryFilter,
        sortOrder: SortOrder,
        unwatchedOnly: Boolean,
        watchedIds: Set<String>,
        searchQuery: String,
        favoritesOnly: Boolean = false,
        favoriteIds: Set<String> = emptySet(),
        now: Instant = Instant.now(),
    ): BoardSections {
        val allItems = catalog?.items.orEmpty()
        val vcrCount = allItems.count { it.tabKey == "vcrstory" }
        val filtered = allItems.filter {
            matchesFilter(
                item = it,
                filter = filter,
                unwatchedOnly = unwatchedOnly,
                watchedIds = watchedIds,
                searchQuery = searchQuery,
                favoritesOnly = favoritesOnly,
                favoriteIds = favoriteIds,
            )
        }

        val liveRaw = filtered.filter { it.streamState == "live" }
        val upcomingRaw = filtered.filter { it.streamState == "upcoming" }
        val missedRaw = filtered.filter { it.streamState == "archive" || it.streamState == "video" }

        val live = if (sortOrder == SortOrder.VIEWS) {
            liveRaw.sortedByDescending { it.viewers ?: -1L }
        } else {
            liveRaw
        }

        val missed = if (sortOrder == SortOrder.VIEWS) {
            missedRaw.sortedWith(
                compareByDescending<StreamItem> { it.views ?: -1L }
                    .thenByDescending { estimatedPublishedAtMillis(it) }
            )
        } else {
            missedRaw.sortedWith(
                compareByDescending<StreamItem> { estimatedPublishedAtMillis(it) }
                    .thenByDescending { it.views ?: -1L }
            )
        }

        val todayJst: LocalDate = now.atZone(jstZone).toLocalDate()
        val startInstant = todayJst.atStartOfDay(jstZone).toInstant()
        val endInstant = todayJst.plusDays(7).atStartOfDay(jstZone).toInstant().minusMillis(1)

        val scheduledWeek = upcomingRaw.filter { item ->
            val ts = parseInstantOrNull(item.scheduledStartAt)
            ts != null && !ts.isBefore(startInstant) && !ts.isAfter(endInstant)
        }.sortedBy { parseInstantOrNull(it.scheduledStartAt)?.toEpochMilli() ?: Long.MAX_VALUE }

        val tbdUpcoming = upcomingRaw.filter { parseInstantOrNull(it.scheduledStartAt) == null }

        val grouped = linkedMapOf<String, MutableList<StreamItem>>()
        for (item in scheduledWeek) {
            val ts = parseInstantOrNull(item.scheduledStartAt) ?: continue
            val dayKey = ts.atZone(jstZone).toLocalDate().toString()
            grouped.getOrPut(dayKey) { mutableListOf() }.add(item)
        }

        val weekGroups = grouped.map { (dayKey, items) ->
            val firstTs = parseInstantOrNull(items.first().scheduledStartAt)!!
            DayScheduleGroup(
                dayKey = dayKey,
                label = dayLabelFormatter.format(firstTs),
                items = items,
            )
        }

        return BoardSections(
            live = live,
            weekGroups = weekGroups,
            tbdUpcoming = tbdUpcoming,
            missed = missed,
            vcrCount = vcrCount,
        )
    }

    /**
     * ホーム画面ウィジェット用：配信中（同接順）を最大2件、残りを VCR STORY 人気切り抜き（視聴数順）で埋める。
     */
    fun pickWidgetHighlights(catalog: StreamCatalog?, limit: Int = 4): List<StreamItem> {
        val items = catalog?.items.orEmpty()
        if (items.isEmpty() || limit <= 0) return emptyList()

        val liveTop = items
            .filter { it.streamState == "live" }
            .sortedByDescending { it.viewers ?: -1L }
            .take(minOf(2, limit))

        val vcrTop = items
            .filter { it.tabKey == "vcrstory" }
            .sortedByDescending { it.views ?: -1L }

        val result = mutableListOf<StreamItem>()
        result.addAll(liveTop)
        for (vcr in vcrTop) {
            if (result.size >= limit) break
            if (result.none { it.videoId == vcr.videoId }) {
                result.add(vcr)
            }
        }
        if (result.size < limit) {
            val rest = items
                .filter { item -> result.none { it.videoId == item.videoId } }
                .sortedByDescending { it.views ?: it.viewers ?: -1L }
            for (item in rest) {
                if (result.size >= limit) break
                result.add(item)
            }
        }
        return result
    }

    /**
     * 2x2 ウィジェット用：おすすめ動画（VCR STORY / discovery 動画）から未視聴の上位1件を選ぶ。
     * すべて視聴済みなら全体1位、動画が無ければ配信中へフォールバック。
     */
    fun pickWidgetRecommended(
        catalog: StreamCatalog?,
        watchedIds: Set<String> = emptySet(),
    ): StreamItem? {
        val items = catalog?.items.orEmpty()
        if (items.isEmpty()) return null

        val recommendedVideos = items
            .filter {
                (it.streamState == "video" || it.streamState == "archive") &&
                    (it.tabKey == "vcrstory" || "discovery" in it.sources)
            }
            .sortedWith(
                compareByDescending<StreamItem> { it.views ?: -1L }
                    .thenByDescending { estimatedPublishedAtMillis(it) }
            )

        recommendedVideos.firstOrNull { it.videoId !in watchedIds }?.let { return it }
        recommendedVideos.firstOrNull()?.let { return it }

        val anyVideos = items
            .filter { it.streamState == "video" || it.streamState == "archive" }
            .sortedByDescending { it.views ?: -1L }
        anyVideos.firstOrNull { it.videoId !in watchedIds }?.let { return it }
        anyVideos.firstOrNull()?.let { return it }

        return items.maxByOrNull { it.viewers ?: -1L }
    }
}
