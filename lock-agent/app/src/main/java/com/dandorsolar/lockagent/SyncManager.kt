package com.dandorsolar.lockagent

import android.content.Context
import android.content.Intent
import android.util.Log
import org.json.JSONObject

/**
 * The heart of the agent: talk to the backend, learn the desired lock state,
 * and converge the phone to it. Safe to call repeatedly and from background
 * (worker, FCM, boot). All network happens here — call off the main thread.
 */
object SyncManager {
    private const val TAG = "DDAgent"
    const val ACTION_UNLOCK = "com.dandorsolar.lockagent.UNLOCK"

    /** First-time pairing: trade the enrollment token for a device secret.
     *  Synchronized: setup can trigger it from several places at once (computer
     *  script, sync worker, setup screen). Two parallel requests each got a new
     *  key from the server, and the phone could keep the one the server had
     *  already replaced — after which every check-in was refused. */
    @Synchronized
    fun tryEnroll(c: Context): String {
        if (Prefs.enrolled(c)) return "already"
        val backend = Prefs.backendUrl(c)
        val token = Prefs.enrollmentToken(c)
        if (backend.isEmpty() || token.isEmpty()) return "no_token"

        val deviceId = DeviceInfo.androidId(c)
        val res = Api.enroll(
            backend, token, deviceId, DeviceInfo.imei(c),
            DeviceInfo.androidVersion(), BuildConfig.VERSION_NAME, DeviceInfo.model(),
            Prefs.fcmToken(c).ifEmpty { null }
        )
        val j = res.json
        if (res.ok && j != null && j.optBoolean("success", false)) {
            Prefs.setDeviceId(c, deviceId)
            Prefs.setDeviceSecret(c, j.optString("device_secret"))
            Prefs.setEnrolled(c, true)
            Prefs.setLastSyncOk(c, System.currentTimeMillis())
            Prefs.setDesiredLockState(c, j.optString("desired_lock_state", Prefs.desiredLockState(c)))
            applyServerInfo(c, j)
            Log.i(TAG, "Enrolled successfully")
            return "ok"
        }
        Log.w(TAG, "Enroll failed (code ${res.code})")
        return "failed_${res.code}"
    }

    /** One sync cycle: heartbeat, read desired state, apply it, then enforce the
     *  offline deadline. The deadline check runs even when the network is down —
     *  that is the whole point of the offline failsafe. */
    fun syncBlocking(c: Context) {
        if (!Prefs.enrolled(c)) {
            tryEnroll(c)
            if (!Prefs.enrolled(c)) return
        }
        val backend = Prefs.backendUrl(c)
        val id = Prefs.deviceId(c)
        val secret = Prefs.deviceSecret(c)
        var synced = false
        if (backend.isNotEmpty() && id.isNotEmpty() && secret.isNotEmpty()) {
            // Make sure we have an FCM token to report (best-effort, async).
            if (Fcm.enabled() && Prefs.fcmToken(c).isEmpty()) {
                Fcm.fetchToken { Prefs.setFcmToken(c, it) }
            }
            // Location must be on to get a real position (and stays on under a plan).
            runCatching { Policy.keepLocationOn(c) }
            // A fresh fix, not just the cached one (which can be days old, e.g. the office).
            val fix = runCatching { LocationHelper.fresh(c) }.getOrNull() ?: LocationHelper.lastKnown(c)
            val res = Api.heartbeat(
                backend, id, secret, Prefs.appliedLockState(c), fix,
                Prefs.fcmToken(c).ifEmpty { null }, DeviceInfo.imei(c),
                Prefs.frpStatus(c), Prefs.updateError(c),
                runCatching { DeviceStatus.collect(c) }.getOrNull()
            )
            val j = res.json
            if (res.ok && j != null) {
                synced = true
                runCatching { DeviceStatus.reported(c) }
                // Tamper/shutdown events that couldn't be sent at the time.
                runCatching { DeviceEvents.flush(c) }
                Prefs.setLastSyncOk(c, System.currentTimeMillis()) // dead-man: fed a heartbeat
                applyServerInfo(c, j)
                val desired = j.optString("desired_lock_state", Prefs.desiredLockState(c))
                Prefs.setDesiredLockState(c, desired)
                applyDesired(c, desired)
                // Staff phone: company logo wallpaper (locked). Lifted if not staff.
                if (desired != "released" && desired != "wipe") {
                    if (Prefs.isStaffPhone(c)) runCatching { Branding.apply(c, j.optString("brand_logo_url"), Prefs.unlockContact(c)) }
                    else runCatching { Branding.remove(c) }
                }
                // Company FRP accounts (skipped once released — release clears FRP).
                if (desired != "released" && j.has("frp_accounts")) {
                    val arr = j.optJSONArray("frp_accounts")
                    val ids = (0 until (arr?.length() ?: 0)).mapNotNull { arr?.optString(it)?.takeIf { s -> s.isNotBlank() } }
                    // FRP status changed: check in again shortly so the admin sees it
                    // (this check-in already reported the old status).
                    if (runCatching { Frp.apply(c, ids) }.getOrDefault(false)) App.syncLater(c, 1)
                }
                // Newer app build available? Download + install it in the background.
                runCatching { Updater.offer(c, j) }
                // Payment reminder notifications (due tomorrow / today / overdue).
                runCatching { Reminders.check(c) }
                // Staff phones: install / update the Dan & Dor sales app.
                if (desired != "released" && desired != "wipe") runCatching { SalesApp.offer(c, j) }
                // Staff phones: only allowed apps (or everything back if the rule is off).
                if (desired != "released" && desired != "wipe") runCatching { AppPolicy.apply(c, j) }
            }
        }
        // Offline: keep holding a not-yet-activated phone on the waiting page.
        if (!synced && Prefs.desiredLockState(c) == "pending_activation" &&
            Prefs.appliedLockState(c) != "pending") {
            awaitActivation(c)
        }
        // Offline failsafe — always, regardless of whether the server was reachable.
        enforceDeadline(c)
    }

