import mongoose from "mongoose";
import { reports } from "../models/reportData.model.js";
import { newBooking } from "../models/NewBooking.model.js";
import { doctors } from "../models/doctor.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { User } from "../models/user.model.js";
import { Tenant } from "../models/tenant.model.js";
import { getDoctorDisplayName } from "../utils/doctorPricing.js";
import { getReportAccessDenial } from "../utils/reportAccess.js";
import { resolvePrincipal } from "../utils/franchiseHierarchy.js";
import {
    isBlankOrDotOnlyValue,
    normalizeCompletionMeta,
    resolveCompletionStatus,
} from "../utils/reportCompletion.js";
import { syncBookingStatusFromReport } from "../utils/bookingStatus.js";
import { PHONE_FIELD_CANDIDATES, resolvePatientPhone } from "../../public/js/patientPhone.mjs";
import { buildPaymentDuePayload, checkReportAccess, resolveDueContact } from "../utils/reportPaymentGate.js";
import {
    buildWalletHoldPayload,
    findReportWalletHolds,
    getPublicWalletHoldPayload,
} from "../utils/reportWalletHold.js";
import {
    cleanHeaderText,
    normalizeAgeText,
    resolveBookingLabName,
} from "../utils/bookingHeaderMetadata.js";
import {
    buildReportActionPayload,
    buildReportActionSummary,
    normalizeReportActionCounters,
    normalizeReportActionHistory,
    getReportActionSnapshot,
    recordReportAction,
} from "../utils/reportActions.js";
import { getBookingExternalAttachmentCounts } from "../utils/externalReports/service.js";

const normalizeOptionalEmail = (value) => String(value || "").trim().toLowerCase();

const hasMeaningfulDoctorSnapshot = (snapshot = {}) => (
    Boolean(
        snapshot?.displayName
        || snapshot?.email
        || snapshot?.firstName
        || snapshot?.lastName
    )
);

const buildDoctorSnapshot = (doctor = {}, fallback = {}) => {
    const displayName = String(
        getDoctorDisplayName(doctor)
        || fallback.displayName
        || fallback.savedDoctor
        || fallback.doctorName
        || ""
    ).trim();

    return {
        displayName,
        email: normalizeOptionalEmail(doctor?.email || fallback.email || fallback.savedDoctorEmail),
        firstName: String(doctor?.firstName || fallback.firstName || "").trim(),
        lastName: String(doctor?.lastName || fallback.lastName || "").trim(),
        source: doctor?._id ? "doctor-ref" : (fallback.source || "snapshot"),
    };
};

