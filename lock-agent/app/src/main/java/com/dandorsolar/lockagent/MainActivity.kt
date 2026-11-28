package com.dandorsolar.lockagent

import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * The app's own screen. For a customer with a plan it is the Pay screen: what
 * they owe now, the next due date, and Pay now (Mobile Money or card) — so they
 * can pay before the phone locks. Otherwise a small status screen.
 */
class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        findViewById<Button>(R.id.btnPayNow).setOnClickListener { PayActivity.open(this, fromApp = true) }
        App.syncNow(this)
    }

    override fun onResume() {
        super.onResume()
        render()
        refresh()
    }

    /** Quick check for the latest amount (no location), then show it. */
    private fun refresh() {
        val app = applicationContext
        val backend = Prefs.backendUrl(app); val id = Prefs.deviceId(app); val secret = Prefs.deviceSecret(app)
        if (backend.isEmpty() || id.isEmpty() || secret.isEmpty()) return
        Thread {
            runCatching {
                val r = Api.commands(backend, id, secret)
                val j = r.json
                if (r.ok && j != null) {
                    SyncManager.applyServerInfo(app, j)
                    runOnUiThread { if (!isFinishing) render() }
                }
            }
        }.start()
    }

    private fun render() {
        val status = findViewById<TextView>(R.id.tvStatus)
        val detail = findViewById<TextView>(R.id.tvDetail)
        when {
            !Policy.isOwner(this) -> { status.setText(R.string.status_not_owner); detail.text = "" }
            Prefs.enrolled(this) -> { status.setText(R.string.status_enrolled); detail.text = "Device ID: ${Prefs.deviceId(this)}" }
            else -> { status.setText(R.string.status_not_enrolled); detail.text = "" }
        }

        val card = findViewById<View>(R.id.payCard)
        val canPay = !Prefs.isStaffPhone(this) && Prefs.payUrl(this).startsWith("https://") &&
            Prefs.desiredLockState(this) in listOf("unlocked", "locked")
        card.visibility = if (canPay) View.VISIBLE else View.GONE
        if (!canPay) return

        val due = Prefs.nextDueAt(this)
        val late = Prefs.overdue(this) || (due > 0 && due < System.currentTimeMillis())
        findViewById<TextView>(R.id.tvPayTitle).setText(if (late) R.string.pay_title_late else R.string.pay_title_next)
        val amt = Prefs.amountDue(this)
        findViewById<TextView>(R.id.tvPayAmount).text = if (amt.isNotEmpty()) "GHS $amt" else "—"
        findViewById<TextView>(R.id.tvPayDue).text = when {
            due <= 0 -> ""
            late -> getString(R.string.pay_due_late, Reminders.dateText(due))
            else -> getString(R.string.pay_due_on, Reminders.dateText(due))
        }
        val bal = Prefs.balance(this)
        findViewById<TextView>(R.id.tvPayBalance).text = if (bal.isNotEmpty()) getString(R.string.pay_balance, bal) else ""
        findViewById<Button>(R.id.btnPayNow).text = if (amt.isNotEmpty()) getString(R.string.lock_pay_amount, amt) else getString(R.string.lock_pay_button)
    }
}
