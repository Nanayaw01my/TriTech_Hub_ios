const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const Customer = require('../models/Customer');
const InstallmentPlan = require('../models/InstallmentPlan');
const Payment = require('../models/Payment');
const Device = require('../models/Device');
const AuditLog = require('../models/AuditLog');
const { initializePayment, verifyPayment } = require('../utils/paystack');
const agent = require('../utils/androidAgent');
const { recordDeposit } = require('../utils/planActivation');
const { sendPaymentConfirmationEmail } = require('../utils/email');
const { sendPaymentConfirmedSMS, sendPaymentConfirmedWhatsApp, sendPlanCompletedWhatsApp, sendDeviceUnlockedWhatsApp } = require('../utils/sms');
const { sendDeviceUnlockedEmail } = require('../utils/email');
const logger = require('../utils/logger');

/**
 * Helper: Process a successful payment (used by both verify endpoint and webhook).
 * - Creates Payment record
 * - Updates InstallmentPlan (balance, payments_made, next_due_date, status)
 * - Marks schedule item as paid
 * - Unlocks device if plan is completed
 * - Creates audit log
 * - Sends confirmation email
 */
const processSuccessfulPayment = async ({
  paystackData,
  customer,
  plan,
  device,
  paidBy,
  recordedBy,
  notes = '',
  method = 'paystack',
}) => {
  // Amount from Paystack is in kobo — convert back to GHS
  const amountGHS = paystackData.amount / 100;
  const reference = paystackData.reference;

  // Check for duplicate payment (idempotency) — only Paystack has a reference.
  if (reference) {
    // (A voided payment still owns its reference: never record it again.)
    const existingPayment = await Payment.findOne({ paystack_reference: reference }).setOptions({ includeVoided: true });
    if (existingPayment) {
      return { duplicate: true, payment: existingPayment };
    }
  }

  // Create Payment record
  const payment = await Payment.create({
    installment_plan_id: plan._id,
    customer_id: customer._id,
    amount: amountGHS,
    payment_date: new Date(paystackData.paid_at || Date.now()),
    payment_method: method,
    paystack_reference: method === 'paystack' ? reference : undefined,
    paystack_status: method === 'paystack' ? paystackData.status : undefined,
    paid_by: paidBy,
    recorded_by: recordedBy,
    notes,
  });

  // Update installment plan. The money paid decides how far the plan moves:
  // installments covered = everything paid toward the balance so far divided by
  // the installment amount. So GHS 30 on a GHS 10 daily plan covers 3 days, a
  // payment ahead buys that much time, and a part-payment is credited to the
  // balance but doesn't move the due date until it adds up to an installment.
  // Late fees are paid first; the rest goes to the balance.
  const penaltyOwed = Math.max(0, Number(plan.penalty_balance) || 0);
  const penaltyPaid = Math.min(penaltyOwed, amountGHS);
  const newPenaltyBalance = Math.round((penaltyOwed - penaltyPaid) * 100) / 100;
  const newRemainingBalance = Math.max(0, Math.round((plan.remaining_balance - (amountGHS - penaltyPaid)) * 100) / 100);
  const financed = Math.max(0, (plan.total_price || 0) - (plan.down_payment || 0));
  const per = Number(plan.installment_amount) || 0;
  const totalInstallments = plan.total_payments || 0;
  const coveredByMoney = per > 0
    ? Math.floor((financed - newRemainingBalance + 0.01) / per)
    : (plan.payments_made || 0) + 1;
  const newPaymentsMade = Math.min(totalInstallments, Math.max(plan.payments_made || 0, coveredByMoney));
  const isCompleted = newRemainingBalance <= 0.009 || newPaymentsMade >= totalInstallments;

  const addPeriods = (date, n) => {
    const d = new Date(date);
    if (plan.frequency === 'daily') d.setDate(d.getDate() + n);
    else if (plan.frequency === 'weekly') d.setDate(d.getDate() + n * 7);
    else d.setMonth(d.getMonth() + n);
    return d;
  };

  // Mark every installment the money now covers as paid; the next due date is
  // the first one still unpaid.
  const scheduleUpdate = [...(plan.schedule || [])];
  for (let i = 0; i < Math.min(newPaymentsMade, scheduleUpdate.length); i++) {
    if (!scheduleUpdate[i].paid) {
      scheduleUpdate[i].paid = true;
      scheduleUpdate[i].payment_id = payment._id;
    }
  }
  let nextDueDate = plan.next_due_date;
  if (!isCompleted) {
    if (scheduleUpdate[newPaymentsMade]?.due_date) {
      nextDueDate = new Date(scheduleUpdate[newPaymentsMade].due_date);
    } else {
      // No schedule (older plans): move on by the number of installments covered.
      nextDueDate = addPeriods(plan.next_due_date, newPaymentsMade - (plan.payments_made || 0));
    }
  }
  // Caught up = the next due date is in the future. Only then is a locked
  // phone unlocked (otherwise the hourly check would lock it again at once).
  // Late fees must be cleared too before a locked phone is unlocked.
  const caughtUp = isCompleted || (newPenaltyBalance <= 0.009 && new Date(nextDueDate) > new Date());

  const planUpdateData = {
    payments_made: newPaymentsMade,
    remaining_balance: newRemainingBalance,
    penalty_balance: newPenaltyBalance,
    next_due_date: isCompleted ? plan.end_date : nextDueDate,
    // A payment on a sale still awaiting admin activation is recorded, but must
    // NOT activate the plan — only the admin's Activate does that.
    status: isCompleted ? 'completed'
      : (['pending', 'returned', 'approved'].includes(plan.status) ? plan.status
        : (plan.status === 'defaulted' && !caughtUp ? 'defaulted' : 'active')),
    schedule: scheduleUpdate,
  };

  await InstallmentPlan.findByIdAndUpdate(plan._id, planUpdateData);
  // Remember the split (late fees vs balance), so the payment can be undone exactly.
  await Payment.updateOne({ _id: payment._id }, {
    $set: {
      kind: 'installment',
      applied_penalty: penaltyPaid,
      ...(penaltyPaid > 0 ? { notes: `${notes ? `${notes} · ` : ''}Includes GHS ${penaltyPaid.toFixed(2)} late fees` } : {}),
    },
  }).catch(() => {});

  // If plan is completed, unlock the device
  let deviceUnlocked = false;
  if (isCompleted && device) {
    deviceUnlocked = true;
    // Plan fully paid → RELEASE the phone: the agent relinquishes Device Owner
    // so the device becomes 100% the customer's (reset re-enabled).
    try {
      const devDoc = await Device.findById(device._id);
      if (devDoc) {
        devDoc.lock_status = 'unlocked';
        if (devDoc.agent?.enrolled) await agent.releaseDevice(devDoc);
        else await devDoc.save();
      }
    } catch (releaseErr) {
      logger.error('Agent release failed after plan completion for device %s: %s', device._id, releaseErr.message);
      await Device.findByIdAndUpdate(device._id, { lock_status: 'unlocked' });
    }

    // Log plan completion
    await AuditLog.create({
      action: 'installment_completed',
      device_udid: device.agent?.device_id || device.imei || '',
      target_user_id: customer.user_id,
      details: {
        plan_id: plan._id,
        customer_id: customer._id,
        device_id: device._id,
        total_paid: plan.total_price,
      },
    });
  } else if (device && device.lock_status === 'locked' && !isCompleted && caughtUp && !['pending', 'returned', 'approved'].includes(plan.status)) {
    // Unlock the phone after a payment if it was locked for a late payment.
    try {
      const devDoc = await Device.findById(device._id);
      if (devDoc) {
        devDoc.lock_status = 'unlocked';
        // Move the offline deadline forward to the new due date so the phone
        // stays unlocked online AND offline until the next installment lapses.
        if (devDoc.agent?.enrolled) await agent.unlockDevice(devDoc, { paidUntil: agent.computePaidUntil(nextDueDate) });
        else await devDoc.save();
      }
    } catch (unlockErr) {
      logger.error('Agent unlock failed after payment for device %s: %s', device._id, unlockErr.message);
      await Device.findByIdAndUpdate(device._id, { lock_status: 'unlocked' });
    }

    // Reactivate defaulted plan back to active
    await InstallmentPlan.findByIdAndUpdate(plan._id, { status: 'active' });
    deviceUnlocked = true;
  } else if (device && !isCompleted && device.lock_status !== 'locked' && !['pending', 'returned', 'approved'].includes(plan.status)) {
    // On-time payment (phone wasn't locked): just push the offline deadline
    // forward so the self-lock failsafe tracks the next due date.
    try {
      const devDoc = await Device.findById(device._id);
      if (devDoc && devDoc.agent?.enrolled) await agent.setDeadline(devDoc, nextDueDate);
    } catch (dlErr) {
      logger.error('Agent setDeadline failed after payment for device %s: %s', device._id, dlErr.message);
    }
  }

  // Create payment audit log
  await AuditLog.create({
    user_id: recordedBy,
    action: 'payment_made',
    device_udid: device?.udid,
    target_user_id: customer.user_id,
    details: {
      payment_id: payment._id,
      amount: amountGHS,
      reference,
      plan_id: plan._id,
      payments_made: newPaymentsMade,
      remaining_balance: newRemainingBalance,
      is_completed: isCompleted,
      device_unlocked: deviceUnlocked,
    },
  });

  // Send payment confirmation email + SMS
  const deviceModel = device?.model || 'device';
  const paymentsLeft = Math.max(0, plan.total_payments - newPaymentsMade);

  try {
    if (customer.email) {
      await sendPaymentConfirmationEmail(customer.email, customer.full_name, amountGHS, {
        deviceModel,
        remainingBalance: newRemainingBalance,
        paymentsLeft,
        nextDueDate: isCompleted ? null : nextDueDate,
        reference,
      });
    }
  } catch (emailError) {
    logger.error('Payment confirmation email failed:', emailError.message);
  }

  if (customer.phone) {
    // What the customer must pay next, and by when (part payments included).
    let next = {};
    if (!isCompleted) {
      const round = (n) => Math.round(n * 100) / 100;
      const credit = round(Math.max(0, financed - newRemainingBalance - newPaymentsMade * per));
      if (!caughtUp) {
        // Still behind (overdue installments and/or late fees): the amount
        // that unlocks the phone now.
        const { amountDue } = require('../utils/payLink');
        next = {
          overdue: true,
          nextAmount: amountDue({
            ...(plan.toObject ? plan.toObject() : plan),
            remaining_balance: newRemainingBalance, payments_made: newPaymentsMade,
            penalty_balance: newPenaltyBalance, schedule: scheduleUpdate, next_due_date: nextDueDate,
          }),
        };
      } else {
        next = {
          partial: credit > 0,
          nextAmount: round(Math.max(0, Math.min(per, newRemainingBalance) - credit)),
          nextDueDate,
        };
      }
    }
    sendPaymentConfirmedSMS(customer.phone, customer.full_name, amountGHS, {
      deviceModel,
      remainingBalance: newRemainingBalance,
      ...next,
      help: await require('../utils/helpContact').helpContactFor(plan),
    }).catch(e => logger.error('Payment confirmation SMS failed:', e.message));

    sendPaymentConfirmedWhatsApp(customer.phone, customer.full_name, amountGHS, {
      deviceModel,
      remainingBalance: newRemainingBalance,
      reference,
    }).catch(e => logger.error('Payment confirmation WhatsApp failed:', e.message));
  }

  // Special congratulations notifications when plan is fully paid
  if (isCompleted) {
    if (customer.phone) {
      sendPlanCompletedWhatsApp(customer.phone, customer.full_name, deviceModel)
        .catch(e => logger.error('Plan completed WhatsApp failed:', e.message));
    }
    if (customer.email) {
      sendDeviceUnlockedEmail(customer.email, customer.full_name, deviceModel)
        .catch(e => logger.error('Plan completed email failed:', e.message));
    }
  }

  return {
    duplicate: false,
    payment,
    isCompleted,
    deviceUnlocked,
    newRemainingBalance,
    newPaymentsMade,
    nextDueDate: isCompleted ? null : nextDueDate,
    caughtUp,
  };
};

