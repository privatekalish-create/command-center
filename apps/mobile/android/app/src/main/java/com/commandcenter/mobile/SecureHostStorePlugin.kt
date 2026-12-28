package com.commandcenter.mobile

import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject

/**
 * Hardware-backed encrypted host profile & device token storage using
 * Android Keystore (AES256_GCM MasterKey) + EncryptedSharedPreferences.
 */
@CapacitorPlugin(name = "SecureHostStore")
class SecureHostStorePlugin : Plugin() {

    companion object {
        private const val PREFS_NAME = "cc_secure_host_store_v1"
        private const val KEY_PROFILES_JSON = "profiles_json"
        private const val KEY_ACTIVE_HOST_ID = "active_host_id"
    }

    private val prefsLock = Any()
    @Volatile
    private var cachedPrefs: SharedPreferences? = null

    private fun getSecurePrefs(): SharedPreferences {
        cachedPrefs?.let { return it }
        synchronized(prefsLock) {
            cachedPrefs?.let { return it }
            val masterKey = MasterKey.Builder(context)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            val prefs = EncryptedSharedPreferences.create(
                context,
                PREFS_NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
            cachedPrefs = prefs
            return prefs
        }
    }

    @PluginMethod
    fun getProfiles(call: PluginCall) {
        try {
            val json = getSecurePrefs().getString(KEY_PROFILES_JSON, "[]") ?: "[]"
            val ret = JSObject()
            ret.put("profilesJson", json)
            call.resolve(ret)
        } catch (ex: Exception) {
            call.reject("Failed to read encrypted host profiles: ${ex.message}", ex)
        }
    }

    @PluginMethod
    fun saveProfiles(call: PluginCall) {
        val profilesJson = call.getString("profilesJson")
        if (profilesJson == null) {
            call.reject("Missing required 'profilesJson' parameter.")
            return
        }

        // Validate JSON array structure and reject any public http:// URLs before persisting.
        try {
            val arr = JSONArray(profilesJson)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val urls = obj.optJSONArray("urls")
                if (urls != null) {
                    for (j in 0 until urls.length()) {
                        if (urls.isNull(j)) continue
                        val u = urls.optString(j)
                        if (u.isNotBlank()) {
                            val check = PrivateLanCleartextGuard.validateHostUrl(u)
                            if (!check.ok) {
                                call.reject(check.reason ?: "Disallowed host URL: $u")
                                return
                            }
                        }
                    }
                }
                if (!obj.isNull("activeUrl")) {
                    val activeUrl = obj.optString("activeUrl")
                    if (activeUrl.isNotBlank()) {
                        val check = PrivateLanCleartextGuard.validateHostUrl(activeUrl)
                        if (!check.ok) {
                            call.reject(check.reason ?: "Disallowed activeUrl: $activeUrl")
                            return
                        }
                    }
                }
            }
        } catch (ex: Exception) {
            call.reject("Invalid 'profilesJson' payload: ${ex.message}", ex)
            return
        }

        try {
            val ok = getSecurePrefs()
                .edit()
                .putString(KEY_PROFILES_JSON, profilesJson)
                .commit()
            if (ok) {
                call.resolve()
            } else {
                call.reject("Failed to commit encrypted host profiles.")
            }
        } catch (ex: Exception) {
            call.reject("Failed to save encrypted host profiles: ${ex.message}", ex)
        }
    }

    @PluginMethod
    fun getActiveHostId(call: PluginCall) {
        try {
            val id = getSecurePrefs().getString(KEY_ACTIVE_HOST_ID, null)
            val ret = JSObject()
            ret.put("activeHostId", id ?: JSONObject.NULL)
            call.resolve(ret)
        } catch (ex: Exception) {
            call.reject("Failed to read activeHostId: ${ex.message}", ex)
        }
    }

    @PluginMethod
    fun setActiveHostId(call: PluginCall) {
        val activeHostId = call.getString("activeHostId")
        try {
            val editor = getSecurePrefs().edit()
            if (activeHostId.isNullOrBlank()) {
                editor.remove(KEY_ACTIVE_HOST_ID)
            } else {
                editor.putString(KEY_ACTIVE_HOST_ID, activeHostId)
            }
            val ok = editor.commit()
            if (ok) {
                call.resolve()
            } else {
                call.reject("Failed to commit activeHostId.")
            }
        } catch (ex: Exception) {
            call.reject("Failed to save activeHostId: ${ex.message}", ex)
        }
    }

    @PluginMethod
    fun clearAll(call: PluginCall) {
        try {
            val ok = getSecurePrefs().edit().clear().commit()
            if (ok) {
                call.resolve()
            } else {
                call.reject("Failed to clear encrypted host store.")
            }
        } catch (ex: Exception) {
            call.reject("Failed to clear encrypted host store: ${ex.message}", ex)
        }
    }

    @PluginMethod
    fun validateHostUrl(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val result = PrivateLanCleartextGuard.validateHostUrl(url)
        val ret = JSObject()
        ret.put("ok", result.ok)
        if (!result.reason.isNullOrBlank()) {
            ret.put("reason", result.reason)
        }
        call.resolve(ret)
    }
}
