package com.commandcenter.mobile

import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import java.io.ByteArrayInputStream
import java.util.Locale

/**
 * Runtime network guard enforcing cleartext HTTP restrictions for private LAN,
 * Tailscale/CGNAT, loopback, and mDNS hosts.
 *
 * Paired with res/xml/network_security_config.xml because Android XML does not
 * support IPv4 CIDR ranges in <domain-config>.
 */
object PrivateLanCleartextGuard {

    data class ValidationResult(
        val ok: Boolean,
        val reason: String? = null
    )

    private val IPV4_REGEX = Regex("""^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$""")

    fun isAllowedCleartextHost(rawHost: String?): Boolean {
        if (rawHost.isNullOrBlank()) return false
        val host = rawHost.trim().lowercase(Locale.US).trimEnd('.')

        if (host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]" || host.endsWith(".local")) {
            return true
        }

        val match = IPV4_REGEX.matchEntire(host) ?: return false
        val octets = match.groupValues.drop(1).map { it.toIntOrNull() ?: return false }
        if (octets.any { it !in 0..255 }) return false

        val a = octets[0]
        val b = octets[1]

        return when {
            a == 10 -> true                      // 10.0.0.0/8 (RFC 1918)
            a == 172 && b in 16..31 -> true      // 172.16.0.0/12 (RFC 1918)
            a == 192 && b == 168 -> true         // 192.168.0.0/16 (RFC 1918)
            a == 100 && b in 64..127 -> true     // 100.64.0.0/10 (RFC 6598 Tailscale/CGNAT)
            a == 127 -> true                     // 127.0.0.0/8 (loopback)
            else -> false
        }
    }

    fun validateHostUrl(rawUrl: String): ValidationResult {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) {
            return ValidationResult(ok = false, reason = "Host URL is required.")
        }

        val uri = try {
            Uri.parse(trimmed)
        } catch (ex: Exception) {
            return ValidationResult(ok = false, reason = "Invalid URL format.")
        }

        val scheme = uri.scheme?.lowercase(Locale.US)
        val host = uri.host?.lowercase(Locale.US)

        if (host.isNullOrBlank()) {
            return ValidationResult(ok = false, reason = "Host URL must include a valid hostname or IP address.")
        }

        return when (scheme) {
            "https" -> ValidationResult(ok = true)
            "http" -> {
                if (isAllowedCleartextHost(host)) {
                    ValidationResult(ok = true)
                } else {
                    ValidationResult(
                        ok = false,
                        reason = "Plain http:// is only allowed for private LAN, Tailscale (100.64.0.0/10), localhost, or *.local hosts. Use https:// for public domains."
                    )
                }
            }
            else -> ValidationResult(
                ok = false,
                reason = "Only http:// (private LAN/Tailscale) and https:// URLs are allowed."
            )
        }
    }

    fun isRequestBlocked(uri: Uri?): Boolean {
        if (uri == null) return false
        val scheme = uri.scheme?.lowercase(Locale.US) ?: return false
        if (scheme != "http") return false
        return !isAllowedCleartextHost(uri.host)
    }

    fun createWebViewClient(bridge: Bridge): BridgeWebViewClient {
        return object : BridgeWebViewClient(bridge) {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val uri = request?.url
                if (isRequestBlocked(uri)) {
                    val body = "Cleartext HTTP blocked by PrivateLanCleartextGuard for host: ${uri?.host ?: "unknown"}"
                    return WebResourceResponse(
                        "text/plain",
                        "UTF-8",
                        403,
                        "Forbidden",
                        mapOf("X-Cleartext-Guard" to "blocked-public-http"),
                        ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
                    )
                }
                if (view == null || request == null) {
                    return null
                }
                return super.shouldInterceptRequest(view, request)
            }
        }
    }
}
