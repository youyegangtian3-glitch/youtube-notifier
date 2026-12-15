package com.youtubenotifier.app.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.youtubenotifier.app.data.AppPreferences
import com.youtubenotifier.app.data.BoardSections
import com.youtubenotifier.app.data.CatalogLogic
import com.youtubenotifier.app.data.CatalogRepository
import com.youtubenotifier.app.data.CategoryFilter
import com.youtubenotifier.app.data.SortOrder
import com.youtubenotifier.app.data.SourceConfig
import com.youtubenotifier.app.data.StreamCatalog
import com.youtubenotifier.app.widget.StreamBoardWidgetProvider
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class BoardUiState(
    val catalog: StreamCatalog? = null,
    val sections: BoardSections = BoardSections(
        live = emptyList(),
        weekGroups = emptyList(),
        tbdUpcoming = emptyList(),
        missed = emptyList(),
        vcrCount = 0,
    ),
    val filter: CategoryFilter = CategoryFilter.ALL,
    val sortOrder: SortOrder = SortOrder.RECENT,
    val unwatchedOnly: Boolean = false,
    val favoritesOnly: Boolean = false,
    val searchQuery: String = "",
    val watchedIds: Set<String> = emptySet(),
    val favoriteIds: Set<String> = emptySet(),
    val sourceConfig: SourceConfig = SourceConfig(),
    val isLoading: Boolean = false,
    val isCrawling: Boolean = false,
    val crawlStatusText: String? = null,
    val errorMessage: String? = null,
    val statusMessage: String? = null,
)

class BoardViewModel(application: Application) : AndroidViewModel(application) {
    private val prefs = AppPreferences(application)
    private val repository = CatalogRepository()

