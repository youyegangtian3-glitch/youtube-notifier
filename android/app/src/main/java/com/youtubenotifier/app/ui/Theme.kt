package com.youtubenotifier.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val DarkColors = darkColorScheme(
    primary = Color(0xFFFF5A5F),
    onPrimary = Color.White,
    secondary = Color(0xFF818CF8),
    onSecondary = Color.White,
    tertiary = Color(0xFFF59E0B),
    background = Color(0xFF0F111A),
    onBackground = Color(0xFFF3F4F6),
    surface = Color(0xFF171A26),
    onSurface = Color(0xFFF3F4F6),
    surfaceVariant = Color(0xFF232738),
    onSurfaceVariant = Color(0xFFA7B0C6),
    outline = Color(0xFF333952),
)

private val LightColors = lightColorScheme(
    primary = Color(0xFFDC2626),
    onPrimary = Color.White,
    secondary = Color(0xFF4F46E5),
    onSecondary = Color.White,
    tertiary = Color(0xFFD97706),
    background = Color(0xFFF6F7FB),
    onBackground = Color(0xFF111827),
    surface = Color.White,
    onSurface = Color(0xFF111827),
    surfaceVariant = Color(0xFFEAECEF),
    onSurfaceVariant = Color(0xFF4B5563),
    outline = Color(0xFFD1D5DB),
)

@Composable
fun StreamBoardTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        content = content,
    )
}
