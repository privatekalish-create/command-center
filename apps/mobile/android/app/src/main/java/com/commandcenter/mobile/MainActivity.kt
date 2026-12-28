package com.commandcenter.mobile

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

class MainActivity : BridgeActivity() {

    companion object {
        private const val OBSIDIAN_COLOR = "#090a0d"
        private const val DEEP_LINK_SCHEME = "commandcenter"
        private const val DEEP_LINK_HOST = "pair"

        private val pendingPairUrl = AtomicReference<String?>(null)

        fun consumePendingPairUrl(): String? = pendingPairUrl.getAndSet(null)
    }

    private var isInOnCreate = false

    override fun onCreate(savedInstanceState: Bundle?) {
        // Register custom native plugins before BridgeActivity initializes the Bridge.
        registerPlugin(SecureHostStorePlugin::class.java)
        registerPlugin(FoldableBridgePlugin::class.java)
        registerPlugin(QrScannerPlugin::class.java)

        // BridgeActivity.load() calls onNewIntent(getIntent()) during super.onCreate();
        // suppress premature JS event emission until WebView JS mounts and consumes the buffer.
        isInOnCreate = true
        try {
            super.onCreate(savedInstanceState)
        } finally {
            isInOnCreate = false
        }

        applyObsidianSystemBars()
        installCleartextGuard()
        handlePairingDeepLink(intent, emitJsEvent = false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handlePairingDeepLink(intent, emitJsEvent = !isInOnCreate)
    }

    private fun applyObsidianSystemBars() {
        val bgColor = Color.parseColor(OBSIDIAN_COLOR)
        window.statusBarColor = bgColor
        window.navigationBarColor = bgColor
        val insetsController = WindowInsetsControllerCompat(window, window.decorView)
        insetsController.isAppearanceLightStatusBars = false
        insetsController.isAppearanceLightNavigationBars = false
        bridge?.webView?.setBackgroundColor(bgColor)
    }

    private fun installCleartextGuard() {
        val activeBridge = bridge ?: return
        activeBridge.setWebViewClient(PrivateLanCleartextGuard.createWebViewClient(activeBridge))
    }

    private fun handlePairingDeepLink(intent: Intent?, emitJsEvent: Boolean) {
        val uri = intent?.data ?: return
        if (
            !DEEP_LINK_SCHEME.equals(uri.scheme, ignoreCase = true) ||
            !DEEP_LINK_HOST.equals(uri.host, ignoreCase = true)
        ) {
            return
        }
        val rawUrl = uri.toString()
        if (rawUrl.isBlank()) return
        pendingPairUrl.set(rawUrl)
        if (!emitJsEvent) return
        val activeBridge = bridge ?: return
        val payload = JSONObject().put("url", rawUrl).toString()
        activeBridge.triggerWindowJSEvent("commandcenter:pair", payload)
    }
}