const buildSavedReportData = (reportData = []) => {
    const sanitizedTables = [];
    let totalRows = 0;
    let savedRows = 0;
    let skippedRows = 0;

    for (const table of Array.isArray(reportData) ? reportData : []) {
        if (!table || typeof table !== "object") {
            continue;
        }

        const sanitizedTests = [];

        for (const test of Array.isArray(table.tests) ? table.tests : []) {
            if (!test || typeof test !== "object") {
                continue;
            }

            const hasDocumentedContent = Boolean(test.isDocumented || test.details || test.remark);
            const value = test.value ?? test.currentvalue ?? "";
            const hasTrackedValueField = test.hasValueField === true ||
                test.hasValueField === "true" ||
                Object.prototype.hasOwnProperty.call(test, "currentvalue");
            const isBlankValue = isBlankOrDotOnlyValue(value);
            const isStructuralHeadingRow = test.isMultiParameterHeading === true ||
                test.isMultiParameterHeading === "true";

            if (hasTrackedValueField) {
                totalRows += 1;
            }

            const isBlankTrackedResult = hasTrackedValueField && !hasDocumentedContent && isBlankValue;
            if (!hasDocumentedContent && isBlankValue && !isStructuralHeadingRow && !hasTrackedValueField) {
                continue;
            }

            // Keep empty result rows in CategoryAndTest so every booked test and
            // package member still prints while the report is partially complete.
            // Completion status continues to mark these rows as incomplete.
            if (isBlankTrackedResult) {
                skippedRows += 1;
            } else if (hasTrackedValueField) {
                savedRows += 1;
            }

            sanitizedTests.push({
                ...test,
                value: hasDocumentedContent ? (test.value ?? test.currentvalue ?? null) : value,
                currentvalue: hasDocumentedContent ? (test.currentvalue ?? test.value ?? null) : value,
            });
        }

        const notes = isBlankOrDotOnlyValue(table.notes) ? null : table.notes;
        const remarks = isBlankOrDotOnlyValue(table.remarks) ? null : table.remarks;
        const advice = isBlankOrDotOnlyValue(table.advice) ? null : table.advice;
        const interpretation = isBlankOrDotOnlyValue(table.interpretation) ? null : table.interpretation;

        if (sanitizedTests.length || notes || remarks || advice || interpretation) {
            sanitizedTables.push({
                ...table,
                tests: sanitizedTests,
                notes,
                remarks,
                advice,
                interpretation,
            });
        }
    }

    const completionMeta = normalizeCompletionMeta({
        totalRows,
        savedRows,
        skippedRows,
        hasIncompleteValues: skippedRows > 0,
    });

    return {
        sanitizedTables,
        completionMeta,
        completionStatus: completionMeta.hasIncompleteValues ? "Partially Completed" : "Completed",
    };
};

const isNonSelfDoctorText = (val) => {
    const s = String(val ?? "").replace(/\s+/g, " ").trim();
    if (!s) return false;
    return !["self", "null", "undefined", "none", "select doctor", "-- select doctor --", "-", "n/a"].includes(s.toLowerCase());
};

const pickPreferredDoctorName = (...vals) => {
    for (const v of vals) {
        if (isNonSelfDoctorText(v)) return String(v).replace(/\s+/g, " ").trim();
    }
    for (const v of vals) {
        const s = String(v ?? "").replace(/\s+/g, " ").trim();
        if (s && !["null", "undefined", "none", "select doctor", "-- select doctor --", "-", "n/a"].includes(s.toLowerCase())) {
            return s;
        }
    }
    return "";
};

const loadBookingDoctorFallback = async ({ bookingId, tenantId }) => {
    if (!bookingId) {
        return null;
    }

    const filter = { bookingId };
    if (tenantId) {
        filter.tenantId = tenantId;
    }

    return newBooking.findOne(filter)
        .select(
            [
                "savedDoctorId savedDoctor savedDoctorEmail savedDoctorMeta doctorName patientName year gender selectedItems labName savedLab savedLabId franchisee subFranchisee subFranchiseeId createdBy createdbyuser",
                // every field name a mobile number was ever stored under (old records)
                ...PHONE_FIELD_CANDIDATES,
            ].join(" ")
        )
        .populate("savedDoctorId", "displayName firstName lastName email")
        .populate("createdBy", "fullName username role branding.labHeading")
        .populate("subFranchiseeId", "fullName username name")
        .populate("savedLabId", "LabName name")
        .lean();
};

