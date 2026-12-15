package com.youtubenotifier.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

class CatalogLogicTest {

    @Test
    fun vcrStoryItemsAreIsolatedFromAllTabAndSortedByViews() {
        val catalog = StreamCatalog(
            generatedAt = "2026-12-14T12:36:46.060Z",
            items = listOf(
                StreamItem(
                    videoId = "Hs0GFbvlE5k",
                    title = "VCR切り抜きA",
                    channelName = "ぶいすぽ倉庫",
                    streamState = "video",
                    views = 120_000,
                    tabKey = "vcrstory",
                    tags = listOf("game"),
                    sources = listOf("discovery"),
                    firstSeenAt = "2026-12-14T10:00:00Z",
                ),
                StreamItem(
                    videoId = "oUv2LnbWpI0",
                    title = "VCR切り抜きB",
                    channelName = "SHAKAch",
                    streamState = "video",
                    views = 380_000,
                    tabKey = "vcrstory",
                    tags = listOf("game"),
                    sources = listOf("discovery"),
                    firstSeenAt = "2026-12-14T09:00:00Z",
                ),
                StreamItem(
                    videoId = "izhmPy4ZqjU",
                    title = "通常配信",
                    channelName = "麻酔",
                    streamState = "live",
                    viewers = 77,
                    tabKey = null,
                    tags = listOf("oshi", "game"),
                    sources = listOf("channel"),
                    firstSeenAt = "2026-12-14T12:00:00Z",
                ),
            ),
        )

        val allSections = CatalogLogic.buildSections(
            catalog = catalog,
            filter = CategoryFilter.ALL,
            sortOrder = SortOrder.RECENT,
            unwatchedOnly = false,
            watchedIds = emptySet(),
            searchQuery = "",
            now = Instant.parse("2026-12-14T12:36:46Z"),
        )
        assertEquals(2, allSections.vcrCount)
        assertEquals(1, allSections.live.size)
        assertEquals(0, allSections.missed.size)

        val vcrSections = CatalogLogic.buildSections(
            catalog = catalog,
            filter = CategoryFilter.VCR_STORY,
            sortOrder = SortOrder.VIEWS,
            unwatchedOnly = false,
            watchedIds = emptySet(),
            searchQuery = "",
            now = Instant.parse("2026-12-14T12:36:46Z"),
        )
        assertEquals(listOf("oUv2LnbWpI0", "Hs0GFbvlE5k"), vcrSections.missed.map { it.videoId })

        val filteredByQuery = CatalogLogic.buildSections(
            catalog = catalog,
            filter = CategoryFilter.VCR_STORY,
            sortOrder = SortOrder.VIEWS,
            unwatchedOnly = true,
            watchedIds = setOf("oUv2LnbWpI0"),
            searchQuery = "ぶいすぽ",
            now = Instant.parse("2026-12-14T12:36:46Z"),
        )
        assertEquals(listOf("Hs0GFbvlE5k"), filteredByQuery.missed.map { it.videoId })
    }

    @Test
    fun safeUrlValidationRejectsUntrustedHosts() {
        assertEquals(
            "https://www.youtube.com/watch?v=Hs0GFbvlE5k",
            CatalogLogic.safeWatchUrl("https://www.youtube.com/watch?v=Hs0GFbvlE5k&t=30"),
        )
        assertNull(CatalogLogic.safeWatchUrl("https://evil.example/watch?v=Hs0GFbvlE5k"))
        assertNull(CatalogLogic.safeWatchUrl("javascript:alert(1)"))

        assertEquals(
            "https://i.ytimg.com/vi/Hs0GFbvlE5k/hq720.jpg",
            CatalogLogic.safeThumbUrl("https://i.ytimg.com/vi/Hs0GFbvlE5k/hq720.jpg"),
        )
        assertNull(CatalogLogic.safeThumbUrl("http://i.ytimg.com/vi/Hs0GFbvlE5k/hq720.jpg"))
        assertNull(CatalogLogic.safeThumbUrl("https://evil.example/a.jpg"))
    }