    /**
     * Lock the phone locally if its stored payment deadline has passed. Needs no
     * internet: the phone enforces the installment schedule on its own clock. The
     * clock itself is held to network time by Device Owner policy (see Policy),
     * so the customer cannot rewind the date to dodge it.
     */
    fun enforceDeadline(c: Context) {
        if (Prefs.desiredLockState(c) == "released") return
        if (Prefs.desiredLockState(c) == "pending_activation") return // already held
        if (Prefs.appliedLockState(c) == "locked") return
        val deadline = Prefs.paidUntil(c)
        if (deadline <= 0L) return // stock / unactivated / released — no enforcement
        val now = System.currentTimeMillis()

        // 1) Offline self-lock: the installment deadline has passed.
        if (now > deadline) {
            Log.i(TAG, "Offline deadline passed — self-locking")
            lock(c)
            return
        }

        // 2) Dead-man switch: the phone (on an active plan) hasn't reached the
        //    server for too long — lock so it can't stay dark to dodge commands.
        val days = Prefs.deadmanDays(c)
        if (days > 0) {
            var last = Prefs.lastSyncOk(c)
            if (last <= 0L) { Prefs.setLastSyncOk(c, now); last = now } // seed, don't lock on first run
            if (now - last > days.toLong() * 24L * 60L * 60L * 1000L) {
                Log.i(TAG, "Dead-man: no check-in for $days days — self-locking")
                lock(c)
            }
        }
    }

    fun applyServerInfo(c: Context, j: JSONObject) {
        Prefs.setPhoneKind(c, if (j.optString("phone_kind") == "staff") "staff" else "stock")
        j.optString("lock_message").takeIf { it.isNotEmpty() }?.let { Prefs.setLockMessage(c, it) }
        Prefs.setUnlockContact(c, j.optString("unlock_contact"))
        j.optString("business_name").takeIf { it.isNotEmpty() }?.let { Prefs.setBusinessName(c, it) }
        if (j.has("paid_until")) {
            Prefs.setPaidUntil(c, j.optLong("paid_until", 0L))
            Deadline.schedule(c) // offline alarm at the new deadline
        }
        if (j.has("deadman_days")) Prefs.setDeadmanDays(c, j.optInt("deadman_days", 7))
        if (j.has("pay_url")) {
            val amt = j.optDouble("amount_due", 0.0)
            Prefs.setPayInfo(c, j.optString("pay_url", ""),
                if (amt > 0) String.format(java.util.Locale.US, "%,.2f", amt) else "")
        }
        if (j.has("next_due_at")) {
            val money = { v: Double -> if (v > 0) String.format(java.util.Locale.US, "%,.2f", v) else "" }
            Prefs.setPlanInfo(c, j.optLong("next_due_at", 0L), money(j.optDouble("installment_amount", 0.0)),
                money(j.optDouble("balance", 0.0)), j.optString("frequency", ""), j.optBoolean("overdue", false))
        }
    }

