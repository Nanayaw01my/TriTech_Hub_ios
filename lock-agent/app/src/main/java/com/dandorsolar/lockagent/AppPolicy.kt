package com.dandorsolar.lockagent

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.UserManager
import android.provider.MediaStore
import android.provider.Telephony
import android.util.Log
import android.view.inputmethod.InputMethodManager
import org.json.JSONObject

/**
 * Staff phones: only allowed apps. Every app with a home-screen icon that is
 * not allowed is hidden (it can't be opened and doesn't show), and installing
 * new apps is blocked. Always kept: our two apps, the home screen, the
 * keyboard, the SIM menu (MoMo), and the apps for the allowed roles
 * (phone, messages, camera, settings, whatsapp, browser) plus extra packages.
 * Lifted completely when the rule is switched off or the phone is released.
 */
object AppPolicy {
    private const val TAG = "DDAgent"
    private val ROLE_PACKAGES = mapOf(
        "phone" to listOf("com.android.dialer", "com.google.android.dialer", "com.samsung.android.dialer", "com.android.contacts",
            "com.google.android.contacts", "com.samsung.android.contacts", "com.android.phone", "com.android.server.telecom", "com.android.incallui"),
        "messages" to listOf("com.android.mms", "com.google.android.apps.messaging", "com.samsung.android.messaging"),
        "camera" to listOf("com.android.camera", "com.android.camera2", "com.google.android.GoogleCamera", "com.sec.android.app.camera"),
        "settings" to listOf("com.android.settings"),
        "whatsapp" to listOf("com.whatsapp", "com.whatsapp.w4b"),
        "browser" to listOf("com.android.chrome", "com.android.browser", "com.sec.android.app.sbrowser"),
    )
    // Never hidden: SIM toolkit (MoMo menus), package installer, system UI.
    private val ALWAYS = listOf("com.android.stk", "com.android.stk2", "com.android.packageinstaller", "com.google.android.packageinstaller",
        "com.android.systemui", "com.android.providers.downloads.ui",
        "com.android.documentsui", "com.google.android.documentsui")

    private fun pkgsFor(c: Context, intent: Intent): List<String> = runCatching {
        c.packageManager.queryIntentActivities(intent, 0).map { it.activityInfo.packageName }
    }.getOrDefault(emptyList())

    /** The package that shows web pages inside apps (on Android 7-9 often Chrome). */
    fun webViewProvider(): String? = if (Build.VERSION.SDK_INT >= 26)
        runCatching { android.webkit.WebView.getCurrentWebViewPackage()?.packageName }.getOrNull() else null

    private val WEBVIEW_PACKAGES = listOf("com.google.android.webview", "com.android.webview", "com.google.android.trichromelibrary")

    private fun allowed(c: Context, roles: Set<String>, extra: List<String>): Set<String> {
        val out = linkedSetOf(c.packageName)
        // Never hide the web viewer: the sales app can't show anything without it.
        out.addAll(WEBVIEW_PACKAGES)
        // No provider found = it's probably hidden already (Chrome): bring it back.
        val wv = webViewProvider()
        if (wv != null) out.add(wv) else out.add("com.android.chrome")
        Prefs.companionPkg(c).takeIf { it.isNotEmpty() }?.let { out.add(it) }
        out.addAll(ALWAYS); out.addAll(extra)
        // Home screen(s) and keyboards: hiding them would break the phone.
        out.addAll(pkgsFor(c, Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)))
        runCatching {
            val imm = c.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            imm.enabledInputMethodList.forEach { out.add(it.packageName) }
        }
        for (r in roles) {
            ROLE_PACKAGES[r]?.let { out.addAll(it) }
            when (r) {
                "phone" -> {
                    out.addAll(pkgsFor(c, Intent(Intent.ACTION_DIAL)))
                    out.addAll(pkgsFor(c, Intent(Intent.ACTION_DIAL, Uri.parse("tel:0"))))
                    runCatching { (c.getSystemService(Context.TELECOM_SERVICE) as android.telecom.TelecomManager).defaultDialerPackage?.let { out.add(it) } }
                }
                "messages" -> {
                    runCatching { Telephony.Sms.getDefaultSmsPackage(c)?.let { out.add(it) } }
                    out.addAll(pkgsFor(c, Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:0"))))
                }
                "camera" -> {
                    out.addAll(pkgsFor(c, Intent(MediaStore.ACTION_IMAGE_CAPTURE)))
                    out.addAll(pkgsFor(c, Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA)))
                }
                "settings" -> out.addAll(pkgsFor(c, Intent(android.provider.Settings.ACTION_SETTINGS)))
                "browser" -> out.addAll(pkgsFor(c, Intent(Intent.ACTION_VIEW, Uri.parse("https://dandorsolar.site"))))
            }
        }
        return out
    }

