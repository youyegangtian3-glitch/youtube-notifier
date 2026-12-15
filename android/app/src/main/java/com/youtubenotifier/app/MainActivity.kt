package com.youtubenotifier.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.viewmodel.compose.viewModel
import com.youtubenotifier.app.ui.BoardScreen
import com.youtubenotifier.app.ui.BoardViewModel
import com.youtubenotifier.app.ui.StreamBoardTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            StreamBoardTheme {
                val vm: BoardViewModel = viewModel()
                BoardScreen(viewModel = vm)
            }
        }
    }
}