const hydrateReportForResponse = async (reportDoc, { tenantId, pdfFormat, layerOne, tenant = null } = {}) => {
    if (!reportDoc) {
        return null;
    }

    const reportPayload = reportDoc.toObject ? reportDoc.toObject() : { ...reportDoc };
    const [bookingFallback, resolvedTenantDoc] = await Promise.all([
        loadBookingDoctorFallback({
            bookingId: reportPayload.bookingId,
            tenantId,
        }),
        tenant
            ? Promise.resolve(tenant)
            : tenantId
            ? Tenant.findById(tenantId).select("name branding.labHeading modelType").lean().catch(() => null)
            : Promise.resolve(null),
    ]);

    let creatorUser =
        (bookingFallback?.createdBy && typeof bookingFallback.createdBy === "object" && !bookingFallback.createdBy._bsontype
            ? bookingFallback.createdBy
            : null) ||
        (reportPayload.createdBy && typeof reportPayload.createdBy === "object" && !reportPayload.createdBy._bsontype
            ? reportPayload.createdBy
            : null);

    let resolvedLabName = resolveBookingLabName(reportPayload, {
        booking: bookingFallback,
        ownerUser: creatorUser,
        tenant: resolvedTenantDoc,
    });

    if (!creatorUser && reportPayload.createdBy && mongoose.Types.ObjectId.isValid(String(reportPayload.createdBy))) {
        creatorUser = await User.findById(reportPayload.createdBy)
            .select("fullName username role branding.labHeading")
            .lean()
            .catch(() => null);
        if (creatorUser) {
            resolvedLabName = resolveBookingLabName(reportPayload, {
                booking: bookingFallback,
                ownerUser: creatorUser,
                tenant: resolvedTenantDoc,
            });
        }
    }

    const resolvedYear =
        normalizeAgeText(reportPayload.year) ||
        normalizeAgeText(reportPayload.age) ||
        normalizeAgeText(bookingFallback?.year) ||
        normalizeAgeText(bookingFallback?.age) ||
        "";
    const resolvedGender =
        cleanHeaderText(reportPayload.gender) || cleanHeaderText(bookingFallback?.gender) || "";
    const resolvedPatientName =
        cleanHeaderText(reportPayload.patientName) || cleanHeaderText(bookingFallback?.patientName) || "";

    const bookingPopulatedDoc = bookingFallback?.savedDoctorId && typeof bookingFallback.savedDoctorId === "object" && !bookingFallback.savedDoctorId._bsontype
        ? bookingFallback.savedDoctorId
        : null;
    const bookingPopulatedDoctorName = bookingPopulatedDoc ? getDoctorDisplayName(bookingPopulatedDoc) : "";

    const snapshotDoctorId = reportPayload.savedDoctorId || bookingPopulatedDoc?._id || bookingFallback?.savedDoctorId || null;
    const snapshotDoctorMeta = hasMeaningfulDoctorSnapshot(reportPayload.savedDoctorMeta)
        ? reportPayload.savedDoctorMeta
        : (hasMeaningfulDoctorSnapshot(bookingFallback?.savedDoctorMeta) ? bookingFallback.savedDoctorMeta : null);

    const snapshotDoctorName = pickPreferredDoctorName(
        reportPayload.savedDoctor,
        reportPayload.doctorName,
        snapshotDoctorMeta?.displayName,
        bookingFallback?.savedDoctor,
        bookingFallback?.doctorName,
        bookingPopulatedDoctorName
    );

    const snapshotDoctorEmail = normalizeOptionalEmail(
        reportPayload.savedDoctorEmail
        || snapshotDoctorMeta?.email
        || bookingFallback?.savedDoctorEmail
        || bookingPopulatedDoc?.email
    );

    let liveDoctor = null;
    if (
        !reportPayload.signOff &&
        snapshotDoctorId &&
        mongoose.Types.ObjectId.isValid(String(snapshotDoctorId))
    ) {
        const doctorFilter = { _id: snapshotDoctorId };
        if (tenantId) {
            doctorFilter.tenantId = tenantId;
        }

        liveDoctor = await doctors.findOne(doctorFilter)
            .select("displayName firstName lastName email")
            .lean();
    }

    const latestDoctorName = String(getDoctorDisplayName(liveDoctor) || "").trim();
    const latestDoctorEmail = normalizeOptionalEmail(liveDoctor?.email);
    const doctorName = reportPayload.signOff
        ? pickPreferredDoctorName(snapshotDoctorName, bookingFallback?.savedDoctor, bookingFallback?.doctorName, bookingPopulatedDoctorName, reportPayload.doctorName)
        : pickPreferredDoctorName(latestDoctorName, snapshotDoctorName, bookingFallback?.savedDoctor, bookingFallback?.doctorName, bookingPopulatedDoctorName, reportPayload.doctorName);
    const doctorEmail = reportPayload.signOff
        ? snapshotDoctorEmail
        : (latestDoctorEmail || snapshotDoctorEmail);

    const resolvedDoctorSnapshot = hasMeaningfulDoctorSnapshot(snapshotDoctorMeta)
        ? snapshotDoctorMeta
        : buildDoctorSnapshot(liveDoctor || bookingPopulatedDoc || {}, {
            displayName: snapshotDoctorName || doctorName,
            savedDoctorEmail: snapshotDoctorEmail,
            source: "snapshot",
        });

    const livePhone = resolvePatientPhone(bookingFallback, reportPayload);
    const actionCounters = normalizeReportActionCounters(reportPayload.actionCounters);
    const actionHistory = normalizeReportActionHistory(reportPayload.actionHistory);
    const bookingSelectedItems = Array.isArray(bookingFallback?.selectedItems) && bookingFallback.selectedItems.length > 0
        ? bookingFallback.selectedItems
        : (Array.isArray(reportPayload.selectedItems) ? reportPayload.selectedItems : []);

    return {
        ...reportPayload,
        patientName: resolvedPatientName || reportPayload.patientName || "",
        year: resolvedYear,
        gender: resolvedGender || reportPayload.gender || "",
        labName: resolvedLabName,
        resolvedLabName,
        savedLab: cleanHeaderText(reportPayload.savedLab) || cleanHeaderText(bookingFallback?.savedLab) || "",
        franchisee: cleanHeaderText(reportPayload.franchisee) || cleanHeaderText(bookingFallback?.franchisee) || "",
        subFranchisee: cleanHeaderText(reportPayload.subFranchisee) || cleanHeaderText(bookingFallback?.subFranchisee) || "",
        createdbyuser: cleanHeaderText(reportPayload.createdbyuser) || cleanHeaderText(bookingFallback?.createdbyuser) || "",
        ...(creatorUser ? { createdBy: creatorUser } : {}),
        savedDoctorId: snapshotDoctorId,
        savedDoctor: pickPreferredDoctorName(snapshotDoctorName, reportPayload.savedDoctor, bookingFallback?.savedDoctor, bookingPopulatedDoctorName),
        savedDoctorEmail: doctorEmail,
        savedDoctorMeta: resolvedDoctorSnapshot,
        doctorName,
        selectedItems: bookingSelectedItems,
        // The LIVE booking wins: an edit on the booking page must reach the Send
        // Report popup, and reports keep the number they were saved with.
        patientPhone: livePhone.raw || "",
        whatsappNumber: livePhone.valid ? livePhone.digits : "",
        latestDoctorName: !reportPayload.signOff ? latestDoctorName : "",
        latestDoctorEmail: !reportPayload.signOff ? latestDoctorEmail : "",
        contactDefaults: {
            email: doctorEmail,
            phone: livePhone.raw || "",
        },
        actionCounters,
        actionHistory,
        actionSummary: buildReportActionSummary(actionCounters),
        ...(pdfFormat ? { pdfFormat } : {}),
        ...(layerOne ? { layerOne } : {}),
    };
};

