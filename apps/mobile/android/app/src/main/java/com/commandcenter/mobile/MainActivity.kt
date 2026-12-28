package com.commandcenter.mobile

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity
import org.json.JSONObject

class MainActivity : BridgeActivity() {

    companion object {
        private const val OBSIDIAN_COLOR = "#090a0d"
        private const val DEEP_LINK_SCHEME = "commandcenter"
        private const val DEEP_LINK_HOST = "pair"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Register custom native plugins before BridgeActivity initializes the Bridge.
        registerPlugin(SecureHostStorePlugin::class.java)
        registerPlugin(FoldableBridgePlugin::class.java)
        registerPlugin(QrScannerPlugin::class.java)

        super.onCreate(savedInstanceState)

        applyObsidianSystemBars()
        installCleartextGuard()
        forwardPairingDeepLink(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        forwardPairingDeepLink(intent)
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

    private fun forwardPairingDeepLink(intent: Intent?) {
        val uri = intent?.data ?: return
        if (uri.scheme != DEEP_LINK_SCHEME || uri.host != DEEP_LINK_HOST) return
        val rawUrl = uri.toString()
        val payload = JSONObject().put("url", rawUrl).toString()
        val activeBridge = bridge ?: return
        activeBridge.triggerWindowJSEvent("commandcenter:pair", payload)
    }
}
