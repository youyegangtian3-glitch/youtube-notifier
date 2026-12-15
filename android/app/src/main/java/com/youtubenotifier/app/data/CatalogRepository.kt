package com.youtubenotifier.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.CacheControl
import okhttp3.OkHttpClient
import okhttp3.Request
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

    private fun buildRequest(config: SourceConfig): Request {
        val builder = Request.Builder()
            .cacheControl(CacheControl.FORCE_NETWORK)
            .header("User-Agent", "YouTubeStreamBoard-Android/1.0")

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
