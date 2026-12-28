package com.commandcenter.mobile

import android.content.res.Configuration
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo
import androidx.window.layout.WindowMetricsCalculator
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.round

/**
 * Exposes foldable device posture, window size class, and hinge bounds in CSS dp
 * via Jetpack WindowManager.
 */
@CapacitorPlugin(name = "FoldableBridge")
class FoldableBridgePlugin : Plugin() {

    private var collectJob: Job? = null
    @Volatile
    private var latestLayoutInfo: WindowLayoutInfo? = null
    @Volatile
    private var lastSnapshotJson: String? = null

    override fun load() {
        super.load()
        val hostActivity = activity ?: return

        collectJob?.cancel()
        collectJob = hostActivity.lifecycleScope.launch {
            hostActivity.repeatOnLifecycle(Lifecycle.State.STARTED) {
                WindowInfoTracker.getOrCreate(hostActivity)
                    .windowLayoutInfo(hostActivity)
                    .collect { layoutInfo ->
                        latestLayoutInfo = layoutInfo
                        emitIfChanged(buildSnapshot(layoutInfo))
                    }
            }
        }
    }

    override fun handleOnConfigurationChanged(newConfig: Configuration) {
        super.handleOnConfigurationChanged(newConfig)
        emitIfChanged(buildSnapshot(latestLayoutInfo))
    }

    override fun handleOnDestroy() {
        collectJob?.cancel()
        collectJob = null
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getPosture(call: PluginCall) {
        val snapshot = buildSnapshot(latestLayoutInfo)
        call.resolve(snapshot)
    }

    @PluginMethod
    fun consumePendingDeepLink(call: PluginCall) {
        val url = MainActivity.consumePendingPairUrl()
        val ret = JSObject()
        ret.put("url", url ?: JSONObject.NULL)
        call.resolve(ret)
    }

    private fun emitIfChanged(snapshot: JSObject) {
        val serialized = snapshot.toString()
        if (serialized == lastSnapshotJson) return
        lastSnapshotJson = serialized
        notifyListeners("postureChanged", snapshot)
    }

    private fun buildSnapshot(layoutInfo: WindowLayoutInfo?): JSObject {
        val hostActivity = activity
        val density = hostActivity?.resources?.displayMetrics?.density?.takeIf { it > 0f } ?: 1f

        val widthDp = if (hostActivity != null) {
            try {
                val bounds = WindowMetricsCalculator.getOrCreate()
                    .computeCurrentWindowMetrics(hostActivity)
                    .bounds
                bounds.width() / density
            } catch (_: Exception) {
                hostActivity.resources.displayMetrics.widthPixels / density
            }
        } else {
            1280f
        }

        val sizeClass = when {
            widthDp < 600f -> "compact"
            widthDp < 840f -> "medium"
            else -> "expanded"
        }

        val foldingFeature = layoutInfo?.displayFeatures
            ?.filterIsInstance<FoldingFeature>()
            ?.firstOrNull()

        val posture: String
        val hingeRect = JSObject()
        if (foldingFeature != null) {
            val bounds = foldingFeature.bounds
            hingeRect.put("x", roundDp(bounds.left / density))
            hingeRect.put("y", roundDp(bounds.top / density))
            hingeRect.put("width", roundDp(bounds.width() / density))
            hingeRect.put("height", roundDp(bounds.height() / density))

            posture = when {
                foldingFeature.state == FoldingFeature.State.HALF_OPENED &&
                    foldingFeature.orientation == FoldingFeature.Orientation.HORIZONTAL -> "tabletop"
                foldingFeature.state == FoldingFeature.State.HALF_OPENED &&
                    foldingFeature.orientation == FoldingFeature.Orientation.VERTICAL -> "book"
                foldingFeature.orientation == FoldingFeature.Orientation.VERTICAL &&
                    foldingFeature.isSeparating -> "book"
                else -> "flat"
            }
        } else {
            hingeRect.put("x", 0)
            hingeRect.put("y", 0)
            hingeRect.put("width", 0)
            hingeRect.put("height", 0)
            posture = "flat"
        }

        return JSObject().apply {
            put("sizeClass", sizeClass)
            put("posture", posture)
            put("hingeRect", hingeRect)
        }
    }

    private fun roundDp(value: Float): Double {
        return round(value.toDouble() * 10.0) / 10.0
    }
}