    /** Apply the server's rule. Called after each check-in on staff phones. */
    fun apply(c: Context, j: JSONObject?) {
        if (!Policy.isOwner(c) || !Prefs.isStaffPhone(c)) return
        val p = j?.optJSONObject("app_policy")
        if (p == null || !p.optBoolean("restrict", false)) { lift(c); return }
        val roles = mutableSetOf<String>()
        p.optJSONArray("roles")?.let { a -> for (i in 0 until a.length()) roles.add(a.optString(i)) }
        val extra = mutableListOf<String>()
        p.optJSONArray("extra")?.let { a -> for (i in 0 until a.length()) a.optString(i).takeIf { it.isNotBlank() }?.let { extra.add(it) } }

        val dpm = Policy.dpm(c); val admin = Policy.admin(c)
        restrictInstalls(c, true)
        val ok = allowed(c, roles, extra)
        val launchable = pkgsFor(c, Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)).toSet()
        val hidden = Prefs.hiddenApps(c).toMutableSet()
        // Unhide anything now allowed.
        for (pkg in hidden.toList()) if (pkg in ok) {
            runCatching { dpm.setApplicationHidden(admin, pkg, false) }
            hidden.remove(pkg)
        }
        // Hide every app with an icon that isn't allowed.
        for (pkg in launchable) if (pkg !in ok && pkg !in hidden) {
            if (runCatching { dpm.setApplicationHidden(admin, pkg, true) }.getOrDefault(false)) hidden.add(pkg)
        }
        Prefs.setHiddenApps(c, hidden)
        Prefs.setAppsRestricted(c, true)
        // The web viewer is Chrome on this phone and browsing isn't allowed:
        // keep Chrome (the apps need it) but let it open only our own sites.
        val provider = webViewProvider()
        if (provider != null && "browser" !in roles && provider !in WEBVIEW_PACKAGES) limitBrowser(c, provider, true)
        else Prefs.limitedBrowser(c).takeIf { it.isNotEmpty() }?.let { limitBrowser(c, it, false) }
    }

    /** Chrome managed settings: block every site except ours and Paystack (or lift it). */
    private fun limitBrowser(c: Context, pkg: String, on: Boolean) {
        runCatching {
            val b = Bundle()
            if (on) {
                b.putStringArray("URLBlocklist", arrayOf("*"))
                b.putStringArray("URLAllowlist", arrayOf("dandorsolar.site", "paystack.com", "paystack.co", "checkout.paystack.com"))
                b.putInt("IncognitoModeAvailability", 1)
            }
            Policy.dpm(c).setApplicationRestrictions(Policy.admin(c), pkg, b)
        }
        Prefs.setLimitedBrowser(c, if (on) pkg else "")
    }

    /** Back to normal: every hidden app returns, installs allowed again. */
    fun lift(c: Context) {
        if (!Prefs.appsRestricted(c) && Prefs.hiddenApps(c).isEmpty()) return
        if (Policy.isOwner(c)) {
            val dpm = Policy.dpm(c); val admin = Policy.admin(c)
            for (pkg in Prefs.hiddenApps(c)) runCatching { dpm.setApplicationHidden(admin, pkg, false) }
        }
        restrictInstalls(c, false)
        Prefs.limitedBrowser(c).takeIf { it.isNotEmpty() }?.let { limitBrowser(c, it, false) }
        Prefs.setHiddenApps(c, emptySet())
        Prefs.setAppsRestricted(c, false)
    }

    /** Block or allow installing apps (our own installs lift it for a moment). */
    fun restrictInstalls(c: Context, on: Boolean) {
        if (!Policy.isOwner(c)) return
        val dpm = Policy.dpm(c); val admin = Policy.admin(c)
        val keys = mutableListOf(UserManager.DISALLOW_INSTALL_APPS, UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES)
        if (Build.VERSION.SDK_INT >= 29) keys.add("no_install_unknown_sources_globally")
        for (k in keys) runCatching { if (on) dpm.addUserRestriction(admin, k) else dpm.clearUserRestriction(admin, k) }
            .onFailure { Log.w(TAG, "restriction $k: ${it.message}") }
    }

    /** Before our own install (self-update / sales app): allow it. */
    fun beforeOwnInstall(c: Context) = restrictInstalls(c, false)

    /** After our own install: block again if the rule is on. */
    fun afterOwnInstall(c: Context) { if (Prefs.appsRestricted(c)) restrictInstalls(c, true) }

    /** For the check-in report: apps hidden (-1 = rule off). */
    fun hiddenCount(c: Context): Int = if (Prefs.appsRestricted(c)) Prefs.hiddenApps(c).size else -1
}
