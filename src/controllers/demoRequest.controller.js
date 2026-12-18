import { DemoRequest } from "../models/demoRequest.model.js";
import { buildTransporter } from "./sendingReport.controller.js";

// POST /api/v1/user/demo-request: public "Book a Free Demo" form.
// Validation mirrors public/assets/js/landing.js so field errors line up.

const PLAN_LABELS = {
    basic: "Basic: ₹299/month + 18% GST",
    pro: "Pro (Franchise): ₹999/month + 18% GST",
    "not-sure": "Not sure yet",
};
const NAME_RE = /^[\p{L}\p{M} .'-]+$/u;
const DUPLICATE_WINDOW_MS = 30 * 60 * 1000;
const MAX_DAYS_AHEAD = 60;

// xss-clean has already HTML-escaped string bodies; undo that so stored text is plain.
const decodeEntities = (value) => String(value ?? "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'").replace(/&#x2F;|&#47;/g, "/").replace(/&amp;/g, "&");
const clean = (value, max) => decodeEntities(value).replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const escapeHtml = (value) => String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const normalizeMobile = (value) => {
    let digits = String(value ?? "").replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    return digits;
};

// Dates are compared in India time, since that is where the demo happens.
const istDateISO = (offsetDays = 0) => {
    const now = new Date(Date.now() + 5.5 * 60 * 60 * 1000 + offsetDays * 86400000);
    return now.toISOString().slice(0, 10);
};

const validate = (body) => {
    const data = {
        fullName: clean(body.fullName, 80),
        mobile: normalizeMobile(body.mobile),
        businessName: clean(body.businessName, 120),
        city: clean(body.city, 60),
        plan: clean(body.plan, 20),
        preferredDate: clean(body.preferredDate, 10),
        preferredTime: clean(body.preferredTime, 5),
        message: decodeEntities(body.message).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim().slice(0, 500),
        source: clean(body.source, 40).replace(/[^a-z0-9-]/gi, "") || "landing",
    };
    const errors = {};
    if (data.fullName.length < 2 || !NAME_RE.test(data.fullName)) errors.fullName = "Enter your full name using letters only.";
    if (!/^[6-9]\d{9}$/.test(data.mobile)) errors.mobile = "Enter a valid 10-digit Indian mobile number starting with 6, 7, 8 or 9.";
    if (data.businessName.length < 2) errors.businessName = "Enter your lab, clinic or business name.";
    if (data.city.length < 2 || !NAME_RE.test(data.city)) errors.city = "Enter a valid city name.";
    if (!PLAN_LABELS[data.plan]) errors.plan = "Choose the plan you are interested in.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.preferredDate) || Number.isNaN(Date.parse(data.preferredDate))) {
        errors.preferredDate = "Choose a preferred date.";
    } else if (data.preferredDate < istDateISO(-1) || data.preferredDate > istDateISO(MAX_DAYS_AHEAD + 1)) {
        // one day of slack on each side for visitors in other time zones
        errors.preferredDate = `Choose a date within the next ${MAX_DAYS_AHEAD} days.`;
    }
    const [hh, mm] = data.preferredTime.split(":").map(Number);
    if (!/^\d{2}:\d{2}$/.test(data.preferredTime) || hh < 9 || hh > 20 || mm !== 0) errors.preferredTime = "Choose a preferred time.";
    if (String(body.message ?? "").length > 3000) errors.message = "Keep your message under 500 characters.";
    return { data, errors };
};

const notifyByEmail = async (lead) => {
    const transporter = buildTransporter();
    const to = String(process.env.DEMO_REQUEST_EMAIL || process.env.SMTP_USER || process.env.EMAIL_USER || "").trim();
    if (!transporter || !to) return false;
    const from = String(process.env.SMTP_FROM || process.env.EMAIL_FROM || process.env.SMTP_USER || process.env.EMAIL_USER || "").trim();
    const rows = [
        ["Name", lead.fullName],
        ["Mobile", `+91 ${lead.mobile}`],
        ["Lab / clinic", lead.businessName],
        ["City", lead.city],
        ["Plan", PLAN_LABELS[lead.plan]],
        ["Preferred slot", `${lead.preferredDate} at ${lead.preferredTime} (IST)`],
        ["Message", lead.message || "-"],
        ["Source", lead.source],
    ];
    await transporter.sendMail({
        from: `"LabFlow Website" <${from}>`,
        to,
        subject: `Demo request: ${lead.businessName}, ${lead.city} (${lead.plan === "pro" ? "₹999 Pro" : lead.plan === "basic" ? "₹299 Basic" : "plan not decided"})`,
        text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"),
        html: `<h2 style="font-family:sans-serif">New demo request</h2><table style="font-family:sans-serif;border-collapse:collapse">${rows
            .map(([k, v]) => `<tr><th align="left" style="padding:4px 12px 4px 0">${escapeHtml(k)}</th><td style="padding:4px 0;white-space:pre-wrap">${escapeHtml(v)}</td></tr>`)
            .join("")}</table>`,
    });
    return true;
};

export const createDemoRequest = async (req, res) => {
    try {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        // Honeypot: real visitors never see this field. Answer like a success so bots learn nothing.
        if (String(body.website ?? "").trim()) return res.status(201).json({ success: true });

        const { data, errors } = validate(body);
        if (Object.keys(errors).length) {
            return res.status(400).json({ success: false, message: "Please check the highlighted fields.", errors });
        }

        const recent = await DemoRequest.findOne({
            mobile: data.mobile,
            createdAt: { $gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
        }).select("_id").lean();
        if (recent) return res.status(200).json({ success: true, duplicate: true });

        const lead = await DemoRequest.create(data);

        // Mail must not delay or fail the visitor's request.
        notifyByEmail(lead)
            .then((sent) => (sent ? DemoRequest.updateOne({ _id: lead._id }, { $set: { emailNotified: true } }) : null))
            .catch((error) => console.error("Demo request email failed:", error?.code || error?.message || error));

        return res.status(201).json({ success: true });
    } catch (error) {
        console.error("Demo request failed:", error?.message || error);
        return res.status(500).json({ success: false, message: "We couldn't save your request. Please try again." });
    }
};