const findReportByValue = async ({ value1, tenantId }) => {
    let reportDoc = await reports.findOne({
        bookingId: value1,
        tenantId,
    });

    if (!reportDoc && mongoose.Types.ObjectId.isValid(String(value1))) {
        reportDoc = await reports.findOne({
            _id: value1,
            tenantId,
        });
    }

    return reportDoc;
};

const getReportByBookingId = async (req, res) => {
    const { bookingId } = req.params;

    try {
        const reportDoc = await reports.findOne({ bookingId });
        if (!reportDoc) {
            return res.status(404).json({ message: "Report not found" });
        }

        return res.status(200).json(reportDoc);
    } catch (error) {
        return res.status(500).json({ error: "Server error" });
    }
};

const SaveReportController = asyncHandler(async (req, res) => {
    const {
        reportData,
        reg_id,
        booking,
        registeredOn,
        collectedOn,
        receivedOn,
        reportedOn,
        categorized,
        moredetails,
        uniquetestArray,
        isdocumented,
        reportCompletionMeta,
        completionMeta,
        reportCompletionStatus,
        completionStatus,
    } = req.body;

    const tenantId = req.user.tenantId._id;

    if (!reportData || !reg_id || !booking) {
        throw new ApiError(500, "please try again after sometime, and fill all test values");
    }

    const savedReportData = buildSavedReportData(reportData);
    const resolvedCompletionMeta = normalizeCompletionMeta(
        reportCompletionMeta || completionMeta || savedReportData.completionMeta
    );
    const resolvedCompletionStatus = resolveCompletionStatus(
        reportCompletionStatus || completionStatus || savedReportData.completionStatus,
        resolvedCompletionMeta
    );

    const effectiveRegisteredOn = registeredOn || booking?.registeredOn;
    const effectiveCollectedOn = collectedOn || booking?.collectedOn;
    const effectiveReceivedOn = receivedOn || booking?.receivedOn;
    const effectiveReportedOn = reportedOn || booking?.reportedOn;

    const existingBooking = booking?.bookingId
        ? await newBooking
              .findOne({ bookingId: booking.bookingId, tenantId })
              .select("year gender patientName labName savedLab savedLabId franchisee subFranchisee subFranchiseeId createdBy createdbyuser")
              .populate("createdBy", "fullName username role branding.labHeading")
              .populate("subFranchiseeId", "fullName username name")
              .populate("savedLabId", "LabName name")
              .lean()
              .catch(() => null)
        : null;

    const resolvedSaveYear =
        normalizeAgeText(booking?.year) ||
        normalizeAgeText(booking?.age) ||
        normalizeAgeText(existingBooking?.year) ||
        "";
    const resolvedSaveLabName = resolveBookingLabName(booking, {
        booking: existingBooking,
        ownerUser: existingBooking?.createdBy,
        tenant: req.user?.tenantId,
    });

    const sanitizedBookingFields = { ...booking };
    if (resolvedSaveYear) sanitizedBookingFields.year = resolvedSaveYear;
    if (resolvedSaveLabName) sanitizedBookingFields.labName = cleanHeaderText(booking?.labName) || resolvedSaveLabName;
    if (!cleanHeaderText(sanitizedBookingFields.createdbyuser) && cleanHeaderText(existingBooking?.createdbyuser)) {
        sanitizedBookingFields.createdbyuser = existingBooking.createdbyuser;
    }

    const savedREport = await reports.findOneAndUpdate(
        {
            bookingId: booking.bookingId,
            tenantId,
        },
        {
            reg_id,
            ...sanitizedBookingFields,
            registeredOn: effectiveRegisteredOn,
            collectedOn: effectiveCollectedOn,
            receivedOn: effectiveReceivedOn,
            reportedOn: effectiveReportedOn,
            categorizedPDF: categorized,
            MoreDetails: moredetails,
            uniquetestArray,
            isdocumented,
            status: resolvedCompletionStatus,
            completionMeta: resolvedCompletionMeta,
            CategoryAndTest: savedReportData.sanitizedTables,
        },
        {
            upsert: true,
            returnDocument: "after",
        }
    );

    if (!savedREport) {
        throw new ApiError(400, "please try again after sometime, report not saved");
    }

    try {
        const bookingUpdateFields = {};
        if (booking?.date) bookingUpdateFields.date = new Date(booking.date);
        if (booking?.time) bookingUpdateFields.time = booking.time;
        if (typeof categorized === "boolean") bookingUpdateFields.categorizedPDF = categorized;
        if (effectiveRegisteredOn) bookingUpdateFields.registeredOn = effectiveRegisteredOn;
        if (effectiveCollectedOn) bookingUpdateFields.collectedOn = effectiveCollectedOn;
        if (effectiveReceivedOn) bookingUpdateFields.receivedOn = effectiveReceivedOn;
        if (effectiveReportedOn) bookingUpdateFields.reportedOn = effectiveReportedOn;

        if (Object.keys(bookingUpdateFields).length > 0) {
            await newBooking.findOneAndUpdate(
                { bookingId: booking.bookingId, tenantId },
                bookingUpdateFields,
                { new: true }
            );
        }
    } catch (err) {
        console.warn("Could not sync booking timestamps:", err);
    }

    // Results saved => booking moves to "Partially Completed" / "completed".
    // Without this the booking stayed "pending" until a PDF was downloaded.
    try {
        await syncBookingStatusFromReport({
            bookingId: booking.bookingId,
            tenantId,
            reportDoc: savedREport,
        });
    } catch (err) {
        console.warn("Could not sync booking status from report:", err);
    }

    if (req.user.role === "staff") {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "other",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: `${req.user.fullName} has updated a report.`,
                        reports: savedREport.bookingId,
                        patientName: savedREport.patientName,
                    },
                    reference: {
                        model: "Report",
                        id: savedREport._id,
                    },
                    timestamp: new Date(),
                },
            },
        });
    }

    return res.status(200).json(savedREport);
});

