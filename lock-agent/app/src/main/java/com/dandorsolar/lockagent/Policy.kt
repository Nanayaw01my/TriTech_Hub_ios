package com.dandorsolar.lockagent

import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.UserManager
import android.util.Log

/** Thin wrapper over DevicePolicyManager for the Device Owner powers we use. */
object Policy {
    private const val TAG = "DDAgent"

    fun admin(c: Context) = ComponentName(c, LockDeviceAdminReceiver::class.java)
    fun dpm(c: Context) = c.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
    fun isOwner(c: Context): Boolean = dpm(c).isDeviceOwnerApp(c.packageName)

    /** Lock the enforcement posture in place: block the escape routes. */
    fun applyBasePolicies(c: Context) {
        if (!isOwner(c)) { Log.w(TAG, "applyBasePolicies: not device owner"); return }
        val dpm = dpm(c); val admin = admin(c)
        runCatching { dpm.addUserRestriction(admin, UserManager.DISALLOW_FACTORY_RESET) }
        runCatching { dpm.addUserRestriction(admin, UserManager.DISALLOW_ADD_USER) }
        runCatching { dpm.addUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT) }
        runCatching { dpm.addUserRestriction(admin, UserManager.DISALLOW_OUTGOING_BEAM) }
        // Anti clock-tamper: the offline self-lock relies on the phone's clock, so
        // forbid the customer from changing date/time and force automatic
        // network time. Without this they could rewind the clock to dodge a lock.
        runCatching { dpm.addUserRestriction(admin, UserManager.DISALLOW_CONFIG_DATE_TIME) }
        runCatching { @Suppress("DEPRECATION") dpm.setAutoTimeRequired(admin, true) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            runCatching { dpm.setAutoTimeEnabled(admin, true) }
            runCatching { dpm.setAutoTimeZoneEnabled(admin, true) }
        }
        // Let only our app run in lock-task (kiosk) mode — no exit confirmation.
        runCatching { dpm.setLockTaskPackages(admin, arrayOf(c.packageName)) }
        // Silently grant ourselves location (always trace the phone) and phone
        // (so the lock screen's "Call us" button can dial). Device-owner grants
        // the customer cannot revoke.
        runCatching {
            val pkg = c.packageName
            listOf(
                android.Manifest.permission.ACCESS_FINE_LOCATION,
                android.Manifest.permission.ACCESS_COARSE_LOCATION,
                android.Manifest.permission.ACCESS_BACKGROUND_LOCATION,
                android.Manifest.permission.CALL_PHONE,
                // Lets the Device Owner read the IMEI, so you can tell phones apart.
                android.Manifest.permission.READ_PHONE_STATE,
                // Staff phones: the SIM's phone number (SIM change alerts).
                android.Manifest.permission.READ_PHONE_NUMBERS
            ).forEach { perm ->
                dpm.setPermissionGrantState(
                    admin, pkg, perm, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED
                )
            }
        }
        // Android 13+: allow our notifications (lock screen alert, payment reminders).
        if (Build.VERSION.SDK_INT >= 33) {
            runCatching {
                dpm.setPermissionGrantState(admin, c.packageName, android.Manifest.permission.POST_NOTIFICATIONS,
                    DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
            }
        }
        // Once enrolled, close the USB/computer route: no USB debugging, so the
        // phone can't be un-managed with a computer. (Left open until enrolled,
        // because computer enrollment needs it.)
        if (Prefs.enrolled(c)) {
            runCatching { dpm.addUserRestriction(admin, UserManager.DISALLOW_DEBUGGING_FEATURES) }
            runCatching { dpm.setGlobalSetting(admin, android.provider.Settings.Global.ADB_ENABLED, "0") }
        }
        keepLocationOn(c)
        // The app can't be uninstalled, and (Android 11+) the customer can't
        // force-stop it or clear its data from Settings.
        runCatching { dpm.setUninstallBlocked(admin, c.packageName, true) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            runCatching { dpm.setUserControlDisabledPackages(admin, listOf(c.packageName)) }
        }
        // A persistent note on the system lock screen.
        runCatching { dpm.setDeviceOwnerLockScreenInfo(admin, Prefs.businessName(c)) }
    }

