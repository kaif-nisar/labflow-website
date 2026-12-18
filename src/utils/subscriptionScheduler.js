// utils/subscriptionScheduler.js
import cron from "node-cron";
import { User } from "../models/user.model.js";
import nodemailer from "nodemailer";
import { Tenant } from "../models/tenant.model.js";
import { purgeExpiredCancelledBookings } from "./bookingCancellation.js";
import { initDataRetentionScheduler } from "./dataRetention/scheduler.js";
import {
  runExpiredExternalReportsSweep,
  runExternalReportOrphanSweep,
} from "./externalReports/retention.js";

// Email transporter setup
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});
// Check and deactivate expired subscriptions - runs daily at 12:01 AM
export const scheduleSubscriptionCheck = () => {
  cron.schedule("1 0 * * *", async () => {
    try {
      console.log("Running subscription check...");
      const expiredCount = await Tenant.deactivateExpiredSubscriptions();
      console.log(`Deactivated ${expiredCount} expired subscriptions`);
    } catch (error) {
      console.error("Error in subscription check:", error);
    }
  });
};

// Send expiry warnings - runs daily at 10:00 AM
export const scheduleExpiryWarnings = () => {
  cron.schedule("0 10 * * *", async () => {
    try {
      console.log("Sending expiry warnings...");
      const expiringUsers = await Tenant.getExpiringSubscriptions(5);

      for (const user of expiringUsers) {
        await sendExpiryWarningEmail(user);
      }

      console.log(`Sent expiry warnings to ${expiringUsers.length} users`);
    } catch (error) {
      console.error("Error sending expiry warnings:", error);
    }
  });
};

// Delete cancelled bookings whose restore window has ended (+ all their data) - every hour
let isCancelledPurgeRunning = false;
const runCancelledBookingPurge = async (label) => {
  if (isCancelledPurgeRunning) return;
  isCancelledPurgeRunning = true;
  try {
    const summary = await purgeExpiredCancelledBookings();
    if (summary.purged || summary.failed) {
      console.log(`[Cancelled Purge] ${label}: deleted ${summary.purged} booking(s), ${summary.records} record(s), ${summary.failed} failed`);
    }
  } catch (error) {
    console.error(`[Cancelled Purge] ${label} failed:`, error);
  } finally {
    isCancelledPurgeRunning = false;
  }
};

export const scheduleCancelledBookingPurge = () => {
  cron.schedule("15 * * * *", () => runCancelledBookingPurge("hourly run"));
};

// Send expiry warning email
const sendExpiryWarningEmail = async (user) => {
  try {
    const daysLeft = Math.ceil(
      (user.subscription.endDate - new Date()) / (1000 * 60 * 60 * 24)
    );

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: user.email,
      subject: `Subscription Expiring Soon - ${daysLeft} days left`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #ff6b35;">Subscription Expiring Soon!</h2>
          <p>Dear ${user.fullName},</p>
          <p>Your subscription is expiring in <strong>${daysLeft} days</strong> on ${user.subscription.endDate.toDateString()}.</p>
          
          <div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px; margin: 20px 0;">
            <h3>Current Plan Details:</h3>
            <p><strong>Plan:</strong> ${user.subscription.plan}</p>
            <p><strong>Amount:</strong> ₹${user.subscription.amount}</p>
            <p><strong>Expires on:</strong> ${user.subscription.endDate.toDateString()}</p>
          </div>
          
          ${
            user.commissionWallet > 0
              ? `
          <div style="background-color: #d4edda; padding: 15px; border-radius: 8px; border-left: 4px solid #28a745;">
            <p><strong>Good News!</strong> You have ₹${user.commissionWallet} in your commission wallet that you can use for renewal.</p>
          </div>
          `
              : ""
          }
          
          <div style="text-align: center; margin: 30px 0;">
            <a href="${process.env.FRONTEND_URL}/renew-subscription" 
               style="background-color: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
              Renew Now
            </a>
          </div>
          
          <p style="color: #666; font-size: 14px;">
            If you don't renew your subscription, your account will be deactivated after the expiry date.
          </p>
          
          <hr style="border: none; border-top: 1px solid #eee; margin: 30px 0;">
          <p style="color: #999; font-size: 12px;">
            This is an automated message. Please do not reply to this email.
          </p>
        </div>
      `,
    };

    await transporter.sendMail(mailOptions);

    // Log activity
    await user.logActivity("expiry_warning_sent", {
      daysLeft: daysLeft,
      expiryDate: user.subscription.endDate,
    });
  } catch (error) {
    console.error(`Error sending expiry warning to ${user.email}:`, error);
  }
};

// External report attachments: strict 60-day TTL hourly sweeper + daily orphan sweeper
let isExternalReportTtlRunning = false;
export const scheduleExternalReportRetention = () => {
  cron.schedule("0 * * * *", async () => {
    if (isExternalReportTtlRunning) return;
    isExternalReportTtlRunning = true;
    try {
      await runExpiredExternalReportsSweep();
    } catch (error) {
      console.error("[External Report Sweep] Hourly TTL sweep failed:", error?.message || error);
    } finally {
      isExternalReportTtlRunning = false;
    }
  });

  cron.schedule("15 3 * * *", async () => {
    try {
      await runExternalReportOrphanSweep();
    } catch (error) {
      console.error("[External Report Orphan Sweep] Daily sweep failed:", error?.message || error);
    }
  }, { timezone: "Asia/Kolkata" });
};

// Initialize all schedulers
export const initializeSchedulers = () => {
  scheduleSubscriptionCheck();
  scheduleExpiryWarnings();
  scheduleCancelledBookingPurge();
  scheduleExternalReportRetention();
  // Booking / customization retention: Super Admin -> Data Cleanup (auto mode).
  // The old 3:00 / 3:30 AM jobs deleted customizations and pending bookings
  // without checking documented tests (and left their data behind) - removed.
  initDataRetentionScheduler();
  // catch up on anything that expired while the server was down
  setTimeout(() => runCancelledBookingPurge("startup run"), 60 * 1000);
  setTimeout(() => {
    runExpiredExternalReportsSweep().catch((err) => {
      console.error("[External Report Sweep] Startup run failed:", err?.message || err);
    });
  }, 45 * 1000);
  // Run once on server start
  (async () => {
    try {
      console.log("Initial subscription check on server start...");
      const expiredCount = await Tenant.deactivateExpiredSubscriptions();
      console.log(`Deactivated ${expiredCount} expired subscriptions`);
    } catch (error) {
      console.error("Error in initial subscription check:", error);
    }
  })();
  console.log("Subscription schedulers initialized");
};

// Manual functions for testing
export const manualSubscriptionCheck = async () => {
  try {
    const expiredCount = await Tenant.deactivateExpiredSubscriptions();
    return { success: true, expiredCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
};

export const manualExpiryWarnings = async () => {
  try {
    const expiringUsers = await Tenant.getExpiringSubscriptions(5);

    for (const user of expiringUsers) {
      await sendExpiryWarningEmail(user);
    }

    return { success: true, warningsSent: expiringUsers.length };
  } catch (error) {
    return { success: false, error: error.message };
  }
};
