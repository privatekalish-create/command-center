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
 * Runtime network guard enforcing Tailscale-only connectivity policies for
 * `*.ts.net`, Tailscale CGNAT (`100.64.0.0/10`), and loopback hosts.
 *
 * Paired with res/xml/network_security_config.xml because Android XML does not
 * support IPv4 CIDR ranges in <domain-config>.
 */
object PrivateLanCleartextGuard {

    private const val TAILSCALE_ONLY_REASON =
        "Only Tailscale host URLs (https://*.ts.net or http://100.64.x.x:4040) are allowed."

    data class ValidationResult(
        val ok: Boolean,
        val reason: String? = null
    )

    private val IPV4_REGEX = Regex("""^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$""")

    private fun isLoopbackHost(host: String): Boolean {
        if (host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]") {
            return true
        }
        val match = IPV4_REGEX.matchEntire(host) ?: return false
        val octets = match.groupValues.drop(1).map { it.toIntOrNull() ?: return false }
        if (octets.any { it !in 0..255 }) return false
        return octets[0] == 127                  // 127.0.0.0/8 (loopback)
    }

    private fun isTailscaleCgnatHost(host: String): Boolean {
        val match = IPV4_REGEX.matchEntire(host) ?: return false
        val octets = match.groupValues.drop(1).map { it.toIntOrNull() ?: return false }
        if (octets.any { it !in 0..255 }) return false
        return octets[0] == 100 && octets[1] in 64..127 // 100.64.0.0/10 (RFC 6598 Tailscale/CGNAT)
    }

    private fun isTailscaleHostname(host: String): Boolean {
        return host.endsWith(".ts.net") && host.length > ".ts.net".length
    }

    fun isAllowedCleartextHost(rawHost: String?): Boolean {
        if (rawHost.isNullOrBlank()) return false
        val host = rawHost.trim().lowercase(Locale.US).trimEnd('.')
        return isLoopbackHost(host) || isTailscaleCgnatHost(host)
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
        val host = uri.host?.trim()?.lowercase(Locale.US)?.trimEnd('.')

        if (host.isNullOrBlank()) {
            return ValidationResult(ok = false, reason = "Host URL must include a valid hostname or IP address.")
        }

        return when (scheme) {
            "https" -> {
                if (
                    isTailscaleHostname(host) ||
                    isTailscaleCgnatHost(host) ||
                    isLoopbackHost(host)
                ) {
                    ValidationResult(ok = true)
                } else {
                    ValidationResult(ok = false, reason = TAILSCALE_ONLY_REASON)
                }
            }
            "http" -> {
                if (isTailscaleCgnatHost(host) || isLoopbackHost(host)) {
                    ValidationResult(ok = true)
                } else {
                    ValidationResult(ok = false, reason = TAILSCALE_ONLY_REASON)
                }
            }
            else -> ValidationResult(ok = false, reason = TAILSCALE_ONLY_REASON)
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