const editReportController = asyncHandler(async (req, res) => {
    const { reportData, reg_id, booking, signedBy, collectedOn, receivedOn, reportedOn } = req.body;

    if (!reportData || !reg_id || !booking || !signedBy) {
        throw new ApiError(500, "please try again after sometime, and fill all test values");
    }

    const savedREport = await reports.findOneAndUpdate(
        { bookingId: booking.bookingId },
        {
            CategoryAndTest: reportData,
            reg_id,
            ...booking,
            signedBy,
            collectedOn,
            receivedOn,
            reportedOn,
        },
        { returnDocument: "after" }
    );

    if (!savedREport) {
        throw new ApiError(400, "please try again after sometime, report not saved");
    }

    return res.status(200).json(savedREport);
});

const editReportsignofffieldController = asyncHandler(async (req, res) => {
    const { value1, signoff } = req.body;

    if (!value1) {
        throw new ApiError(400, "value1 is not recieved for edit report sign off field");
    }

    // Sign-off releases the report to the collection centres, so only the lab
    // (admin or its staff) may change it, and only on its own reports.
    if (!resolvePrincipal(req.user).isLabSide) {
        throw new ApiError(403, "Only the lab can sign off a report.");
    }
    const tenantId = req.user?.tenantId?._id || req.user?.tenantId;
    if (!tenantId) {
        throw new ApiError(403, "Lab account not found for this user.");
    }

    const filter = mongoose.Types.ObjectId.isValid(String(value1))
        ? { _id: value1, tenantId }
        : { bookingId: value1, tenantId };

    const savedREport = await reports.findOneAndUpdate(
        filter,
        { signOff: signoff === true || signoff === "true" },
        { returnDocument: "after" }
    );

    if (!savedREport) {
        throw new ApiError(400, "please try again after sometime, report not saved");
    }

    return res.status(200).json(savedREport);
});

