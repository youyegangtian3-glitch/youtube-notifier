package com.youtubenotifier.app.data

import kotlinx.serialization.Serializable

@Serializable
data class StreamCatalog(
    val schemaVersion: Int = 1,
    val generatedAt: String? = null,
    val channelStatuses: Map<String, ChannelStatus> = emptyMap(),
    val items: List<StreamItem> = emptyList(),
)

@Serializable
data class ChannelStatus(
    val name: String = "",
    val status: String = "",
    val lastCheckedAt: String? = null,
    val lastSucceededAt: String? = null,
)

@Serializable
data class StreamItem(
    val videoId: String,
    val title: String = "無題",
    val channelKey: String? = null,
    val channelName: String = "YouTube",
    val channelUrl: String? = null,
    val url: String? = null,
    val thumbnail: String? = null,
    val streamState: String = "video",
    val scheduledStartAt: String? = null,
    val timeText: String? = null,
    val viewers: Long? = null,
    val views: Long? = null,
    val tabKey: String? = null,
    val tags: List<String> = emptyList(),
    val sources: List<String> = emptyList(),
    val firstSeenAt: String? = null,
    val observedAt: String? = null,
    val stale: Boolean = false,
)

enum class CategoryFilter(val key: String, val label: String) {
    ALL("all", "すべて"),
    VCR_STORY("vcrstory", "VCR STORY"),
    OSHI("oshi", "推し"),
    GAME("game", "ゲーム"),
    RECOMMENDED("recommended", "推薦"),
}

enum class SortOrder(val label: String) {
    RECENT("新着順"),
    VIEWS("視聴数順"),
}

enum class SourceMode {
    GITHUB_PRIVATE,
    DIRECT_URL,
}

const val LEGACY_PAGES_CATALOG_URL =
    "https://youyegangtian3-glitch.github.io/youtube-notifier/data/streams.json"

const val DEFAULT_PUBLIC_CATALOG_URL =
    "https://raw.githubusercontent.com/youyegangtian3-glitch/youtube-notifier/main/docs/data/streams.json"

data class SourceConfig(
    val mode: SourceMode = SourceMode.DIRECT_URL,
    val githubOwner: String = "youyegangtian3-glitch",
    val githubRepo: String = "youtube-notifier",
    val githubBranch: String = "main",
    val githubPath: String = "docs/data/streams.json",
    val githubToken: String = "",
    val directUrl: String = DEFAULT_PUBLIC_CATALOG_URL,
) {
    fun isConfigured(): Boolean = when (mode) {
        SourceMode.GITHUB_PRIVATE ->
            githubOwner.isNotBlank() && githubRepo.isNotBlank() && githubPath.isNotBlank() && githubToken.isNotBlank()
        SourceMode.DIRECT_URL ->
            directUrl.isNotBlank()
    }

    fun canTriggerCrawl(): Boolean =
        githubOwner.isNotBlank() && githubRepo.isNotBlank() && githubToken.isNotBlank()
}

@Serializable
data class DispatchPayload(
    val ref: String,
)

@Serializable
data class WorkflowRunsResponse(
    val workflow_runs: List<WorkflowRunInfo> = emptyList(),
)

@Serializable
data class WorkflowRunInfo(
    val id: Long = 0L,
    val status: String = "",
    val conclusion: String? = null,
    val created_at: String? = null,
)
