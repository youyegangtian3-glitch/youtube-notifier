package com.youtubenotifier.app.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import com.youtubenotifier.app.data.CatalogLogic
import com.youtubenotifier.app.data.CategoryFilter
import com.youtubenotifier.app.data.ChannelStatus
import com.youtubenotifier.app.data.SortOrder
import com.youtubenotifier.app.data.SourceConfig
import com.youtubenotifier.app.data.SourceMode
import com.youtubenotifier.app.data.StreamItem
import java.text.NumberFormat
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BoardScreen(viewModel: BoardViewModel) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    var showSearch by remember { mutableStateOf(false) }
    var showSettings by remember { mutableStateOf(false) }
    var showStatusDialog by remember { mutableStateOf(false) }
    val snackbarHostState = remember { SnackbarHostState() }
    val listState = rememberLazyListState()

    LaunchedEffect(state.statusMessage) {
        val msg = state.statusMessage
        if (!msg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(msg)
            viewModel.clearStatusMessage()
        }
    }

    LaunchedEffect(state.filter, state.sortOrder) {
        listState.scrollToItem(0)
    }

    val openYouTube: (StreamItem) -> Unit = { item ->
        val safeUrl = CatalogLogic.safeWatchUrl(item.url)
        if (safeUrl != null) {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl))
            runCatching { context.startActivity(intent) }
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = "YouTube 配信ボード",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                        )
                        val updatedText = state.crawlStatusText
                            ?: state.catalog?.generatedAt?.let {
                                "最終巡回: ${CatalogLogic.formatJstDateTime(it)} JST"
                            } ?: "未読み込み"
                        Text(
                            text = updatedText,
                            style = MaterialTheme.typography.labelSmall,
                            color = if (state.isCrawling) {
                                MaterialTheme.colorScheme.primary
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                    }
                },
                actions = {
                    IconButton(onClick = {
                        showSearch = !showSearch
                        if (!showSearch) viewModel.updateSearchQuery("")
                    }) {
                        Icon(
                            imageVector = if (showSearch) Icons.Default.Close else Icons.Default.Search,
                            contentDescription = "検索",
                        )
                    }
                    IconButton(onClick = { showStatusDialog = true }) {
                        Icon(Icons.Default.Info, contentDescription = "巡回状況")
                    }
                    IconButton(
                        enabled = !state.isCrawling,
                        onClick = {
                            if (state.sourceConfig.canTriggerCrawl()) {
                                viewModel.triggerYouTubeCrawl()
                            } else {
                                showSettings = true
                            }
                        },
                    ) {
                        Icon(
                            imageVector = Icons.Default.CloudSync,
                            contentDescription = "YouTube 巡回を今すぐ実行",
                            tint = if (state.sourceConfig.canTriggerCrawl()) {
                                MaterialTheme.colorScheme.primary
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                    }
                    IconButton(onClick = { viewModel.refresh(userInitiated = true) }) {
                        Icon(Icons.Default.Refresh, contentDescription = "再読込")
                    }
                    IconButton(onClick = { showSettings = true }) {
                        Icon(Icons.Default.Settings, contentDescription = "設定")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            if (showSearch) {
                OutlinedTextField(
                    value = state.searchQuery,
                    onValueChange = { viewModel.updateSearchQuery(it) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    placeholder = { Text("タイトル・チャンネル名で絞り込み") },
                    singleLine = true,
                    trailingIcon = {
                        if (state.searchQuery.isNotEmpty()) {
                            IconButton(onClick = { viewModel.updateSearchQuery("") }) {
                                Icon(Icons.Default.Close, contentDescription = "クリア")
                            }
                        }
                    },
                )
            }

            // カテゴリチップ
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                CategoryFilter.entries.forEach { category ->
                    val label = if (category == CategoryFilter.VCR_STORY) {
                        "${category.label} (${state.sections.vcrCount})"
                    } else {
                        category.label
                    }
                    FilterChip(
                        selected = state.filter == category,
                        onClick = { viewModel.selectFilter(category) },
                        label = { Text(label) },
                    )
                }
            }

            // 並び替え & 未視聴・お気に入りフィルタ
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                SingleChoiceSegmentedButtonRow {
                    SortOrder.entries.forEachIndexed { index, order ->
                        SegmentedButton(
                            shape = SegmentedButtonDefaults.itemShape(
                                index = index,
                                count = SortOrder.entries.size,
                            ),
                            selected = state.sortOrder == order,
                            onClick = { viewModel.selectSort(order) },
                            label = {
                                Text(
                                    text = order.label,
                                    style = MaterialTheme.typography.labelMedium,
                                )
                            },
                        )
                    }
                }

                FilterChip(
                    selected = state.unwatchedOnly,
                    onClick = { viewModel.toggleUnwatchedOnly() },
                    label = { Text("未視聴のみ") },
                )

                FilterChip(
                    selected = state.favoritesOnly,
                    onClick = { viewModel.toggleFavoritesOnly() },
                    leadingIcon = {
                        Icon(
                            imageVector = if (state.favoritesOnly) Icons.Filled.Star else Icons.Outlined.StarOutline,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                            tint = if (state.favoritesOnly) Color(0xFFF59E0B) else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                    label = { Text("お気に入り (${state.favoriteIds.size})") },
                )
            }

            if (state.isLoading || state.isCrawling) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            } else {
                HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.4f))
            }

            PullToRefreshBox(
                isRefreshing = state.isLoading,
                onRefresh = { viewModel.refresh(userInitiated = true) },
                modifier = Modifier.fillMaxSize(),
            ) {
                val isVcrTab = state.filter == CategoryFilter.VCR_STORY
                val sections = state.sections

                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (!state.sourceConfig.isConfigured()) {
                        item(key = "setup_banner") {
                            SetupBannerCard(onOpenSettings = { showSettings = true })
                        }
                    }

                    state.errorMessage?.let { msg ->
                        item(key = "error_banner") {
                            Surface(
                                color = MaterialTheme.colorScheme.errorContainer,
                                shape = RoundedCornerShape(12.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    text = msg,
                                    color = MaterialTheme.colorScheme.onErrorContainer,
                                    style = MaterialTheme.typography.bodyMedium,
                                    modifier = Modifier.padding(12.dp),
                                )
                            }
                        }
                    }

                    // 配信中（VCR STORYタブで0件なら隠して切り抜きを先頭に表示）
                    if (!isVcrTab || sections.live.isNotEmpty()) {
                        item(key = "header_live") {
                            SectionHeader(title = "配信中", count = sections.live.size)
                        }
                        if (sections.live.isEmpty()) {
                            item(key = "empty_live") {
                                EmptyHint("現在、該当する配信中アイテムはありません。")
                            }
                        } else {
                            items(sections.live, key = { "live_${it.videoId}" }) { item ->
                                StreamCard(
                                    item = item,
                                    isWatched = item.videoId in state.watchedIds,
                                    isFavorite = item.videoId in state.favoriteIds,
                                    showWatchedToggle = false,
                                    onOpen = { openYouTube(item) },
                                    onToggleWatched = { viewModel.toggleWatched(item.videoId) },
                                    onToggleFavorite = { viewModel.toggleFavorite(item.videoId) },
                                )
                            }
                        }
                    }

                    // 週間表（VCR STORYタブで0件なら隠す）
                    val weekCount = sections.weekGroups.sumOf { it.items.size }
                    if (!isVcrTab || weekCount > 0 || sections.tbdUpcoming.isNotEmpty()) {
                        item(key = "header_week") {
                            SectionHeader(title = "週間表（JST 7日間）", count = weekCount)
                        }
                        if (sections.weekGroups.isEmpty()) {
                            item(key = "empty_week") {
                                EmptyHint("今後7日間の配信予定はありません。")
                            }
                        } else {
                            sections.weekGroups.forEach { group ->
                                item(key = "day_${group.dayKey}") {
                                    Text(
                                        text = "${group.label}（${group.items.size}件）",
                                        style = MaterialTheme.typography.titleSmall,
                                        color = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.padding(top = 4.dp),
                                    )
                                }
                                items(group.items, key = { "week_${it.videoId}" }) { item ->
                                    StreamCard(
                                        item = item,
                                        isWatched = item.videoId in state.watchedIds,
                                        isFavorite = item.videoId in state.favoriteIds,
                                        showWatchedToggle = false,
                                        onOpen = { openYouTube(item) },
                                        onToggleWatched = { viewModel.toggleWatched(item.videoId) },
                                        onToggleFavorite = { viewModel.toggleFavorite(item.videoId) },
                                    )
                                }
                            }
                        }

                        if (sections.tbdUpcoming.isNotEmpty()) {
                            item(key = "header_tbd") {
                                Text(
                                    text = "開始時刻未定の予定枠（${sections.tbdUpcoming.size}件）",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            items(sections.tbdUpcoming, key = { "tbd_${it.videoId}" }) { item ->
                                StreamCard(
                                    item = item,
                                    isWatched = item.videoId in state.watchedIds,
                                    isFavorite = item.videoId in state.favoriteIds,
                                    showWatchedToggle = false,
                                    onOpen = { openYouTube(item) },
                                    onToggleWatched = { viewModel.toggleWatched(item.videoId) },
                                    onToggleFavorite = { viewModel.toggleFavorite(item.videoId) },
                                )
                            }
                        }
                    }

                    // 見逃し・新着（VCR STORY切り抜き一覧）
                    item(key = "header_missed") {
                        SectionHeader(
                            title = if (isVcrTab) "VCR STORY 人気切り抜き・動画" else "見逃し・新着（直近7日間）",
                            count = sections.missed.size,
                        )
                    }
                    if (sections.missed.isEmpty()) {
                        item(key = "empty_missed") {
                            EmptyHint("該当する見逃し・新着動画はありません。")
                        }
                    } else {
                        items(sections.missed, key = { "missed_${it.videoId}" }) { item ->
                            StreamCard(
                                item = item,
                                isWatched = item.videoId in state.watchedIds,
                                isFavorite = item.videoId in state.favoriteIds,
                                showWatchedToggle = true,
                                onOpen = { openYouTube(item) },
                                onToggleWatched = { viewModel.toggleWatched(item.videoId) },
                                onToggleFavorite = { viewModel.toggleFavorite(item.videoId) },
                            )
                        }
                    }

                    item(key = "bottom_spacer") {
                        Spacer(modifier = Modifier.height(24.dp))
                    }
                }
            }
        }
    }

    if (showStatusDialog) {
        ChannelStatusDialog(
            statuses = state.catalog?.channelStatuses?.values?.toList().orEmpty(),
            onDismiss = { showStatusDialog = false },
        )
    }

    if (showSettings) {
        SettingsDialog(
            initialConfig = state.sourceConfig,
            onDismiss = { showSettings = false },
            onSave = { newConfig ->
                viewModel.saveSourceConfig(newConfig)
                showSettings = false
            },
        )
    }
}