const getReportController = asyncHandler(async (req, res) => {
    const { value1 } = req.body;
    const tenantId = req.user.tenantId._id;

    const reportDoc = await findReportByValue({ value1, tenantId });
    if (!reportDoc) {
        throw new ApiError(400, "Please try again after sometime, report not found");
    }

    // A franchise sees only its own and its network's reports.
    const denial = await getReportAccessDenial(req.user, reportDoc.bookingId || value1);
    if (denial) {
        return res.status(403).json({ message: denial });
    }

    // Negative booking wallet: a franchise gets no report at all (its pages
    // only view, print and download it). The lab still opens the report - it
    // has to enter results and sign off - but the response says the report is
    // held, so the report pages block print / download / share, and every PDF
    // route refuses it on its own anyway. A failed check throws (no data).
    const holds = await findReportWalletHolds([reportDoc._id, reportDoc.bookingId, value1], { tenantId });
    const walletHold = holds.length ? buildWalletHoldPayload(holds) : null;
    if (walletHold && !resolvePrincipal(req.user).isLabSide) {
        res.set("Cache-Control", "private, no-store");
        return res.status(402).json(walletHold);
    }

    const [hydratedReport, extCounts] = await Promise.all([
        hydrateReportForResponse(reportDoc, { tenantId }),
        getBookingExternalAttachmentCounts(tenantId, [reportDoc.bookingId]).catch(() => new Map()),
    ]);
    const externalAttachmentSummary = extCounts.get(String(reportDoc.bookingId || "")) || {
        count: 0,
        defaultCount: 0,
        expiringSoonCount: 0,
        criticalExpiringCount: 0,
    };
    if (walletHold) {
        res.set("Cache-Control", "private, no-store");
        return res.status(200).json({ ...hydratedReport, walletHold, externalAttachmentSummary });
    }
    return res.status(200).json({ ...hydratedReport, externalAttachmentSummary });
});

