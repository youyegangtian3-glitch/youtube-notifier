package com.youtubenotifier.app.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private val Context.dataStore by preferencesDataStore(name = "youtube_stream_board_prefs")

class AppPreferences(private val context: Context) {
    private val json = Json { ignoreUnknownKeys = true }

    private object Keys {
        val WATCHED_IDS = stringPreferencesKey("watched_ids_json")
        val FAVORITE_IDS = stringPreferencesKey("favorite_ids_json")
        val SOURCE_MODE = stringPreferencesKey("source_mode")
        val GITHUB_OWNER = stringPreferencesKey("github_owner")
        val GITHUB_REPO = stringPreferencesKey("github_repo")
        val GITHUB_BRANCH = stringPreferencesKey("github_branch")
        val GITHUB_PATH = stringPreferencesKey("github_path")
        val GITHUB_TOKEN = stringPreferencesKey("github_token")
        val DIRECT_URL = stringPreferencesKey("direct_url")
        val CACHED_CATALOG = stringPreferencesKey("cached_catalog_json")
    }

    val watchedIdsFlow: Flow<List<String>> = context.dataStore.data.map { prefs ->
        val raw = prefs[Keys.WATCHED_IDS].orEmpty()
        if (raw.isBlank()) {
            emptyList()
        } else {
            runCatching { json.decodeFromString<List<String>>(raw) }.getOrDefault(emptyList())
        }
    }

    val favoriteIdsFlow: Flow<List<String>> = context.dataStore.data.map { prefs ->
        val raw = prefs[Keys.FAVORITE_IDS].orEmpty()
        if (raw.isBlank()) {
            emptyList()
        } else {
            runCatching { json.decodeFromString<List<String>>(raw) }.getOrDefault(emptyList())
        }
    }

    val sourceConfigFlow: Flow<SourceConfig> = context.dataStore.data.map { prefs ->
        val mode = when (prefs[Keys.SOURCE_MODE]) {
            SourceMode.GITHUB_PRIVATE.name -> SourceMode.GITHUB_PRIVATE
            else -> SourceMode.DIRECT_URL
        }
        SourceConfig(
            mode = mode,
            githubOwner = prefs[Keys.GITHUB_OWNER] ?: "youyegangtian3-glitch",
            githubRepo = prefs[Keys.GITHUB_REPO] ?: "youtube-notifier",
            githubBranch = prefs[Keys.GITHUB_BRANCH] ?: "main",
            githubPath = prefs[Keys.GITHUB_PATH] ?: "docs/data/streams.json",
            githubToken = TokenCrypto.decrypt(prefs[Keys.GITHUB_TOKEN].orEmpty()),
            directUrl = normalizeDirectUrl(prefs[Keys.DIRECT_URL]),
        )
    }

    private fun normalizeDirectUrl(stored: String?): String {
        val trimmed = stored?.trim().orEmpty()
        if (trimmed.isBlank() || trimmed == LEGACY_PAGES_CATALOG_URL) {
            return DEFAULT_PUBLIC_CATALOG_URL
        }
        return trimmed
    }

    /**
     * 旧バージョンで平文保存されていた PAT があれば、Keystore 暗号化形式へ透過マイグレーションする。
     */
    suspend fun migratePlaintextTokenIfNeeded() {
        context.dataStore.edit { prefs ->
            val raw = prefs[Keys.GITHUB_TOKEN].orEmpty()
            if (raw.isNotBlank() && !TokenCrypto.isEncrypted(raw)) {
                prefs[Keys.GITHUB_TOKEN] = TokenCrypto.encrypt(raw)
            }
        }
    }

    val cachedCatalogFlow: Flow<String?> = context.dataStore.data.map { prefs ->
        prefs[Keys.CACHED_CATALOG]
    }

    suspend fun toggleWatched(videoId: String) {
        toggleIdInList(Keys.WATCHED_IDS, videoId)
    }

    suspend fun toggleFavorite(videoId: String) {
        toggleIdInList(Keys.FAVORITE_IDS, videoId)
    }

    private suspend fun toggleIdInList(
        key: androidx.datastore.preferences.core.Preferences.Key<String>,
        videoId: String,
    ) {
        context.dataStore.edit { prefs ->
            val current = runCatching {
                val raw = prefs[key].orEmpty()
                if (raw.isBlank()) emptyList() else json.decodeFromString<List<String>>(raw)
            }.getOrDefault(emptyList()).toMutableList()

            if (current.contains(videoId)) {
                current.removeAll { it == videoId }
            } else {
                current.add(videoId)
            }
            val trimmed = if (current.size > 500) current.takeLast(500) else current
            prefs[key] = json.encodeToString(trimmed)
        }
    }

    suspend fun saveSourceConfig(config: SourceConfig) {
        context.dataStore.edit { prefs ->
            prefs[Keys.SOURCE_MODE] = config.mode.name
            prefs[Keys.GITHUB_OWNER] = config.githubOwner.trim()
            prefs[Keys.GITHUB_REPO] = config.githubRepo.trim()
            prefs[Keys.GITHUB_BRANCH] = config.githubBranch.trim().ifBlank { "main" }
            prefs[Keys.GITHUB_PATH] = config.githubPath.trim().ifBlank { "docs/data/streams.json" }
            prefs[Keys.GITHUB_TOKEN] = TokenCrypto.encrypt(config.githubToken)
            prefs[Keys.DIRECT_URL] = config.directUrl.trim()
        }
    }

    suspend fun saveCachedCatalog(rawJson: String) {
        context.dataStore.edit { prefs ->
            prefs[Keys.CACHED_CATALOG] = rawJson
        }
    }
}
