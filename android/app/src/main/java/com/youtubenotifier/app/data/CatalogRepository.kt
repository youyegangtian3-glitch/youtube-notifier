package com.youtubenotifier.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.CacheControl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

class CatalogRepository(
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build(),
) {
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    fun decodeCatalog(rawJson: String): StreamCatalog =
        json.decodeFromString(StreamCatalog.serializer(), rawJson)

    suspend fun fetchCatalog(config: SourceConfig): Pair<StreamCatalog, String> =
        withContext(Dispatchers.IO) {
            val request = buildRequest(config)
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    val hint = when (response.code) {
                        401, 403 -> "認証エラー（トークンの権限や有効期限を確認してください）"
                        404 -> "ファイルが見つかりません（リポジトリ名・ブランチ・パスを確認してください）"
                        else -> "HTTP ${response.code}"
                    }
                    throw IOException(hint)
                }
                val body = response.body?.string()
                    ?: throw IOException("レスポンスが空でした")
                val catalog = decodeCatalog(body)
                catalog to body
            }
        }

    suspend fun fetchRawGitHubCatalog(config: SourceConfig): Pair<StreamCatalog, String> =
        withContext(Dispatchers.IO) {
            val cleanPath = config.githubPath.trimStart('/')
            val branch = config.githubBranch.trim().ifBlank { "main" }
            val url =
                "https://raw.githubusercontent.com/${config.githubOwner.trim()}/${config.githubRepo.trim()}/$branch/$cleanPath?_=${System.currentTimeMillis()}"
            val request = Request.Builder()
                .url(url)
                .cacheControl(CacheControl.FORCE_NETWORK)
                .header("User-Agent", "YouTubeStreamBoard-Android/1.3")
                .header("Accept", "application/json")
                .header("Cache-Control", "no-cache")
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    throw IOException("最新JSONの取得に失敗しました（HTTP ${response.code}）")
                }
                val body = response.body?.string() ?: throw IOException("レスポンスが空でした")
                decodeCatalog(body) to body
            }
        }

    suspend fun triggerCrawlWorkflow(config: SourceConfig): Unit =
        withContext(Dispatchers.IO) {
            val token = config.githubToken.trim()
            if (token.isBlank()) {
                throw IOException("GitHub トークン（Actions: Read and write）が未設定です")
            }
            val branch = config.githubBranch.trim().ifBlank { "main" }
            val url =
                "https://api.github.com/repos/${config.githubOwner.trim()}/${config.githubRepo.trim()}/actions/workflows/notify.yml/dispatches"
            val payload = json.encodeToString(
                DispatchPayload.serializer(),
                DispatchPayload(ref = branch),
            ).toRequestBody("application/json; charset=utf-8".toMediaType())

            val request = Request.Builder()
                .url(url)
                .post(payload)
                .header("User-Agent", "YouTubeStreamBoard-Android/1.4")
                .header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
                .header("Authorization", "Bearer $token")
                .build()

            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    val hint = when (response.code) {
                        401, 403 -> "権限エラー（トークンに Actions: Read and write 権限が必要です）"
                        404 -> "notify.yml が見つかりません（Owner/Repo を確認してください）"
                        422 -> "ブランチ名（$branch）が無効です"
                        else -> "巡回開始に失敗しました（HTTP ${response.code}）"
                    }
                    throw IOException(hint)
                }
            }
        }

    suspend fun fetchLatestCrawlRun(config: SourceConfig): WorkflowRunInfo? =
        withContext(Dispatchers.IO) {
            val token = config.githubToken.trim()
            if (token.isBlank()) return@withContext null
            val url =
                "https://api.github.com/repos/${config.githubOwner.trim()}/${config.githubRepo.trim()}/actions/workflows/notify.yml/runs?per_page=1&_=${System.currentTimeMillis()}"
            val request = Request.Builder()
                .url(url)
                .cacheControl(CacheControl.FORCE_NETWORK)
                .header("User-Agent", "YouTubeStreamBoard-Android/1.3")
                .header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
                .header("Authorization", "Bearer $token")
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                val body = response.body?.string() ?: return@use null
                runCatching {
                    json.decodeFromString(WorkflowRunsResponse.serializer(), body)
                        .workflow_runs
                        .firstOrNull()
                }.getOrNull()
            }
        }

    private fun buildRequest(config: SourceConfig): Request {
        val builder = Request.Builder()
            .cacheControl(CacheControl.FORCE_NETWORK)
            .header("User-Agent", "YouTubeStreamBoard-Android/1.4")

        return when (config.mode) {
            SourceMode.GITHUB_PRIVATE -> {
                val cleanPath = config.githubPath.trimStart('/')
                val url =
                    "https://api.github.com/repos/${config.githubOwner.trim()}/${config.githubRepo.trim()}/contents/$cleanPath?ref=${config.githubBranch.trim().ifBlank { "main" }}"
                builder
                    .url(url)
                    .header("Accept", "application/vnd.github.raw+json")
                    .header("X-GitHub-Api-Version", "2022-11-28")
                    .apply {
                        if (config.githubToken.isNotBlank()) {
                            header("Authorization", "Bearer ${config.githubToken.trim()}")
                        }
                    }
                    .build()
            }
            SourceMode.DIRECT_URL -> {
                val base = config.directUrl.trim()
                val sep = if ('?' in base) '&' else '?'
                val bustedUrl = "$base${sep}_=${System.currentTimeMillis()}"
                builder
                    .url(bustedUrl)
                    .header("Accept", "application/json")
                    .header("Cache-Control", "no-cache")
                    .build()
            }
        }
    }
}
