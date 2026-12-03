package com.dandorsolar.lockagent

import android.content.Context

/** Small persistent store for enrollment + lock state. */
object Prefs {
    private const val FILE = "dd_agent"
    private fun p(c: Context) = c.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun backendUrl(c: Context): String = p(c).getString("backend_url", "") ?: ""
    fun setBackendUrl(c: Context, v: String) = p(c).edit().putString("backend_url", v.trimEnd('/')).apply()

    fun enrollmentToken(c: Context): String = p(c).getString("enrollment_token", "") ?: ""
    fun setEnrollmentToken(c: Context, v: String) = p(c).edit().putString("enrollment_token", v).apply()

    fun deviceId(c: Context): String = p(c).getString("device_id", "") ?: ""
    fun setDeviceId(c: Context, v: String) = p(c).edit().putString("device_id", v).apply()

    fun deviceSecret(c: Context): String = p(c).getString("device_secret", "") ?: ""
    fun setDeviceSecret(c: Context, v: String) = p(c).edit().putString("device_secret", v).apply()

    fun businessName(c: Context): String =
        p(c).getString("business_name", "Dan & Dor Solar Company Ltd.") ?: "Dan & Dor Solar Company Ltd."
    fun setBusinessName(c: Context, v: String) = p(c).edit().putString("business_name", v).apply()

    fun unlockContact(c: Context): String = p(c).getString("unlock_contact", "") ?: ""
    fun setUnlockContact(c: Context, v: String) = p(c).edit().putString("unlock_contact", v).apply()

    // "Pay now" on the lock screen: the customer's Pay-now page and amount due.
    fun payUrl(c: Context): String = p(c).getString("pay_url", "") ?: ""
    fun amountDue(c: Context): String = p(c).getString("amount_due", "") ?: ""
    fun setPayInfo(c: Context, url: String, amount: String) =
        p(c).edit().putString("pay_url", url).putString("amount_due", amount).apply()

    fun lockMessage(c: Context): String = p(c).getString("lock_message", "") ?: ""
    fun setLockMessage(c: Context, v: String) = p(c).edit().putString("lock_message", v).apply()

    fun desiredLockState(c: Context): String = p(c).getString("desired", "unlocked") ?: "unlocked"
    fun setDesiredLockState(c: Context, v: String) = p(c).edit().putString("desired", v).apply()

    /** What the agent has actually applied right now. */
    fun appliedLockState(c: Context): String = p(c).getString("applied", "unlocked") ?: "unlocked"
    fun setAppliedLockState(c: Context, v: String) = p(c).edit().putString("applied", v).apply()

    fun enrolled(c: Context): Boolean = p(c).getBoolean("enrolled", false)
    fun setEnrolled(c: Context, v: Boolean) = p(c).edit().putBoolean("enrolled", v).apply()

    fun fcmToken(c: Context): String = p(c).getString("fcm_token", "") ?: ""
    fun setFcmToken(c: Context, v: String) = p(c).edit().putString("fcm_token", v).apply()

    /**
     * Offline self-lock deadline as epoch millis (0 = none). The phone locks
     * itself once its clock passes this, even with no internet. The server
     * refreshes it on every check-in while the customer is paid up.
     */
    fun paidUntil(c: Context): Long = p(c).getLong("paid_until", 0L)
    fun setPaidUntil(c: Context, v: Long) = p(c).edit().putLong("paid_until", v).apply()

    /** Dead-man switch: epoch millis of the last successful server check-in, and
     *  how many days of silence trigger a self-lock (0 = disabled). */
    fun lastSyncOk(c: Context): Long = p(c).getLong("last_sync_ok", 0L)
    fun setLastSyncOk(c: Context, v: Long) = p(c).edit().putLong("last_sync_ok", v).apply()

    /** When GPS was last asked for a fresh fix (battery: at most hourly). */
    // Tamper/shutdown events not yet delivered (JSON array), sent on the next sync.
    fun pendingEvents(c: Context): String = p(c).getString("pending_events", "[]") ?: "[]"
    fun setPendingEvents(c: Context, v: String) = p(c).edit().putString("pending_events", v).commit()

    fun lastGpsAt(c: Context): Long = p(c).getLong("last_gps_at", 0L)
    fun setLastGpsAt(c: Context, v: Long) = p(c).edit().putLong("last_gps_at", v).apply()

    fun deadmanDays(c: Context): Int = p(c).getInt("deadman_days", 7)
    fun setDeadmanDays(c: Context, v: Int) = p(c).edit().putInt("deadman_days", v).apply()

    /** Factory Reset Protection: the account list last applied + its result. */
    fun frpApplied(c: Context): String = p(c).getString("frp_applied", "") ?: ""
    fun setFrpApplied(c: Context, v: String) = p(c).edit().putString("frp_applied", v).apply()
    fun frpStatus(c: Context): String = p(c).getString("frp_status", "off") ?: "off"
    fun setFrpStatus(c: Context, v: String) = p(c).edit().putString("frp_status", v).apply()