    /** While the phone is under a plan: keep Location on and stop the customer
     *  switching it off, so the phone can always be found (lifted on release). */
    fun keepLocationOn(c: Context) {
        if (!isOwner(c)) return
        if (!Prefs.enrolled(c) || Prefs.desiredLockState(c) == "released") return
        val dpm = dpm(c); val admin = admin(c)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            runCatching { dpm.setLocationEnabled(admin, true) }
        }
        runCatching { dpm.addUserRestriction(admin, UserManager.DISALLOW_CONFIG_LOCATION) }
    }

    /** Let the phone / dialer / call-screen apps through lock-task (kiosk) mode,
     *  e.g. for a Mobile Money approval while paying from the lock screen. The
     *  lock screen sets the list back to our app only when it shows again. */
    fun allowPhoneApps(c: Context) {
        if (!isOwner(c)) return
        val pkgs = linkedSetOf(c.packageName)
        val pm = c.packageManager
        listOf(android.content.Intent(android.content.Intent.ACTION_DIAL),
            android.content.Intent(android.content.Intent.ACTION_CALL, android.net.Uri.parse("tel:0"))).forEach { i ->
            runCatching { pm.queryIntentActivities(i, 0).forEach { pkgs.add(it.activityInfo.packageName) } }
        }
        runCatching {
            val tm = c.getSystemService(Context.TELECOM_SERVICE) as android.telecom.TelecomManager
            tm.defaultDialerPackage?.let { pkgs.add(it) }
        }
        pkgs.addAll(listOf(
            "com.android.server.telecom", "com.android.dialer", "com.android.incallui", "com.google.android.dialer",
            "com.samsung.android.dialer", "com.samsung.android.incallui", "com.android.phone",
            "com.android.stk", "com.android.contacts", "com.samsung.android.app.telephonyui"
        ))
        dpm(c).setLockTaskPackages(admin(c), pkgs.toTypedArray())
    }

    fun lockNow(c: Context) = runCatching { dpm(c).lockNow() }

    /** Factory-reset the phone (staff phone remote wipe). Company FRP stays on,
     *  so after the wipe only a company Google account can set it up again. */
    fun wipe(c: Context) {
        if (!isOwner(c)) return
        val dpm = dpm(c)
        runCatching { dpm.clearUserRestriction(admin(c), UserManager.DISALLOW_FACTORY_RESET) }
        runCatching {
            if (Build.VERSION.SDK_INT >= 34) dpm.wipeDevice(0) else dpm.wipeData(0)
        }.onFailure { Log.e(TAG, "wipe failed: ${it.message}") }
    }

    /**
     * Release the phone to the customer: lift every restriction and relinquish
     * Device Owner, so the phone becomes fully theirs (factory reset re-enabled,
     * "managed by your organization" removed). Used on full payoff / manual release.
     */
    fun releaseDevice(c: Context) {
        if (!isOwner(c)) return
        val dpm = dpm(c); val admin = admin(c)
        // Turn off company FRP first, so the customer is never asked for our account.
        runCatching { Frp.clear(c) }
        runCatching { dpm.clearUserRestriction(admin, UserManager.DISALLOW_FACTORY_RESET) }
        runCatching { dpm.clearUserRestriction(admin, UserManager.DISALLOW_ADD_USER) }
        runCatching { dpm.clearUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT) }
        runCatching { dpm.clearUserRestriction(admin, UserManager.DISALLOW_OUTGOING_BEAM) }
        runCatching { dpm.clearUserRestriction(admin, UserManager.DISALLOW_CONFIG_DATE_TIME) }
        runCatching { dpm.clearUserRestriction(admin, UserManager.DISALLOW_DEBUGGING_FEATURES) }
        runCatching { dpm.clearUserRestriction(admin, UserManager.DISALLOW_CONFIG_LOCATION) }
        runCatching { dpm.setUninstallBlocked(admin, c.packageName, false) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            runCatching { dpm.setUserControlDisabledPackages(admin, emptyList()) }
        }
        runCatching { dpm.setDeviceOwnerLockScreenInfo(admin, null) }
        runCatching { dpm.clearUserRestriction(admin, UserManager.DISALLOW_SET_WALLPAPER) }
        runCatching { SalesApp.unprotect(c) }
        runCatching { AppPolicy.lift(c) }
        runCatching { dpm.setLockTaskPackages(admin, arrayOf()) }
        // Relinquish Device Owner last — after this we lose management powers.
        runCatching { @Suppress("DEPRECATION") dpm.clearDeviceOwnerApp(c.packageName) }
            .onFailure { Log.e(TAG, "clearDeviceOwnerApp failed: ${it.message}") }
    }
}