/**
 * May this report leave the system right now? The report pages ask before they
 * print their on-screen copy (browser print), so that path is decided by the
 * server too. 200 = yes; 402 WALLET_NEGATIVE = held (same body as /get-pdf).
 */
const reportDownloadCheckController = asyncHandler(async (req, res) => {
    const { value1, reportId, bookingId } = req.body || {};
    const keys = [value1, reportId, bookingId].map((key) => String(key ?? "").trim()).filter(Boolean);
    if (!keys.length) {
        throw new ApiError(400, "Report ID is required");
    }
    const tenantId = req.user.tenantId._id;

    // Every key is checked, so the answer never describes another franchise's report.
    for (const key of keys) {
        const denial = await getReportAccessDenial(req.user, key);
        if (denial) {
            return res.status(403).json({ message: denial });
        }
    }

    const holds = await findReportWalletHolds(keys, { tenantId });
    res.set("Cache-Control", "private, no-store");
    if (holds.length) {
        return res.status(402).json(buildWalletHoldPayload(holds));
    }
    return res.status(200).json({ success: true, downloadable: true });
});

const getReportControlleruser = asyncHandler(async (req, res) => {
    const { value1, tenantId } = req.body;

    const reportDoc = await findReportByValue({ value1, tenantId });
    if (!reportDoc) {
        throw new ApiError(400, "Please try again after sometime, report not found");
    }

    // Public route (QR code / WhatsApp link): no report data while a due is pending.
    const access = await checkReportAccess({ tenantId, bookingId: reportDoc.bookingId, report: reportDoc });
    res.set("Cache-Control", "private, no-store");
    if (access.locked) {
        return res.status(402).json(buildPaymentDuePayload(access));
    }

    // Nor while the wallet of the account that booked it is below zero.
    const walletHold = await getPublicWalletHoldPayload({
        reportKey: reportDoc._id,
        booking: access.booking,
        report: reportDoc,
        tenantId: reportDoc.tenantId || tenantId,
    });
    if (walletHold) {
        return res.status(402).json(walletHold);
    }

    const user = await User.findOne({ tenantId }).select("pdfFormat").lean();
    const usertenant = await Tenant.findById(tenantId).select("modelType").lean();
    const [hydratedReport, labContact, extCounts] = await Promise.all([
        hydrateReportForResponse(reportDoc, {
            tenantId: reportDoc.tenantId || tenantId,
            pdfFormat: user?.pdfFormat,
            layerOne: usertenant?.modelType,
        }),
        resolveDueContact({ tenantId, booking: access.booking, report: reportDoc }).catch(() => null),
        getBookingExternalAttachmentCounts(reportDoc.tenantId || tenantId, [reportDoc.bookingId]).catch(() => new Map()),
    ]);
    const externalAttachmentSummary = extCounts.get(String(reportDoc.bookingId || "")) || {
        count: 0,
        defaultCount: 0,
        expiringSoonCount: 0,
        criticalExpiringCount: 0,
    };

    return res.status(200).json({ ...hydratedReport, labContact, externalAttachmentSummary });
});

