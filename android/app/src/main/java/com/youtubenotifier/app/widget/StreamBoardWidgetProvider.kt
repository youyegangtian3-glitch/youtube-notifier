package com.youtubenotifier.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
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
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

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
        if (!refreshInFlight.compareAndSet(false, true)) return
        val pendingResult = goAsync()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        scope.launch {
            try {
                val prefs = AppPreferences(context)
                val repo = CatalogRepository(widgetHttpClient)
                val watchedIds = prefs.watchedIdsFlow.first().toSet()

                var catalog: StreamCatalog? = prefs.cachedCatalogFlow.first()
                    ?.takeIf { it.isNotBlank() }
                    ?.let { runCatching { repo.decodeCatalog(it) }.getOrNull() }

                var networkFailed = false
                val workCompleted = withTimeoutOrNull(7_500L) {
                    if (forceNetwork) {
                        val config = prefs.sourceConfigFlow.first()
                        if (config.isConfigured()) {
                            runCatching { repo.fetchCatalog(config) }
                                .onSuccess { (fresh, rawJson) ->
                                    prefs.saveCachedCatalog(rawJson)
                                    catalog = fresh
                                }
                                .onFailure {
                                    networkFailed = true
                                }
                        }
                    }

                    val item = CatalogLogic.pickWidgetRecommended(catalog, watchedIds)
                    val thumbBitmap = item?.let { fetchThumbnailBitmap(it) }
                    renderAll(context, appWidgetManager, appWidgetIds, item, thumbBitmap, networkFailed)
                    true
                }

                if (workCompleted == null) {
                    val fallbackItem = CatalogLogic.pickWidgetRecommended(catalog, watchedIds)
                    renderAll(context, appWidgetManager, appWidgetIds, fallbackItem, null, networkFailed = true)
                }
            } finally {
                refreshInFlight.set(false)
                pendingResult.finish()
            }
        }
    }

    private fun fetchThumbnailBitmap(item: StreamItem): Bitmap? {
        val candidates = CatalogLogic.thumbnailCandidates(item).take(2)
        if (candidates.isEmpty()) return null

        for (url in candidates) {
            val bitmap = runCatching {
                val req = Request.Builder()
                    .url(url)
                    .header("User-Agent", "YouTubeStreamBoard-Android/1.4")
                    .build()
                widgetHttpClient.newCall(req).execute().use { res ->
                    if (!res.isSuccessful) return@use null
                    val bytes = res.body?.bytes() ?: return@use null
                    decodeDownsampled(bytes, maxWidth = 360)
                }
            }.getOrNull()
            if (bitmap != null) return bitmap
        }
        return null
    }

    private fun decodeDownsampled(bytes: ByteArray, maxWidth: Int): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        var sampleSize = 1
        while (bounds.outWidth / (sampleSize * 2) >= maxWidth) {
            sampleSize *= 2
        }
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inPreferredConfig = Bitmap.Config.RGB_565
        }
        val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        return scaleForWidget(decoded, maxWidth)
    }

    private fun scaleForWidget(src: Bitmap, maxWidth: Int): Bitmap {
        if (src.width <= maxWidth) return src
        val ratio = maxWidth.toFloat() / src.width.toFloat()
        val targetH = (src.height * ratio).toInt().coerceAtLeast(1)
        val scaled = Bitmap.createScaledBitmap(src, maxWidth, targetH, true)
        if (scaled !== src) src.recycle()
        return scaled
    }

    private fun renderAll(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
        item: StreamItem?,
        thumbBitmap: Bitmap?,
        networkFailed: Boolean,
    ) {
        val stamp = SimpleDateFormat("HH:mm", Locale.JAPAN).format(Date())
        for (widgetId in appWidgetIds) {
            val views = buildRemoteViews(context, item, thumbBitmap, stamp, networkFailed)
            appWidgetManager.updateAppWidget(widgetId, views)
        }
    }

    private fun buildRemoteViews(
        context: Context,
        item: StreamItem?,
        thumbBitmap: Bitmap?,
        updatedStamp: String,
        networkFailed: Boolean,
    ): RemoteViews {
        val views = RemoteViews(context.packageName, R.layout.widget_stream_board)

        val openAppIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openAppPending = PendingIntent.getActivity(
            context,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        views.setOnClickPendingIntent(R.id.widget_badge, openAppPending)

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

        if (item == null) {
            val emptyBadge = if (networkFailed) "⚠ 更新失敗" else "🎬 おすすめ動画 · $updatedStamp"
            views.setTextViewText(R.id.widget_badge, emptyBadge)
            views.setViewVisibility(R.id.widget_empty, View.VISIBLE)
            views.setTextViewText(
                R.id.widget_empty,
                if (networkFailed) "取得に失敗しました（↻で再試行）" else "動画なし（↻で更新）",
            )
            views.setViewVisibility(R.id.widget_card, View.GONE)
            views.setOnClickPendingIntent(R.id.widget_empty, openAppPending)
            return views
        }

        views.setViewVisibility(R.id.widget_empty, View.GONE)
        views.setViewVisibility(R.id.widget_card, View.VISIBLE)

        val baseBadge = when {
            item.streamState == "live" -> "🔴 配信中"
            item.tabKey == "vcrstory" -> "🎬 VCRおすすめ"
            else -> "🎬 おすすめ動画"
        }
        val badgeText = if (networkFailed) "⚠ $baseBadge（キャッシュ）" else "$baseBadge · $updatedStamp"
        views.setTextViewText(R.id.widget_badge, badgeText)
        views.setTextViewText(R.id.widget_item_title, item.title)

        val nf = NumberFormat.getNumberInstance(Locale.JAPAN)
        val relAge = CatalogLogic.extractRelativeAge(item.timeText)
        val meta = buildList {
            add(item.channelName)
            item.views?.let { add("${nf.format(it)}回") }
            item.viewers?.let { add("約${nf.format(it)}人") }
            if (relAge != null) add(relAge)
        }.joinToString(" · ")
        views.setTextViewText(R.id.widget_item_meta, meta)

        if (thumbBitmap != null) {
            views.setImageViewBitmap(R.id.widget_thumb, thumbBitmap)
            views.setViewVisibility(R.id.widget_thumb, View.VISIBLE)
        } else {
            views.setViewVisibility(R.id.widget_thumb, View.GONE)
        }

        val safeUrl = CatalogLogic.safeWatchUrl(item.url)
        val cardPending = if (safeUrl != null) {
            val ytIntent = Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl)).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
            }
            PendingIntent.getActivity(
                context,
                100,
                ytIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        } else {
            openAppPending
        }
        views.setOnClickPendingIntent(R.id.widget_card, cardPending)

        return views
    }

    companion object {
        const val ACTION_REFRESH = "com.youtubenotifier.app.widget.ACTION_REFRESH"
        private val refreshInFlight = AtomicBoolean(false)

        private val widgetHttpClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(3, TimeUnit.SECONDS)
                .readTimeout(3, TimeUnit.SECONDS)
                .callTimeout(4, TimeUnit.SECONDS)
                .build()
        }

        fun requestUpdate(context: Context) {
            val intent = Intent(context, StreamBoardWidgetProvider::class.java).apply {
                action = ACTION_REFRESH
            }
            context.sendBroadcast(intent)
        }
    }
}
