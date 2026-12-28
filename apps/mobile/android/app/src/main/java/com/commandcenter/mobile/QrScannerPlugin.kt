package com.commandcenter.mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * Capacitor plugin launching QrScannerActivity (CameraX + ML Kit) with runtime
 * CAMERA permission handling. Resolves { rawValue, format }.
 */
@CapacitorPlugin(
    name = "QrScanner",
    permissions = [
        Permission(
            strings = [Manifest.permission.CAMERA],
            alias = "camera"
        )
    ]
)
class QrScannerPlugin : Plugin() {

    @PluginMethod
    fun scan(call: PluginCall) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermissionCallback")
            return
        }
        launchScanner(call)
    }

    @PermissionCallback
    private fun cameraPermissionCallback(call: PluginCall) {
        if (getPermissionState("camera") == PermissionState.GRANTED) {
            launchScanner(call)
        } else {
            call.reject("Camera permission is required to scan the host pairing QR code.")
        }
    }

    private fun launchScanner(call: PluginCall) {
        val hostActivity = activity
        if (hostActivity == null) {
            call.reject("Activity unavailable to launch QR scanner.")
            return
        }
        val intent = Intent(hostActivity, QrScannerActivity::class.java)
        startActivityForResult(call, intent, "handleScanResult")
    }

    @ActivityCallback
    private fun handleScanResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return

        when (result.resultCode) {
            Activity.RESULT_OK -> {
                val data = result.data
                val rawValue = data?.getStringExtra(QrScannerActivity.EXTRA_RAW_VALUE)
                val format = data?.getStringExtra(QrScannerActivity.EXTRA_FORMAT) ?: "QR_CODE"
                if (rawValue.isNullOrBlank()) {
                    call.reject("QR scanner returned an empty result.")
                    return
                }
                val ret = JSObject()
                ret.put("rawValue", rawValue)
                ret.put("format", format)
                call.resolve(ret)
            }
            Activity.RESULT_CANCELED -> {
                call.reject("QR scan cancelled.", "CANCELLED")
            }
            else -> {
                val err = result.data?.getStringExtra(QrScannerActivity.EXTRA_ERROR)
                    ?: "QR scanner failed."
                call.reject(err)
            }
        }
    }
}
