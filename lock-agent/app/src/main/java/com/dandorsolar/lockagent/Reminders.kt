package com.dandorsolar.lockagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale

/**
 * Payment reminders shown by the phone itself (free, no SMS): the day before a
 * weekly/monthly payment, on the morning it is due, and once a day while it is
 * late (before the phone locks). Tapping opens the app's Pay screen. Only
 * between 7am and 8pm. Checked on every sync (about every 15 minutes).
 */
object Reminders {
    private const val CHANNEL = "dd_reminders"
    private const val NOTIF_ID = 4301

    fun check(c: Context) {
        if (Prefs.isStaffPhone(c)) return
        if (Prefs.desiredLockState(c) != "unlocked") return // locked: the lock screen has Pay now
        if (!Prefs.payUrl(c).startsWith("https://")) return
        val due = Prefs.nextDueAt(c)
        if (due <= 0L) return
        val now = System.currentTimeMillis()
        val cal = Calendar.getInstance()
        val hour = cal.get(Calendar.HOUR_OF_DAY)
        if (hour < 7 || hour >= 20) return

        val today = dayKey(now)
        val dueDay = dayKey(due)
        val amount = Prefs.amountDue(c)
        val daily = Prefs.frequency(c) == "daily"
        val (key, title, text) = when {
            due < now && Prefs.overdue(c) ->
                Triple("late:$today", "Payment overdue",
                    "Pay GHS $amount now to keep using your phone. Tap to pay by Mobile Money or card.")
            dueDay == today ->
                Triple("day:$due", "Payment due today",
                    "Your payment of GHS $amount is due today. Tap to pay now.")
            !daily && due - now in 1..(30L * 60 * 60 * 1000) && dueDay == dayKey(now + 24L * 60 * 60 * 1000) ->
                Triple("pre:$due", "Payment due tomorrow",
                    "Your payment of GHS $amount is due ${dateText(due)}. Tap to pay now and stay ahead.")
            else -> return
        }
        val sent = Prefs.remindersSent(c)
        if (sent.split('|').contains(key)) return
        show(c, title, text)
        Prefs.setRemindersSent(c, "$sent|$key")
    }

    private fun dayKey(t: Long): String = SimpleDateFormat("yyyyMMdd", Locale.US).format(t)
    fun dateText(t: Long): String = SimpleDateFormat("EEE d MMM", Locale.UK).format(t)

    private fun show(c: Context, title: String, text: String) {
        val mgr = c.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && mgr.getNotificationChannel(CHANNEL) == null) {
            mgr.createNotificationChannel(NotificationChannel(CHANNEL, "Payment reminders", NotificationManager.IMPORTANCE_DEFAULT)
                .apply { description = "Reminds you when a phone payment is due." })
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val open = PendingIntent.getActivity(c, 11,
            Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP), flags)
        val pay = PendingIntent.getActivity(c, 12,
            Intent(c, PayActivity::class.java).putExtra(PayActivity.EXTRA_FROM_APP, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val b = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(c, CHANNEL)
            else @Suppress("DEPRECATION") Notification.Builder(c)
        val n = b.setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .addAction(Notification.Action.Builder(null, "Pay now", pay).build())
            .build()
        runCatching { mgr.notify(NOTIF_ID, n) }
    }
}