    /** Make the phone match [desired] ("locked"/"unlocked"/"released"/
     *  "pending_activation"). Idempotent. */
    fun applyDesired(c: Context, desired: String) {
        when (desired) {
            "released" -> release(c)
            "locked" -> lock(c)
            "pending_activation" -> awaitActivation(c)
            "wipe" -> wipe(c)
            // Don't lift a lock while the payment deadline has passed (the
            // server's own overdue check may not have run yet); it lifts once
            // the server sends a new deadline after payment.
            else -> if (deadlinePassed(c)) lock(c) else unlock(c)
        }
    }

    /** The stored payment deadline exists and is in the past. */
    fun deadlinePassed(c: Context): Boolean {
        val d = Prefs.paidUntil(c)
        return d > 0L && System.currentTimeMillis() > d
    }

    /** What the phone should be showing right now, all things considered. */
    fun shouldShowLock(c: Context): Boolean {
        val desired = Prefs.desiredLockState(c)
        if (desired == "released") return false
        val applied = Prefs.appliedLockState(c)
        return desired == "locked" || desired == "pending_activation" ||
            applied == "locked" || applied == "pending"
    }

    /**
     * Hold the phone on the "Awaiting Activation" first page (same kiosk as the
     * lock screen, different wording) until the admin activates the sale. Used
     * for stock phones and sales still under review.
     */
    fun awaitActivation(c: Context) {
        // Never take over the screen during the setup wizard — that could break
        // provisioning. Retry shortly; it applies as soon as setup has finished.
        if (!setupComplete(c)) {
            App.syncLater(c, 2)
            return
        }
        Prefs.setAppliedLockState(c, "pending")
        Policy.applyBasePolicies(c)
        Notifications.showLockFullScreen(c)
        runCatching {
            c.startActivity(
                Intent(c, LockActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            )
        }
    }

    /** True once the device's first-run setup wizard has completed. */
    private fun setupComplete(c: Context): Boolean = runCatching {
        android.provider.Settings.Secure.getInt(c.contentResolver, "user_setup_complete", 1) == 1
    }.getOrDefault(true)

    /** Fully hand the phone to the customer: lift the lock + drop Device Owner. */
    fun release(c: Context) {
        // Done only once Device Owner is really gone — a failed attempt retries
        // on the next sync instead of being marked done.
        if (Prefs.appliedLockState(c) == "released" && !Policy.isOwner(c)) return
        Notifications.clearLock(c)
        c.sendBroadcast(Intent(ACTION_UNLOCK).setPackage(c.packageName))
        ack(c, "released")            // tell the backend first (network still works)
        Policy.releaseDevice(c)       // clears restrictions + relinquishes Device Owner
        if (Policy.isOwner(c)) {
            Prefs.setAppliedLockState(c, "release_pending")
            Log.w(TAG, "Release incomplete — still Device Owner, will retry")
        } else {
            Prefs.setAppliedLockState(c, "released")
            Log.i(TAG, "Device released to customer")
        }
    }

    /** Staff phone reported lost/stolen: erase everything (factory reset).
     *  Only the server's explicit "wipe" order does this. */
    fun wipe(c: Context) {
        if (!Policy.isOwner(c) || !Prefs.isStaffPhone(c)) { lock(c); return }
        ack(c, "wiping") // tell the office first, while the network still works
        Prefs.setAppliedLockState(c, "wiping")
        Log.w(TAG, "Remote wipe ordered by the office")
        Policy.wipe(c)
    }

    fun lock(c: Context) {
        Prefs.setAppliedLockState(c, "locked")
        Policy.applyBasePolicies(c)
        // Bring up the lock screen: a full-screen-intent notification works from
        // the background; a direct start covers the foreground case.
        Notifications.showLockFullScreen(c)
        runCatching {
            c.startActivity(
                Intent(c, LockActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            )
        }
        ack(c, "locked")
    }

    fun unlock(c: Context) {
        val applied = Prefs.appliedLockState(c)
        val wasLocked = applied == "locked" || applied == "pending"
        Prefs.setAppliedLockState(c, "unlocked")
        Notifications.clearLock(c)
        // Tell a showing LockActivity to leave kiosk mode and finish.
        c.sendBroadcast(Intent(ACTION_UNLOCK).setPackage(c.packageName))
        if (wasLocked) ack(c, "unlocked")
    }

    private fun ack(c: Context, state: String) {
        val backend = Prefs.backendUrl(c)
        val id = Prefs.deviceId(c)
        val secret = Prefs.deviceSecret(c)
        if (backend.isNotEmpty() && id.isNotEmpty() && secret.isNotEmpty()) {
            runCatching { Api.ack(backend, id, secret, state) }
        }
    }
}