    private val _uiState = MutableStateFlow(BoardUiState())
    val uiState: StateFlow<BoardUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            runCatching { prefs.migratePlaintextTokenIfNeeded() }
            val cached = prefs.cachedCatalogFlow.first()
            if (!cached.isNullOrBlank()) {
                runCatching { repository.decodeCatalog(cached) }
                    .onSuccess { decoded ->
                        updateStateAndRebuild { it.copy(catalog = decoded) }
                    }
            }
        }

        viewModelScope.launch {
            prefs.watchedIdsFlow.collect { ids ->
                updateStateAndRebuild { it.copy(watchedIds = ids.toSet()) }
            }
        }

        viewModelScope.launch {
            prefs.favoriteIdsFlow.collect { ids ->
                updateStateAndRebuild { it.copy(favoriteIds = ids.toSet()) }
            }
        }

        viewModelScope.launch {
            var initialized = false
            prefs.sourceConfigFlow.collect { config ->
                _uiState.update { it.copy(sourceConfig = config) }
                if (!initialized) {
                    initialized = true
                    if (config.isConfigured()) {
                        refresh()
                    }
                }
            }
        }
    }

    fun selectFilter(filter: CategoryFilter) {
        updateStateAndRebuild { state ->
            val nextSort = if (filter == CategoryFilter.VCR_STORY) {
                SortOrder.VIEWS
            } else {
                state.sortOrder
            }
            state.copy(filter = filter, sortOrder = nextSort)
        }
    }

    fun selectSort(sortOrder: SortOrder) {
        updateStateAndRebuild { it.copy(sortOrder = sortOrder) }
    }

    fun toggleUnwatchedOnly() {
        updateStateAndRebuild { it.copy(unwatchedOnly = !it.unwatchedOnly) }
    }

    fun toggleFavoritesOnly() {
        updateStateAndRebuild { it.copy(favoritesOnly = !it.favoritesOnly) }
    }

    fun updateSearchQuery(query: String) {
        updateStateAndRebuild { it.copy(searchQuery = query) }
    }

    fun toggleWatched(videoId: String) {
        viewModelScope.launch {
            prefs.toggleWatched(videoId)
            StreamBoardWidgetProvider.requestUpdate(getApplication())
        }
    }

    fun toggleFavorite(videoId: String) {
        viewModelScope.launch {
            prefs.toggleFavorite(videoId)
        }
    }

    fun saveSourceConfig(config: SourceConfig) {
        viewModelScope.launch {
            prefs.saveSourceConfig(config)
            _uiState.update { it.copy(sourceConfig = config, errorMessage = null) }
            if (config.isConfigured()) {
                refresh()
            }
        }
    }

    fun clearStatusMessage() {
        _uiState.update { it.copy(statusMessage = null) }
    }

    fun triggerYouTubeCrawl() {
        val config = _uiState.value.sourceConfig
        if (_uiState.value.isCrawling) return
        if (!config.canTriggerCrawl()) {
            _uiState.update {
                it.copy(
                    statusMessage = "設定（⚙）で GitHub トークン（Actions: Read & write）を入力すると即時巡回できます。"
                )
            }
            return
        }

        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    isCrawling = true,
                    crawlStatusText = "YouTube 巡回をリクエスト中…",
                    errorMessage = null,
                )
            }

            val prevRunId = runCatching { repository.fetchLatestCrawlRun(config)?.id }.getOrNull()

            val dispatchResult = runCatching { repository.triggerCrawlWorkflow(config) }
            if (dispatchResult.isFailure) {
                _uiState.update {
                    it.copy(
                        isCrawling = false,
                        crawlStatusText = null,
                        errorMessage = "巡回リクエスト失敗: ${dispatchResult.exceptionOrNull()?.message ?: "エラー"}",
                    )
                }
                return@launch
            }

            _uiState.update {
                it.copy(
                    crawlStatusText = "YouTube 巡回を実行中（完了を待っています…）",
                    statusMessage = "GitHub Actions で YouTube 巡回を開始しました！完了後に自動更新します。",
                )
            }

            // 最大約2分半ポーリングして完了を待つ
            var completedSuccess = false
            var completedFailure: String? = null
            for (attempt in 1..30) {
                delay(5_000L)
                val latest = runCatching { repository.fetchLatestCrawlRun(config) }.getOrNull()
                if (latest != null && latest.id != prevRunId) {
                    if (latest.status == "completed") {
                        if (latest.conclusion == "success") {
                            completedSuccess = true
                        } else {
                            completedFailure = latest.conclusion ?: "failed"
                        }
                        break
                    } else {
                        _uiState.update {
                            it.copy(crawlStatusText = "YouTube 巡回中（${latest.status} / ${attempt * 5}秒）…")
                        }
                    }
                }
            }

            if (completedFailure != null) {
                _uiState.update {
                    it.copy(
                        isCrawling = false,
                        crawlStatusText = null,
                        errorMessage = "YouTube 巡回が失敗しました（$completedFailure）",
                    )
                }
                return@launch
            }

            // 完了直後は GitHub Pages より速い raw.githubusercontent.com から即時取得を試みる
            _uiState.update { it.copy(crawlStatusText = "最新データを読み込み中…") }
            val fetchRes = runCatching {
                if (config.mode == com.youtubenotifier.app.data.SourceMode.DIRECT_URL) {
                    repository.fetchRawGitHubCatalog(config)
                } else {
                    repository.fetchCatalog(config)
                }
            }.recoverCatching {
                repository.fetchCatalog(config)
            }

            fetchRes.onSuccess { (catalog, rawJson) ->
                prefs.saveCachedCatalog(rawJson)
                StreamBoardWidgetProvider.requestUpdate(getApplication())
                val updatedLabel = CatalogLogic.formatJstDateTime(catalog.generatedAt)
                updateStateAndRebuild {
                    it.copy(
                        catalog = catalog,
                        isCrawling = false,
                        crawlStatusText = null,
                        errorMessage = null,
                        statusMessage = if (completedSuccess) {
                            "YouTube 巡回完了！最新データ反映済み（$updatedLabel / ${catalog.items.size}件）"
                        } else {
                            "巡回を確認し最新データを読み込みました（$updatedLabel / ${catalog.items.size}件）"
                        },
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isCrawling = false,
                        crawlStatusText = null,
                        errorMessage = "巡回後の再読込に失敗: ${err.message ?: "ネットワークエラー"}",
                    )
                }
            }
        }
    }

    fun refresh(userInitiated: Boolean = false) {
        val config = _uiState.value.sourceConfig
        if (!config.isConfigured()) {
            _uiState.update {
                it.copy(
                    isLoading = false,
                    errorMessage = "右上の設定アイコンからデータ取得元（GitHubトークンまたはURL）を設定してください。"
                )
            }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, errorMessage = null) }
            runCatching {
                repository.fetchCatalog(config)
            }.onSuccess { (catalog, rawJson) ->
                prefs.saveCachedCatalog(rawJson)
                StreamBoardWidgetProvider.requestUpdate(getApplication())
                val updatedLabel = CatalogLogic.formatJstDateTime(catalog.generatedAt)
                updateStateAndRebuild {
                    it.copy(
                        catalog = catalog,
                        isLoading = false,
                        errorMessage = null,
                        statusMessage = if (userInitiated) {
                            "最新データを確認しました（巡回: $updatedLabel / ${catalog.items.size}件）"
                        } else {
                            null
                        },
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        errorMessage = "読み込み失敗: ${err.message ?: "ネットワークエラー"}",
                    )
                }
            }
        }
    }

    private fun updateStateAndRebuild(transform: (BoardUiState) -> BoardUiState) {
        _uiState.update { current ->
            val next = transform(current)
            val sections = CatalogLogic.buildSections(
                catalog = next.catalog,
                filter = next.filter,
                sortOrder = next.sortOrder,
                unwatchedOnly = next.unwatchedOnly,
                watchedIds = next.watchedIds,
                searchQuery = next.searchQuery,
                favoritesOnly = next.favoritesOnly,
                favoriteIds = next.favoriteIds,
            )
            next.copy(sections = sections)
        }
    }
}