    @Test
    fun favoritesFilterShowsBookmarkedVcrAndLiveAcrossAllTab() {
        val catalog = StreamCatalog(
            items = listOf(
                StreamItem(videoId = "vcr11111111", title = "VCR1", streamState = "video", views = 50_000, tabKey = "vcrstory"),
                StreamItem(videoId = "vcr22222222", title = "VCR2", streamState = "video", views = 90_000, tabKey = "vcrstory"),
                StreamItem(videoId = "liv11111111", title = "LIVE1", streamState = "live", viewers = 120),
            ),
        )

        val favAll = CatalogLogic.buildSections(
            catalog = catalog,
            filter = CategoryFilter.ALL,
            sortOrder = SortOrder.VIEWS,
            unwatchedOnly = false,
            watchedIds = emptySet(),
            searchQuery = "",
            favoritesOnly = true,
            favoriteIds = setOf("vcr22222222", "liv11111111"),
        )
        assertEquals(listOf("liv11111111"), favAll.live.map { it.videoId })
        assertEquals(listOf("vcr22222222"), favAll.missed.map { it.videoId })

        val highlights = CatalogLogic.pickWidgetHighlights(catalog, limit = 3)
        assertEquals(listOf("liv11111111", "vcr22222222", "vcr11111111"), highlights.map { it.videoId })
    }

    @Test
    fun thumbnailCandidatesAlwaysIncludeStableFallbacks() {
        val item = StreamItem(
            videoId = "Hs0GFbvlE5k",
            thumbnail = "https://i.ytimg.com/vi/Hs0GFbvlE5k/hq720_custom_1.jpg?sqp=abc",
        )
        assertEquals(
            listOf(
                "https://i.ytimg.com/vi/Hs0GFbvlE5k/hq720_custom_1.jpg?sqp=abc",
                "https://i.ytimg.com/vi/Hs0GFbvlE5k/hq720.jpg",
                "https://i.ytimg.com/vi/Hs0GFbvlE5k/hqdefault.jpg",
            ),
            CatalogLogic.thumbnailCandidates(item),
        )
    }

    @Test
    fun recentSortUsesRelativeAgeEvenWhenFirstSeenAtMatches() {
        val sameSeen = "2026-12-14T12:36:46.060Z"
        val catalog = StreamCatalog(
            items = listOf(
                StreamItem(
                    videoId = "oldHighView",
                    title = "古いけど高再生",
                    streamState = "video",
                    views = 400_000,
                    timeText = "👁️ 400,000 回視聴 · 18 時間前",
                    tabKey = "vcrstory",
                    firstSeenAt = sameSeen,
                    observedAt = sameSeen,
                ),
                StreamItem(
                    videoId = "newLowView1",
                    title = "新しい切り抜き",
                    streamState = "video",
                    views = 25_000,
                    timeText = "👁️ 25,000 回視聴 · 2 時間前",
                    tabKey = "vcrstory",
                    firstSeenAt = sameSeen,
                    observedAt = sameSeen,
                ),
            ),
        )

        val byRecent = CatalogLogic.buildSections(
            catalog = catalog,
            filter = CategoryFilter.VCR_STORY,
            sortOrder = SortOrder.RECENT,
            unwatchedOnly = false,
            watchedIds = emptySet(),
            searchQuery = "",
        )
        assertEquals(listOf("newLowView1", "oldHighView"), byRecent.missed.map { it.videoId })

        val byViews = CatalogLogic.buildSections(
            catalog = catalog,
            filter = CategoryFilter.VCR_STORY,
            sortOrder = SortOrder.VIEWS,
            unwatchedOnly = false,
            watchedIds = emptySet(),
            searchQuery = "",
        )
        assertEquals(listOf("oldHighView", "newLowView1"), byViews.missed.map { it.videoId })

        assertEquals("oldHighView", CatalogLogic.pickWidgetRecommended(catalog, emptySet())?.videoId)
        assertEquals("newLowView1", CatalogLogic.pickWidgetRecommended(catalog, setOf("oldHighView"))?.videoId)
    }
}