    /** Self-update: the build the server offered, and our last attempt at it. */
    fun updateTargetCode(c: Context): Int = p(c).getInt("upd_code", 0)
    fun updateTargetUrl(c: Context): String = p(c).getString("upd_url", "") ?: ""
    fun updateTargetSha(c: Context): String = p(c).getString("upd_sha", "") ?: ""
    fun setUpdateTarget(c: Context, code: Int, url: String, sha: String) =
        p(c).edit().putInt("upd_code", code).putString("upd_url", url).putString("upd_sha", sha).apply()
    fun updateTriedVersion(c: Context): Int = p(c).getInt("upd_tried_code", 0)
    fun updateTriedAt(c: Context): Long = p(c).getLong("upd_tried_at", 0L)
    fun setUpdateTried(c: Context, code: Int, at: Long) =
        p(c).edit().putInt("upd_tried_code", code).putLong("upd_tried_at", at).apply()
    /** The customer's plan, for the app's Pay screen and payment reminders. */
    fun nextDueAt(c: Context): Long = p(c).getLong("next_due_at", 0L)
    fun installment(c: Context): String = p(c).getString("installment", "") ?: ""
    fun balance(c: Context): String = p(c).getString("balance", "") ?: ""
    fun frequency(c: Context): String = p(c).getString("frequency", "") ?: ""
    fun overdue(c: Context): Boolean = p(c).getBoolean("overdue", false)
    fun setPlanInfo(c: Context, nextDueAt: Long, installment: String, balance: String, frequency: String, overdue: Boolean) =
        p(c).edit().putLong("next_due_at", nextDueAt).putString("installment", installment)
            .putString("balance", balance).putString("frequency", frequency).putBoolean("overdue", overdue).apply()
    /** Reminders already shown (so each one shows once). */
    fun remindersSent(c: Context): String = p(c).getString("reminders_sent", "") ?: ""
    fun setRemindersSent(c: Context, v: String) = p(c).edit().putString("reminders_sent", v.takeLast(400)).apply()

    /** Staff phones: the sales app to install (package, version, download, SHA-256). */
    fun companionPkg(c: Context): String = p(c).getString("cmp_pkg", "") ?: ""
    fun companionCode(c: Context): Long = p(c).getLong("cmp_code", 0L)
    fun companionUrl(c: Context): String = p(c).getString("cmp_url", "") ?: ""
    fun companionSha(c: Context): String = p(c).getString("cmp_sha", "") ?: ""
    fun setCompanion(c: Context, pkg: String, code: Long, url: String, sha: String) =
        p(c).edit().putString("cmp_pkg", pkg).putLong("cmp_code", code).putString("cmp_url", url).putString("cmp_sha", sha).apply()
    fun companionTriedCode(c: Context): Long = p(c).getLong("cmp_tried_code", 0L)
    fun companionTriedAt(c: Context): Long = p(c).getLong("cmp_tried_at", 0L)
    fun setCompanionTried(c: Context, code: Long, at: Long) = p(c).edit().putLong("cmp_tried_code", code).putLong("cmp_tried_at", at).apply()
    fun companionError(c: Context): String = p(c).getString("cmp_err", "") ?: ""
    fun setCompanionError(c: Context, v: String) = p(c).edit().putString("cmp_err", v).apply()

    /** Staff phones: allowed-apps rule on, and the apps we hid (to bring back later). */
    fun appsRestricted(c: Context): Boolean = p(c).getBoolean("apps_restricted", false)
    fun setAppsRestricted(c: Context, v: Boolean) = p(c).edit().putBoolean("apps_restricted", v).apply()
    fun hiddenApps(c: Context): Set<String> = p(c).getStringSet("hidden_apps", emptySet())?.toSet() ?: emptySet()
    fun setHiddenApps(c: Context, v: Set<String>) = p(c).edit().putStringSet("hidden_apps", HashSet(v)).apply()
    /** Server asked for the app list; the list's fingerprint last reported. */
    fun appsWanted(c: Context): Boolean = p(c).getBoolean("apps_wanted", false)
    fun setAppsWanted(c: Context, v: Boolean) = p(c).edit().putBoolean("apps_wanted", v).apply()
    fun appsSentKey(c: Context): String = p(c).getString("apps_sent_key", "") ?: ""
    fun setAppsSentKey(c: Context, v: String) = p(c).edit().putString("apps_sent_key", v).apply()
    fun limitedBrowser(c: Context): String = p(c).getString("limited_browser", "") ?: ""
    fun setLimitedBrowser(c: Context, v: String) = p(c).edit().putString("limited_browser", v).apply()

    /** "stock" (a phone for sale) or "staff" (company phone used by staff). */
    fun phoneKind(c: Context): String = p(c).getString("phone_kind", "stock") ?: "stock"
    fun setPhoneKind(c: Context, v: String) = p(c).edit().putString("phone_kind", v).apply()
    fun isStaffPhone(c: Context): Boolean = phoneKind(c) == "staff"

    /** Company logo wallpaper (staff phones): the logo URL downloaded, and what was last applied. */
    fun brandLogoUrl(c: Context): String = p(c).getString("brand_logo_url", "") ?: ""
    fun setBrandLogoUrl(c: Context, v: String) = p(c).edit().putString("brand_logo_url", v).apply()
    fun brandKey(c: Context): String = p(c).getString("brand_key", "") ?: ""
    fun brandIds(c: Context): String = p(c).getString("brand_ids", "") ?: ""
    fun setBrandApplied(c: Context, key: String, ids: String) =
        p(c).edit().putString("brand_key", key).putString("brand_ids", ids).apply()

    fun updateError(c: Context): String = p(c).getString("upd_error", "") ?: ""
    fun setUpdateError(c: Context, v: String) = p(c).edit().putString("upd_error", v).apply()
}