/**
 * POST /api/payment/initialize
 * Initialize a Paystack payment for an installment.
 */
const initializePaymentHandler = async (req, res) => {
  try {
    // Find the customer for the authenticated user
    const customer = await Customer.findOne({ user_id: req.user._id }).lean();

    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer profile not found.' });
    }

    const plan = await InstallmentPlan.findOne({
      customer_id: customer._id,
      status: { $in: ['active', 'defaulted'] },
    })
      .populate({ path: 'device_id', select: 'model' })
      .lean();

    if (!plan) {
      return res.status(404).json({ success: false, message: 'No active installment plan found.' });
    }

    if (plan.remaining_balance <= 0) {
      return res.status(400).json({ success: false, message: 'Installment plan is fully paid.' });
    }

    // Determine amount to pay
    const amountToPay = parseFloat(req.body.amount) || plan.installment_amount;

    if (amountToPay <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid payment amount.' });
    }

    // Generate unique reference
    const reference = `TH-${uuidv4().replace(/-/g, '').substring(0, 16).toUpperCase()}`;
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    const callbackUrl = `${frontendUrl}/payment/verify?reference=${reference}`;

    const paystackResponse = await initializePayment({
      email: req.user.email,
      amount: amountToPay,
      reference,
      callback_url: callbackUrl,
      metadata: {
        customer_id: customer._id.toString(),
        customer_name: customer.full_name,
        account_number: req.user.account_number,
        plan_id: plan._id.toString(),
        device_model: plan.device_id?.model,
        initiated_by: req.user._id.toString(),
        initiated_by_role: req.user.role,
      },
    });

    if (!paystackResponse.status) {
      return res.status(502).json({ success: false, message: 'Paystack initialization failed.' });
    }

    return res.status(200).json({
      success: true,
      message: 'Payment initialized.',
      data: {
        authorization_url: paystackResponse.data.authorization_url,
        access_code: paystackResponse.data.access_code,
        reference,
        amount: amountToPay,
      },
    });
  } catch (error) {
    logger.error('initializePayment error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/payment/verify/:reference
 * Verify a Paystack payment by reference and process it.
 */
const verifyPaymentHandler = async (req, res) => {
  try {
    const { reference } = req.params;

    if (!reference) {
      return res.status(400).json({ success: false, message: 'Payment reference is required.' });
    }

    // Verify with Paystack
    let paystackResponse;
    try {
      paystackResponse = await verifyPayment(reference);
    } catch (verifyErr) {
      // Paystack API timed out or is unreachable — tell frontend to check back later
      const isTimeout = verifyErr.code === 'ECONNABORTED' || verifyErr.code === 'ETIMEDOUT';
      logger.error(`verifyPayment network error (${verifyErr.code}): ${verifyErr.message}`);
      return res.status(504).json({
        success: false,
        payment_pending: true,
        message: isTimeout
          ? 'Paystack verification timed out. Your payment has been sent and will be recorded automatically once confirmed.'
          : 'Could not reach Paystack. Your payment will be recorded via webhook once confirmed.',
      });
    }

    const paystackStatus = paystackResponse.data?.status;

    // MoMo payments can return 'pending' while awaiting mobile approval —
    // treat this as a soft success; the webhook will record it when confirmed.
    if (paystackStatus === 'pending') {
      return res.status(200).json({
        success: true,
        payment_pending: true,
        message: 'Your Mobile Money approval is pending. The payment will be recorded automatically once you approve the prompt on your phone.',
        data: { paystack_status: 'pending', reference },
      });
    }

    if (!paystackResponse.status || paystackStatus !== 'success') {
      return res.status(400).json({
        success: false,
        message: `Payment verification failed. Status: ${paystackStatus || 'unknown'}.`,
        data: { paystack_status: paystackStatus },
      });
    }

    const paystackData = paystackResponse.data;
    const metadata = paystackData.metadata || {};

    // A sale's deposit activates the plan rather than counting as an installment.
    if (metadata.type === 'down_payment') {
      const r = await recordDeposit(paystackData, { recordedBy: req.user._id, ip: req.ip });
      return res.status(r.ok ? 200 : 400).json({ success: r.ok, message: r.message, data: { activated: !!r.activated } });
    }

    // Find customer from metadata or from the logged-in user
    let customer;
    if (metadata.customer_id) {
      customer = await Customer.findById(metadata.customer_id).lean();
    } else {
      customer = await Customer.findOne({ user_id: req.user._id }).lean();
    }

    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }

    // Find the installment plan
    let plan;
    if (metadata.plan_id) {
      plan = await InstallmentPlan.findById(metadata.plan_id).lean();
    } else {
      plan = await InstallmentPlan.findOne({
        customer_id: customer._id,
        status: { $in: ['active', 'defaulted'] },
      }).lean();
    }

    if (!plan) {
      return res.status(404).json({ success: false, message: 'Installment plan not found.' });
    }

    const device = await Device.findById(plan.device_id).lean();

    const paidBy = {
      user_id: req.user._id,
      user_role: req.user.role,
      name: req.user.name,
    };

    const result = await processSuccessfulPayment({
      paystackData,
      customer,
      plan,
      device,
      paidBy,
      recordedBy: req.user._id,
    });

    if (result.duplicate) {
      return res.status(200).json({
        success: true,
        message: 'Payment already processed.',
        data: { payment: result.payment, duplicate: true },
      });
    }

    return res.status(200).json({
      success: true,
      message: result.isCompleted
        ? 'Payment successful. Your installment plan is now complete and your device is unlocked!'
        : 'Payment successful.',
      data: {
        payment: result.payment,
        is_completed: result.isCompleted,
        device_unlocked: result.deviceUnlocked,
        remaining_balance: result.newRemainingBalance,
        payments_made: result.newPaymentsMade,
      },
    });
  } catch (error) {
    logger.error('verifyPayment error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/webhooks/paystack
 * Process Paystack webhook events.
 * Verifies HMAC-SHA512 signature before processing.
 */
const paystackWebhook = async (req, res) => {
  try {
    // Verify webhook signature
    const signature = req.headers['x-paystack-signature'];
    const webhookSecret = process.env.PAYSTACK_WEBHOOK_SECRET || process.env.PAYSTACK_SECRET_KEY;

    if (!signature || !webhookSecret) {
      logger.warn('Paystack webhook: Missing signature or secret');
      return res.status(401).json({ success: false, message: 'Unauthorized.' });
    }
    const hash = crypto
      .createHmac('sha512', webhookSecret)
      .update(JSON.stringify(req.body))
      .digest('hex');
    if (hash !== signature) {
      logger.warn('Paystack webhook: Invalid signature — possible spoofed request');
      return res.status(401).json({ success: false, message: 'Invalid webhook signature.' });
    }

    const event = req.body;
    logger.info(`Paystack webhook received: ${event.event}`);

    // Handle charge.success event
    if (event.event === 'charge.success') {
      const paystackData = event.data;

      // Respond to Paystack quickly (200) then process
      res.status(200).json({ success: true, message: 'Webhook received.' });

      await applyPaystackCharge(paystackData).catch((e) => logger.error('Webhook processing error: %s', e.message));

      return; // Already responded
    }

    // For other event types, acknowledge receipt
    return res.status(200).json({ success: true, message: 'Webhook received.' });
  } catch (error) {
    logger.error('Webhook handler error:', error);
    // Always return 200 to Paystack to prevent retries
    return res.status(200).json({ success: true, message: 'Webhook received.' });
  }
};

/**
 * Record a successful Paystack charge in the system (used by the webhook and
 * by "Record it" in the Paystack check). Idempotent: a charge already recorded
 * is reported as a duplicate. Returns { ok, message }.
 */
async function applyPaystackCharge(paystackData) {
  const metadata = paystackData.metadata || {};
  // Admin's GHS 1 test from the sample Pay-now page — not a customer payment.
  if (metadata.type === 'demo_test') {
    logger.info(`Paystack: sample-page test payment ${paystackData.reference} (GHS ${paystackData.amount / 100}) — not linked to any customer.`);
    return { ok: false, skipped: true, message: 'Sample-page test payment (not a customer payment).' };
  }
  // Solar & other products: their own sale record (no phone, no plan).
  if (metadata.type === 'product_sale') {
    const r = await require('../utils/products').applyPaystack(paystackData);
    logger.info(`Paystack: product sale ${paystackData.reference} — ${r.message}`);
    return { ok: !!r.ok, duplicate: !!r.duplicate, message: r.message };
  }
  // Dan & Dor Tracker subscription (its own records; no phone, no plan).
  if (metadata.type === 'tracker_subscription') {
    const r = await require('../tracker/billing').applyPaystack(paystackData);
    logger.info(`Paystack: tracker subscription ${paystackData.reference} — ${r.message}`);
    return { ok: !!r.ok, duplicate: !!r.duplicate, message: r.message };
  }
  // A sale's DEPOSIT activates the plan instead of counting as an installment.
  if (metadata.type === 'down_payment') {
    const r = await recordDeposit(paystackData);
    logger.info(`Paystack: deposit ${paystackData.reference} — ${r.message}`);
    return { ok: !!r.ok, message: r.message };
  }
  let customer;
  if (metadata.customer_id) {
    customer = await Customer.findById(metadata.customer_id).lean();
  } else {
    const User = require('../models/User');
    const user = await User.findOne({ email: paystackData.customer?.email?.toLowerCase() }).lean();
    if (user) customer = await Customer.findOne({ user_id: user._id }).lean();
  }
  if (!customer) {
    logger.error(`Paystack: customer not found for reference ${paystackData.reference}`);
    return { ok: false, message: 'Customer not found for this payment.' };
  }
  let plan;
  if (metadata.plan_id) plan = await InstallmentPlan.findById(metadata.plan_id).lean();
  else plan = await InstallmentPlan.findOne({ customer_id: customer._id, status: { $in: ['active', 'defaulted'] } }).lean();
  if (!plan) {
    logger.error(`Paystack: plan not found for customer ${customer._id}`);
    return { ok: false, message: 'No plan found for this customer.' };
  }
  const device = await Device.findById(plan.device_id).lean();
  const result = await processSuccessfulPayment({
    paystackData, customer, plan, device,
    paidBy: { user_id: null, user_role: metadata.initiated_by_role || 'customer', name: metadata.customer_name || customer.full_name },
    recordedBy: null,
    notes: 'Processed via Paystack',
  });
  if (result.duplicate) return { ok: true, duplicate: true, message: 'Already recorded.' };
  logger.info(`Paystack: payment processed for ${customer.full_name}. Amount: GHS ${paystackData.amount / 100}. Completed: ${result.isCompleted}`);
  return { ok: true, message: `Recorded GHS ${(paystackData.amount / 100).toLocaleString()} for ${customer.full_name}.` };
}

module.exports = { initializePayment: initializePaymentHandler, verifyPayment: verifyPaymentHandler, paystackWebhook, processSuccessfulPayment, applyPaystackCharge };