@Composable
private fun SetupBannerCard(onOpenSettings: () -> Unit) {
    Card(
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant,
        ),
        shape = RoundedCornerShape(14.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "初回セットアップ",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = "youtube-notifier が Private リポジトリのため、読み取り専用の GitHub トークン（または streams.json のURL）を一度設定すると自動取得できます。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Button(onClick = onOpenSettings) {
                Text("データ取得元を設定する")
            }
        }
    }
}

@Composable
private fun SectionHeader(title: String, count: Int) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.padding(top = 4.dp),
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
        )
        Surface(
            color = MaterialTheme.colorScheme.surfaceVariant,
            shape = RoundedCornerShape(999.dp),
        ) {
            Text(
                text = count.toString(),
                style = MaterialTheme.typography.labelMedium,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
            )
        }
    }
}

@Composable
private fun EmptyHint(message: String) {
    Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(vertical = 4.dp),
    )
}

@Composable
private fun StreamCard(
    item: StreamItem,
    isWatched: Boolean,
    isFavorite: Boolean,
    showWatchedToggle: Boolean,
    onOpen: () -> Unit,
    onToggleWatched: () -> Unit,
    onToggleFavorite: () -> Unit,
) {
    val nf = remember { NumberFormat.getNumberInstance(Locale.JAPAN) }
    val thumbCandidates = remember(item.videoId, item.thumbnail) {
        CatalogLogic.thumbnailCandidates(item)
    }
    var thumbIndex by remember(item.videoId, item.thumbnail) { mutableStateOf(0) }
    val currentThumbUrl = thumbCandidates.getOrNull(thumbIndex)

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (isWatched) 0.58f else 1f)
            .clickable { onOpen() },
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surface,
        ),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column {
            if (currentThumbUrl != null) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(16f / 9f)
                        .background(MaterialTheme.colorScheme.surfaceVariant),
                ) {
                    AsyncImage(
                        model = currentThumbUrl,
                        contentDescription = item.title,
                        contentScale = ContentScale.Crop,
                        onError = {
                            if (thumbIndex + 1 < thumbCandidates.size) {
                                thumbIndex += 1
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                    if (item.streamState == "live") {
                        BadgeOverlay(
                            text = if (item.stale) "前回確認時は配信中" else "LIVE",
                            bgColor = if (item.stale) Color(0xFFD97706) else Color(0xFFDC2626),
                            modifier = Modifier
                                .align(Alignment.TopStart)
                                .padding(8.dp),
                        )
                    } else if (item.views != null) {
                        BadgeOverlay(
                            text = "${nf.format(item.views)}回視聴",
                            bgColor = Color.Black.copy(alpha = 0.78f),
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .padding(8.dp),
                        )
                    }
                }
            }

            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                // タグ行
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                ) {
                    if (item.tabKey == "vcrstory") {
                        TagPill("VCR STORY", Color(0xFF7C3AED))
                    }
                    if (item.streamState == "upcoming") {
                        val label = item.scheduledStartAt?.let {
                            "予定 ${CatalogLogic.formatJstDateTime(it)}"
                        } ?: "予定（時刻未定）"
                        TagPill(label, Color(0xFF2563EB))
                    }
                    if ("oshi" in item.tags) TagPill("推し", Color(0xFFDB2777))
                    if ("game" in item.tags) TagPill("ゲーム", Color(0xFF059669))
                    if ("discovery" in item.sources) TagPill("推薦", Color(0xFFD97706))
                }

                Text(
                    text = item.title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )

                val relAge = remember(item.timeText) { CatalogLogic.extractRelativeAge(item.timeText) }
                val metaParts = buildList {
                    add(item.channelName)
                    item.viewers?.let { add("約${nf.format(it)}人") }
                    item.views?.let { add("${nf.format(it)}回視聴") }
                    if (relAge != null) {
                        add(relAge)
                    } else if (!item.timeText.isNullOrBlank() && item.streamState != "live" && item.views == null) {
                        add(item.timeText)
                    }
                    item.observedAt?.let { add("確認 ${CatalogLogic.formatJstDateTime(it)}") }
                }
                Text(
                    text = metaParts.joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AssistChip(
                        onClick = onOpen,
                        label = { Text("YouTubeで開く") },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.OpenInNew,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                        },
                    )
                    if (showWatchedToggle) {
                        OutlinedButton(
                            onClick = onToggleWatched,
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        ) {
                            Icon(
                                imageVector = if (isWatched) Icons.Filled.CheckCircle else Icons.Outlined.CheckCircle,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = if (isWatched) "視聴済みを戻す" else "視聴済みにする",
                                style = MaterialTheme.typography.labelMedium,
                            )
                        }
                    }
                    Spacer(modifier = Modifier.weight(1f))
                    IconButton(onClick = onToggleFavorite) {
                        Icon(
                            imageVector = if (isFavorite) Icons.Filled.Star else Icons.Outlined.StarOutline,
                            contentDescription = if (isFavorite) "お気に入り解除" else "お気に入りに追加",
                            tint = if (isFavorite) Color(0xFFF59E0B) else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BadgeOverlay(text: String, bgColor: Color, modifier: Modifier = Modifier) {
    Surface(
        color = bgColor,
        shape = RoundedCornerShape(6.dp),
        modifier = modifier,
    ) {
        Text(
            text = text,
            color = Color.White,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp),
        )
    }
}

@Composable
private fun TagPill(text: String, accentColor: Color) {
    Surface(
        color = accentColor.copy(alpha = 0.16f),
        shape = RoundedCornerShape(6.dp),
    ) {
        Text(
            text = text,
            color = accentColor,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
        )
    }
}

@Composable
private fun ChannelStatusDialog(
    statuses: List<ChannelStatus>,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("チャンネル別の巡回状況") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (statuses.isEmpty()) {
                    Text("巡回履歴がまだありません。")
                } else {
                    statuses.forEach { st ->
                        val ok = st.status == "ok"
                        Column {
                            Text(
                                text = "${st.name}：${if (ok) "正常" else "取得失敗"}",
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = if (ok) {
                                    MaterialTheme.colorScheme.onSurface
                                } else {
                                    MaterialTheme.colorScheme.error
                                },
                            )
                            Text(
                                text = "最終成功: ${CatalogLogic.formatJstDateTime(st.lastSucceededAt)}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("閉じる") }
        },
    )
}

@Composable
private fun SettingsDialog(
    initialConfig: SourceConfig,
    onDismiss: () -> Unit,
    onSave: (SourceConfig) -> Unit,
) {
    var mode by remember { mutableStateOf(initialConfig.mode) }
    var owner by remember { mutableStateOf(initialConfig.githubOwner) }
    var repo by remember { mutableStateOf(initialConfig.githubRepo) }
    var branch by remember { mutableStateOf(initialConfig.githubBranch) }
    var path by remember { mutableStateOf(initialConfig.githubPath) }
    var token by remember { mutableStateOf(initialConfig.githubToken) }
    var directUrl by remember { mutableStateOf(initialConfig.directUrl) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("データ取得元の設定") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = mode == SourceMode.GITHUB_PRIVATE,
                        onClick = { mode = SourceMode.GITHUB_PRIVATE },
                        label = { Text("Private GitHub") },
                    )
                    FilterChip(
                        selected = mode == SourceMode.DIRECT_URL,
                        onClick = { mode = SourceMode.DIRECT_URL },
                        label = { Text("ダイレクトURL") },
                    )
                }

                if (mode == SourceMode.GITHUB_PRIVATE) {
                    Text(
                        text = "GitHub の Fine-grained PAT（対象: youtube-notifier のみ / Permissions: Contents Read-only）を貼り付けてください。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedTextField(
                        value = token,
                        onValueChange = { token = it },
                        label = { Text("GitHub PAT (Contents: Read)") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = owner,
                        onValueChange = { owner = it },
                        label = { Text("Owner") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = repo,
                        onValueChange = { repo = it },
                        label = { Text("Repo") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = branch,
                        onValueChange = { branch = it },
                        label = { Text("Branch") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = path,
                        onValueChange = { path = it },
                        label = { Text("JSON Path") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                } else {
                    Text(
                        text = "GitHub Pages や LAN 上の npm run serve で配信している streams.json のURLを入力します。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedTextField(
                        value = directUrl,
                        onValueChange = { directUrl = it },
                        label = { Text("streams.json URL") },
                        placeholder = { Text("https://.../data/streams.json") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    HorizontalDivider(modifier = Modifier.padding(vertical = 4.dp))
                    Text(
                        text = "アプリから YouTube 巡回（GitHub Actions）を今すぐ手動実行したい場合のみ、Fine-grained PAT（対象: youtube-notifier / 権限: Actions Read and write）を入力してください。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedTextField(
                        value = token,
                        onValueChange = { token = it },
                        label = { Text("YouTube 巡回用 GitHub PAT (任意)") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    onSave(
                        SourceConfig(
                            mode = mode,
                            githubOwner = owner,
                            githubRepo = repo,
                            githubBranch = branch,
                            githubPath = path,
                            githubToken = token,
                            directUrl = directUrl,
                        )
                    )
                },
            ) {
                Text("保存して読込")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("キャンセル") }
        },
    )
}