const trackReportActionController = asyncHandler(async (req, res) => {
    const { reportId, bookingId, action, clientActionId } = req.body;

    if (!action) {
        throw new ApiError(400, "action is required");
    }

    const trackedAction = await recordReportAction({
        reportId,
        bookingId,
        action,
        clientActionId,
    });

    if (!trackedAction?.report) {
        throw new ApiError(404, "Report not found");
    }

    return res.status(200).json(
        new ApiResponse(
            200,
            {
                ...buildReportActionPayload(trackedAction.report),
                alreadyRecorded: trackedAction.alreadyRecorded,
                clientActionId: String(clientActionId || "").trim(),
                syncedAt: new Date().toISOString(),
            },
            "Report action tracked successfully"
        )
    );
});

const getReportActionStatsController = asyncHandler(async (req, res) => {
    const { reportId, bookingId } = req.body;
    const reportSnapshot = await getReportActionSnapshot({ reportId, bookingId });

    if (!reportSnapshot) {
        throw new ApiError(404, "Report not found");
    }

    return res.status(200).json(
        new ApiResponse(
            200,
            {
                ...buildReportActionPayload(reportSnapshot),
                syncedAt: new Date().toISOString(),
            },
            "Report action stats fetched successfully"
        )
    );
});

/**
 * The patient's mobile number of a booking, read live (the Send Report
 * dialog asks when it opens, so a number edited on the booking page is the
 * one offered). Accepts the booking code, the booking _id or a report _id.
 * Old records stored the number under other field names; all are checked.
 */
const getBookingContactController = asyncHandler(async (req, res) => {
    const key = String(req.params.bookingId || "").trim();
    if (!key) throw new ApiError(400, "Booking ID is required");
    const tenantId = req.user.tenantId._id;
    const projection = ["bookingId", ...PHONE_FIELD_CANDIDATES].join(" ");

    let booking = await newBooking.findOne({ tenantId, bookingId: key }).select(projection).lean();
    let reportDoc = null;
    if (!booking && mongoose.Types.ObjectId.isValid(key)) {
        reportDoc = await reports.findOne({ _id: key, tenantId }).select(["bookingId", ...PHONE_FIELD_CANDIDATES].join(" ")).lean();
        booking = reportDoc?.bookingId
            ? await newBooking.findOne({ tenantId, bookingId: reportDoc.bookingId }).select(projection).lean()
            : await newBooking.findOne({ tenantId, _id: key }).select(projection).lean();
    }
    if (!booking && !reportDoc) throw new ApiError(404, "Booking not found");

    const denial = await getReportAccessDenial(req.user, booking?.bookingId || reportDoc?.bookingId || key);
    if (denial) return res.status(403).json({ message: denial });

    const phone = resolvePatientPhone(booking, reportDoc);
    res.set("Cache-Control", "private, no-store");
    return res.status(200).json(new ApiResponse(200, {
        bookingId: booking?.bookingId || reportDoc?.bookingId || "",
        patientPhone: phone.raw,
        whatsappNumber: phone.valid ? phone.digits : "",
        display: phone.display,
        valid: phone.valid,
    }, "Booking contact"));
});

export {
    getBookingContactController,
    SaveReportController,
    editReportController,
    editReportsignofffieldController,
    getReportByBookingId,
    getReportController,
    getReportControlleruser,
    reportDownloadCheckController,
    trackReportActionController,
    getReportActionStatsController,
};
