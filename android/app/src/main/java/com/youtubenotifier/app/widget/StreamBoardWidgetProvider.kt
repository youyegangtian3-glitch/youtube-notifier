package com.youtubenotifier.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import com.youtubenotifier.app.MainActivity
import com.youtubenotifier.app.R
import com.youtubenotifier.app.data.AppPreferences
import com.youtubenotifier.app.data.CatalogLogic
import com.youtubenotifier.app.data.CatalogRepository
import com.youtubenotifier.app.data.StreamCatalog
import com.youtubenotifier.app.data.StreamItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.util.Locale

class StreamBoardWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        updateWidgetsAsync(context, appWidgetManager, appWidgetIds, forceNetwork = true)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_REFRESH) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(
                ComponentName(context, StreamBoardWidgetProvider::class.java)
            )
            if (ids.isNotEmpty()) {
                updateWidgetsAsync(context, manager, ids, forceNetwork = true)
            }
        }
    }

    private fun updateWidgetsAsync(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
        forceNetwork: Boolean,
    ) {
        val pendingResult = goAsync()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        scope.launch {
            try {
                val prefs = AppPreferences(context)
                val repo = CatalogRepository()

                // まずキャッシュがあれば即描画
                var catalog: StreamCatalog? = prefs.cachedCatalogFlow.first()
                    ?.takeIf { it.isNotBlank() }
                    ?.let { runCatching { repo.decodeCatalog(it) }.getOrNull() }

                if (catalog != null) {
                    renderAll(context, appWidgetManager, appWidgetIds, catalog)
                }

                if (forceNetwork) {
                    val config = prefs.sourceConfigFlow.first()
                    if (config.isConfigured()) {
                        runCatching { repo.fetchCatalog(config) }
                            .onSuccess { (fresh, rawJson) ->
                                prefs.saveCachedCatalog(rawJson)
                                catalog = fresh
                            }
                    }
                }

                renderAll(context, appWidgetManager, appWidgetIds, catalog)
            } finally {
                pendingResult.finish()
            }
        }
    }

    private fun renderAll(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
        catalog: StreamCatalog?,
    ) {
        val highlights = CatalogLogic.pickWidgetHighlights(catalog, limit = 4)
        val subtitle = catalog?.generatedAt?.let {
            "更新 ${CatalogLogic.formatJstDateTime(it)} · 配信中/VCR人気"
        } ?: "タップしてアプリを開く"

        for (widgetId in appWidgetIds) {
            val views = buildRemoteViews(context, subtitle, highlights)
            appWidgetManager.updateAppWidget(widgetId, views)
        }
    }

    private fun buildRemoteViews(
        context: Context,
        subtitle: String,
        items: List<StreamItem>,
    ): RemoteViews {
        val views = RemoteViews(context.packageName, R.layout.widget_stream_board)
        views.setTextViewText(R.id.widget_subtitle, subtitle)

        val openAppIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openAppPending = PendingIntent.getActivity(
            context,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        views.setOnClickPendingIntent(R.id.widget_header, openAppPending)

        val refreshIntent = Intent(context, StreamBoardWidgetProvider::class.java).apply {
            action = ACTION_REFRESH
        }
        val refreshPending = PendingIntent.getBroadcast(
            context,
            1,
            refreshIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        views.setOnClickPendingIntent(R.id.widget_refresh_btn, refreshPending)

        val rows = listOf(
            Triple(R.id.widget_row_1, R.id.widget_row_1_title, R.id.widget_row_1_meta),
            Triple(R.id.widget_row_2, R.id.widget_row_2_title, R.id.widget_row_2_meta),
            Triple(R.id.widget_row_3, R.id.widget_row_3_title, R.id.widget_row_3_meta),
            Triple(R.id.widget_row_4, R.id.widget_row_4_title, R.id.widget_row_4_meta),
        )

        if (items.isEmpty()) {
            views.setViewVisibility(R.id.widget_empty, View.VISIBLE)
            rows.forEach { (rowId, _, _) -> views.setViewVisibility(rowId, View.GONE) }
            return views
        }

        views.setViewVisibility(R.id.widget_empty, View.GONE)
        val nf = NumberFormat.getNumberInstance(Locale.JAPAN)

        rows.forEachIndexed { index, (rowId, titleId, metaId) ->
            val item = items.getOrNull(index)
            if (item == null) {
                views.setViewVisibility(rowId, View.GONE)
            } else {
                views.setViewVisibility(rowId, View.VISIBLE)
                val prefix = when {
                    item.streamState == "live" -> "🔴 "
                    item.tabKey == "vcrstory" -> "🎬 "
                    else -> "▶ "
                }
                views.setTextViewText(titleId, "$prefix${item.title}")

                val meta = buildList {
                    add(item.channelName)
                    item.viewers?.let { add("約${nf.format(it)}人") }
                    item.views?.let { add("${nf.format(it)}回") }
                }.joinToString(" · ")
                views.setTextViewText(metaId, meta)

                val safeUrl = CatalogLogic.safeWatchUrl(item.url)
                val rowPending = if (safeUrl != null) {
                    val ytIntent = Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl)).apply {
                        flags = Intent.FLAG_ACTIVITY_NEW_TASK
                    }
                    PendingIntent.getActivity(
                        context,
                        100 + index,
                        ytIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    )
                } else {
                    openAppPending
                }
                views.setOnClickPendingIntent(rowId, rowPending)
            }
        }

        return views
    }

    companion object {
        const val ACTION_REFRESH = "com.youtubenotifier.app.widget.ACTION_REFRESH"

        fun requestUpdate(context: Context) {
            val intent = Intent(context, StreamBoardWidgetProvider::class.java).apply {
                action = ACTION_REFRESH
            }
            context.sendBroadcast(intent)
        }
    }
}
