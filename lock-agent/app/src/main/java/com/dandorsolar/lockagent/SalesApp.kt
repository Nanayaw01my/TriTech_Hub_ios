package com.dandorsolar.lockagent

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

/**
 * Staff phones: install the Dan & Dor sales app (the app DSRs log into to sell)
 * silently, keep it up to date, and stop staff from removing it. The server
 * sends { package, version_code, url, sha256 } on every check-in.
 */
object SalesApp {
    private const val TAG = "DDAgent"
    private const val RETRY_MS = 3L * 60L * 60L * 1000L
    private val PERMS = listOf(
        android.Manifest.permission.CAMERA,
        "android.permission.POST_NOTIFICATIONS",
        android.Manifest.permission.ACCESS_FINE_LOCATION,
        android.Manifest.permission.ACCESS_COARSE_LOCATION,
    )

    fun installedCode(c: Context, pkg: String): Long = runCatching {
        val pi = c.packageManager.getPackageInfo(pkg, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pi.longVersionCode else @Suppress("DEPRECATION") pi.versionCode.toLong()
    }.getOrDefault(-1L)

    /** Installed version name for the check-in report ('' = not installed). */
    fun installedVersion(c: Context): String {
        val pkg = Prefs.companionPkg(c).ifEmpty { return "" }
        return runCatching { c.packageManager.getPackageInfo(pkg, 0).versionName ?: "?" }.getOrDefault("")
    }

    /** Called after each check-in. */
    fun offer(c: Context, j: JSONObject) {
        if (!Prefs.isStaffPhone(c) || !Policy.isOwner(c)) return
        val app = j.optJSONObject("companion_app") ?: return
        val pkg = app.optString("package"); val url = app.optString("url"); val sha = app.optString("sha256").lowercase()
        val code = app.optLong("version_code", 0L)
        if (pkg.isEmpty() || url.isEmpty() || sha.length != 64) return
        Prefs.setCompanion(c, pkg, code, url, sha)
        val have = installedCode(c, pkg)
        if (have >= code) { protect(c, pkg); return }
        val now = System.currentTimeMillis()
        if (Prefs.companionTriedCode(c) == code && now - Prefs.companionTriedAt(c) < RETRY_MS) return
        val req = OneTimeWorkRequestBuilder<CompanionWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build()
        WorkManager.getInstance(c).enqueueUniqueWork("dd_companion", ExistingWorkPolicy.KEEP, req)
    }

    /** Can't be uninstalled; camera etc. allowed so selling works straight away. */
    fun protect(c: Context, pkg: String) {
        if (!Policy.isOwner(c)) return
        val dpm = Policy.dpm(c); val admin = Policy.admin(c)
        runCatching { dpm.setUninstallBlocked(admin, pkg, true) }
        for (p in PERMS) runCatching { dpm.setPermissionGrantState(admin, pkg, p, android.app.admin.DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED) }
    }

    /** On release / unenroll: staff may remove it again. */
    fun unprotect(c: Context) {
        val pkg = Prefs.companionPkg(c).ifEmpty { return }
        runCatching { Policy.dpm(c).setUninstallBlocked(Policy.admin(c), pkg, false) }
    }

    fun installBlocking(c: Context) {
        val pkg = Prefs.companionPkg(c); val code = Prefs.companionCode(c)
        val url = Prefs.companionUrl(c); val sha = Prefs.companionSha(c)
        if (pkg.isEmpty() || url.isEmpty() || installedCode(c, pkg) >= code) return
        Prefs.setCompanionTried(c, code, System.currentTimeMillis())
        val file = File(c.cacheDir, "sales-app.apk")
        try {
            if (Updater.download(url, file) != sha) { Prefs.setCompanionError(c, "Download didn't match"); return }
            AppPolicy.beforeOwnInstall(c) // installs may be blocked on this phone
            val installer = c.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(pkg)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            val id = installer.createSession(params)
            installer.openSession(id).use { s ->
                s.openWrite("base.apk", 0, file.length()).use { out -> file.inputStream().use { it.copyTo(out) }; s.fsync(out) }
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                val pi = PendingIntent.getBroadcast(c, 7700 + (id % 100), Intent(c, CompanionStatusReceiver::class.java), flags)
                Log.i(TAG, "Installing sales app v$code")
                s.commit(pi.intentSender)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Sales app install failed: ${e.message}")
            AppPolicy.afterOwnInstall(c)
            Prefs.setCompanionError(c, e.message ?: "install failed")
        } finally {
            runCatching { file.delete() }
        }
    }
}

class CompanionWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        SalesApp.installBlocking(applicationContext)
        Result.success()
    }
}

/** Result of installing the sales app. */
class CompanionStatusReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        AppPolicy.afterOwnInstall(context)
        if (status == PackageInstaller.STATUS_SUCCESS) {
            Prefs.setCompanionError(context, "")
            SalesApp.protect(context, Prefs.companionPkg(context))
            App.syncLater(context, 1) // report the new version
        } else {
            val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""
            Log.w("DDAgent", "Sales app install status $status: $msg")
            Prefs.setCompanionError(context, "status $status ${msg.take(100)}".trim())
        }
    }
}
