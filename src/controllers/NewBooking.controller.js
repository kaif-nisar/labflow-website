import { asyncHandler } from "../utils/asyncHandler.js"
import { ApiError } from "../utils/apiError.js";
import { newBooking } from "../models/NewBooking.model.js"
import { ApiResponse } from "../utils/ApiResponse.js";
import { storeLocalFile } from "../utils/localStorage.js";
import { testSchema } from "../models/newTest.model.js";
import { User } from "../models/user.model.js";
import { Tenant } from "../models/tenant.model.js";
import { addPannel } from "../models/AddPannel.model.js";
import { Package } from "../models/addPackage.model.js";
import { Ledger } from "../models/ledger.model.js";
import { acceptedBarcode } from "../models/samples.model.js";
import { reports } from "../models/reportData.model.js";
import mongoose from "mongoose";
import { Conversation } from "../models/message.model.js";
import { bookedTestsresult } from "../models/Testvalues.model.js";
import { lisdata } from "../models/lismodel.js";
import { Target } from "../models/target.model.js";
import {
    BOOKING_ITEM_MODEL_BY_TYPE,
    buildValidatedSelectionSnapshot,
    getDoctorDisplayName,
} from "../utils/doctorPricing.js";
import {
    validateBarcodesForBooking,
    syncPrePrintedBarcodesForBooking,
    releasePrePrintedBarcodesForBooking,
} from "./barcode.controller.js";
import { hydrateCategoriesOnBarcodeResult } from "../utils/categorySnapshot.js";
import { buildLabCommission, labCommissionLine } from "../utils/labCommission.js";
import {
    escapeRegex,
    getDownlineIds,
    loadManagedUser,
    resolvePrincipal,
} from "../utils/franchiseHierarchy.js";
import {
    BookingLifecycleError,
    DEFAULT_RETENTION_DAYS,
    assertCanManage,
    cancelBooking,
    resolveActor,
} from "../utils/bookingCancellation.js";
import {
    BOOKING_STATUS,
    MANUAL_BOOKING_STATUSES,
    isCancelledStatus,
    buildBookingStatusFilter,
    resolveBookingStatusFromReport,
    syncBookingStatusFromReport,
} from "../utils/bookingStatus.js";
import {
    roundMoney,
    computePaymentFields,
    buildPaymentEntry,
    buildInitialPaymentState,
} from "../utils/bookingPayment.js";
import { evaluatePaymentLock } from "../utils/reportPaymentGate.js";
import {
    createBookingCatalogResolvers,
    matchesBookingSampleType,
    resolveBookedInvestigationsForLabReport,
    resolveExpandedItemsForBookingRows,
} from "../utils/bookingPackageResolver.js";
import {
    cleanHeaderText,
    enrichBookingsWithHeaderMeta,
    getPatientAgeError,
    normalizeAgeText,
    resolveBookingLabName,
} from "../utils/bookingHeaderMetadata.js";

const bookingCatalogResolvers = createBookingCatalogResolvers({
    testSchema,
    addPannel,
    Package,
});

const getEffectiveBookingUserId = (req) => (
    req.user.role === "staff" ? req.user.parentUser : req.user._id
);

const canManageBookingsAcrossTenant = (req) => (
    req.user.role === "admin" ||
    (req.user.role === "staff" && req.user.permissions?.canManageBookings)
);

const normalizeOptionalEmail = (value) => String(value || "").trim().toLowerCase();

const collectBookingTestNameKey = (tableData = []) => [
    ...new Set(
        (Array.isArray(tableData) ? tableData : []).flatMap((row) =>
            String(row?.testName || "")
                .split(",")
                .map((name) => name.trim().toLowerCase())
                .filter(Boolean)
        )
    ),
].sort().join("|");

const buildDoctorSnapshot = (doctor = {}, fallback = {}) => {
    const displayName = String(
        getDoctorDisplayName(doctor)
        || fallback.savedDoctor
        || fallback.doctorName
        || ""
    ).trim();
    const normalizedEmail = normalizeOptionalEmail(doctor?.email || fallback.savedDoctorEmail);

    return {
        displayName,
        email: normalizedEmail,
        firstName: String(doctor?.firstName || "").trim(),
        lastName: String(doctor?.lastName || "").trim(),
        source: doctor?._id ? "doctor-ref" : "snapshot",
    };
};

const buildBookingAccessQuery = (req, bookingIdentifier, options = {}) => {
    const { useDocumentId = false } = options;
    const query = {
        tenantId: req.user.tenantId._id,
        [useDocumentId ? "_id" : "bookingId"]: bookingIdentifier
    };

    if (!canManageBookingsAcrossTenant(req)) {
        query.createdBy = getEffectiveBookingUserId(req);
    }

    return query;
};

const mapAcceptedBarcodeEntries = (tableData = []) => (
    tableData
        .map((entry) => ({
            barcode: entry.confirmBarcodeId || entry.barcodeId || "",
            sampleType: entry.typeOfSample || "",
            testandpannelArray: typeof entry.testName === "string"
                ? entry.testName.split(",").map((name) => name.trim()).filter(Boolean)
                : [],
            testIds: Array.isArray(entry.ids) ? entry.ids : []
        }))
        .filter((entry) => entry.barcode)
);

const mergeAcceptedBarcodeEntries = (existingEntries = [], incomingEntries = []) => {
    const mergedEntries = new Map();

    const mergeEntry = (entry) => {
        const normalizedEntry = {
            barcode: entry?.barcode || "",
            sampleType: entry?.sampleType || "",
            testandpannelArray: Array.isArray(entry?.testandpannelArray) ? entry.testandpannelArray.filter(Boolean) : [],
            testIds: Array.isArray(entry?.testIds) ? entry.testIds : []
        };

        if (!normalizedEntry.barcode) {
            return;
        }

        const key = `${normalizedEntry.barcode}__${normalizedEntry.sampleType}`;
        const existing = mergedEntries.get(key);

        if (!existing) {
            mergedEntries.set(key, {
                ...normalizedEntry,
                testandpannelArray: [...new Set(normalizedEntry.testandpannelArray)],
                testIds: normalizedEntry.testIds.reduce((acc, item) => {
                    const itemKey = `${item?.id}_${item?.collectionName}`;
                    if (item?.id && item?.collectionName && !acc.some((saved) => `${saved.id}_${saved.collectionName}` === itemKey)) {
                        acc.push(item);
                    }
                    return acc;
                }, [])
            });
            return;
        }

        existing.testandpannelArray = [
            ...new Set([
                ...existing.testandpannelArray,
                ...normalizedEntry.testandpannelArray
            ])
        ];

        normalizedEntry.testIds.forEach((item) => {
            const itemKey = `${item?.id}_${item?.collectionName}`;
            if (item?.id && item?.collectionName && !existing.testIds.some((saved) => `${saved.id}_${saved.collectionName}` === itemKey)) {
                existing.testIds.push(item);
            }
        });
    };

    existingEntries.forEach(mergeEntry);
    incomingEntries.forEach(mergeEntry);

    return Array.from(mergedEntries.values());
};

const syncAcceptedBarcodesForBooking = async ({ tenantId, bookingId, tableData, session, mode = "replace" }) => {
    const mappedBarcodes = mapAcceptedBarcodeEntries(tableData);
    const filter = { tenantId, bookingId };
    let finalBarcodes = mappedBarcodes;

    if (mode === "merge") {
        const existingDoc = await acceptedBarcode.findOne(filter);
        finalBarcodes = mergeAcceptedBarcodeEntries(existingDoc?.barcodes || [], mappedBarcodes);
    }

    if (finalBarcodes.length === 0) {
        await acceptedBarcode.findOneAndDelete(filter, session ? { session } : {});
        return;
    }

    await acceptedBarcode.findOneAndUpdate(
        filter,
        {
            $set: {
                tenantId,
                bookingId,
                barcodes: finalBarcodes
            }
        },
        {
            upsert: true,
            returnDocument: "after",
            setDefaultsOnInsert: true,
            ...(session ? { session } : {})
        }
    );
};

const parseBooleanFlag = (value) => (
    value === true
    || value === "true"
    || value === 1
    || value === "1"
);

const normalizeOptionalObjectIdInput = (value, fieldName = "ObjectId") => {
    if (value === null || typeof value === "undefined") {
        return null;
    }

    const normalizedValue = String(value).trim();
    if (!normalizedValue || normalizedValue === "null" || normalizedValue === "undefined") {
        return null;
    }

    if (!mongoose.Types.ObjectId.isValid(normalizedValue)) {
        throw new ApiError(400, `${fieldName} is invalid`);
    }

    return normalizedValue;
};

const dedupeDisplayStrings = (items = []) => {
    const seen = new Set();

    return (Array.isArray(items) ? items : []).reduce((accumulator, item) => {
        const normalizedValue = String(item || "").trim();
        const normalizedKey = normalizedValue.toLowerCase();
        if (!normalizedValue || seen.has(normalizedKey)) {
            return accumulator;
        }

        seen.add(normalizedKey);
        accumulator.push(normalizedValue);
        return accumulator;
    }, []);
};

const dedupeBookingRowIds = (ids = []) => {
    const seen = new Set();

    return (Array.isArray(ids) ? ids : []).reduce((accumulator, item) => {
        const id = item?.id?.toString?.() || String(item?.id || "").trim();
        const collectionName = String(item?.collectionName || "").trim();
        if (!id || !collectionName) {
            return accumulator;
        }

        const itemKey = `${collectionName}:${id}`;
        if (seen.has(itemKey)) {
            return accumulator;
        }

        seen.add(itemKey);
        accumulator.push({
            id,
            collectionName
        });
        return accumulator;
    }, []);
};

const normalizeBookingTableRows = (tableData = []) => (
    (Array.isArray(tableData) ? tableData : []).map((entry) => {
        const normalizedBarcode = String(entry?.confirmBarcodeId || entry?.barcodeId || "").trim();
        const normalizedNames = dedupeDisplayStrings(
            typeof entry?.testName === "string" ? entry.testName.split(",") : []
        );

        return {
            typeOfSample: String(entry?.typeOfSample || "").trim() || "Unknown",
            barcodeId: normalizedBarcode,
            confirmBarcodeId: normalizedBarcode,
            testName: normalizedNames.join(", "),
            ids: dedupeBookingRowIds(entry?.ids)
        };
    })
);

const normalizeBookingSelectionType = (value) => {
    const normalized = String(value || "").trim().toLowerCase();

    if (normalized === "test" || normalized === "testschema") return "test";
    if (normalized === "panel" || normalized === "panels" || normalized === "pannel" || normalized === "addpannel") {
        return "panel";
    }
    if (normalized === "package" || normalized === "packages") return "package";

    return null;
};

const buildBookingSelectionKey = (itemType, itemId) => {
    const normalizedType = normalizeBookingSelectionType(itemType);
    const normalizedId = itemId?.toString?.() || String(itemId || "").trim();

    if (!normalizedType || !normalizedId) {
        return "";
    }

    return `${normalizedType}:${normalizedId}`;
};

const normalizeRequestedSelectionItems = (selectedItems = [], fallbackIds = []) => {
    if (Array.isArray(selectedItems) && selectedItems.length > 0) {
        const map = new Map();

        selectedItems.forEach((item) => {
            const itemType = normalizeBookingSelectionType(item?.itemType || item?.collectionName);
            const itemId = item?.itemId?.toString?.() || item?.id?.toString?.() || String(item?.itemId || item?.id || "").trim();
            const itemKey = buildBookingSelectionKey(itemType, itemId);

            if (!itemKey) {
                return;
            }

            map.set(itemKey, {
                itemType,
                itemId,
                selectedViaGroupId: item?.selectedViaGroupId || null,
                selectedViaGroupName: item?.selectedViaGroupName || ""
            });
        });

        return Array.from(map.values());
    }

    if (!Array.isArray(fallbackIds)) {
        return [];
    }

    return [...new Set(
        fallbackIds
            .map((item) => item?.toString?.() || String(item || "").trim())
            .filter(Boolean)
    )].map((itemId) => ({
        itemType: null,
        itemId,
        selectedViaGroupId: null,
        selectedViaGroupName: ""
    }));
};

const buildStoredSelectionLookup = (booking) => {
    const storedItems = Array.isArray(booking?.selectedItems) ? booking.selectedItems : [];

    return new Map(
        storedItems
            .map((item) => {
                const itemKey = buildBookingSelectionKey(item?.itemType, item?.itemId);
                if (!itemKey) {
                    return null;
                }

                return [itemKey, item];
            })
            .filter(Boolean)
    );
};

const isRecoverableEditSelectionError = (error) => {
    const message = String(error?.message || "").toLowerCase();

    return (
        message.includes("not available for the chosen doctor")
        || message.includes("selected doctor was not found")
    );
};

const buildEditSelectionSnapshot = async ({
    req,
    bookingUserId,
    doctorId,
    selectedItems = [],
    fallbackIds = [],
    existingBooking = null
}) => {
    try {
        return await buildValidatedSelectionSnapshot({
            req,
            bookingUserId,
            doctorId,
            selectedItems,
            fallbackIds
        });
    } catch (error) {
        if (!isRecoverableEditSelectionError(error)) {
            throw error;
        }

        const normalizedRequestedItems = normalizeRequestedSelectionItems(selectedItems, fallbackIds);
        if (normalizedRequestedItems.length === 0) {
            return [];
        }

        const storedSelectionLookup = buildStoredSelectionLookup(existingBooking);
        const resolvedItems = [];
        const unavailableItems = [];
        let resolvedDoctor = null;
        let resolvedDoctorMode = true;

        for (const requestedItem of normalizedRequestedItems) {
            try {
                const snapshot = await buildValidatedSelectionSnapshot({
                    req,
                    bookingUserId,
                    doctorId,
                    selectedItems: [requestedItem],
                    fallbackIds: []
                });

                if (!resolvedDoctor && snapshot?.doctor) {
                    resolvedDoctor = snapshot.doctor;
                    resolvedDoctorMode = snapshot.isSelfDoctor;
                }

                if (Array.isArray(snapshot?.selectedItems) && snapshot.selectedItems[0]) {
                    resolvedItems.push({
                        ...snapshot.selectedItems[0],
                        selectedViaGroupId: requestedItem.selectedViaGroupId || snapshot.selectedItems[0].selectedViaGroupId || null,
                        selectedViaGroupName: requestedItem.selectedViaGroupName || snapshot.selectedItems[0].selectedViaGroupName || ""
                    });
                    continue;
                }
            } catch (itemError) {
                const storedItem = storedSelectionLookup.get(
                    buildBookingSelectionKey(requestedItem.itemType, requestedItem.itemId)
                );

                if (storedItem) {
                    resolvedItems.push({
                        ...(storedItem.toObject?.() || storedItem),
                        selectedViaGroupId: requestedItem.selectedViaGroupId || storedItem.selectedViaGroupId || null,
                        selectedViaGroupName: requestedItem.selectedViaGroupName || storedItem.selectedViaGroupName || ""
                    });
                    continue;
                }

                if (!isRecoverableEditSelectionError(itemError)) {
                    throw itemError;
                }

                unavailableItems.push(
                    buildBookingSelectionKey(requestedItem.itemType, requestedItem.itemId) || requestedItem.itemId
                );
            }
        }

        if (unavailableItems.length > 0) {
            throw new ApiError(
                400,
                `Selected items are not available for update: ${[...new Set(unavailableItems)].join(", ")}`
            );
        }

        if (!resolvedDoctor) {
            resolvedDoctor = {
                _id: doctorId || existingBooking?.savedDoctorId || null,
                displayName: existingBooking?.savedDoctor || "",
                email: existingBooking?.savedDoctorEmail || "",
                firstName: "",
                lastName: ""
            };
            resolvedDoctorMode = false;
        }

        return {
            doctor: resolvedDoctor,
            isSelfDoctor: resolvedDoctorMode,
            selectedItems: resolvedItems,
            total: resolvedItems.reduce((sum, item) => sum + Number(item?.price || 0), 0)
        };
    }
};

const buildAcceptedBarcodeRowsForSync = async ({ tenantId, bookingId, originalBookingId, existingBookingId, tableData = [] }) => {
    const acceptedBarcodeRows = [];
    const rows = Array.isArray(tableData) ? tableData : [];

    const excludedBookingIds = [
        ...new Set([
            String(bookingId || '').trim(),
            String(originalBookingId || '').trim(),
            existingBookingId ? String(existingBookingId).trim() : null
        ].filter(Boolean))
    ];

    const expandedRows = await resolveExpandedItemsForBookingRows({
        rows,
        tenantId,
        resolvers: bookingCatalogResolvers,
    });

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const element = rows[rIdx];
        const { testnames, testObjects } = expandedRows[rIdx] || { testnames: [], testObjects: [] };

        const normalizedBarcode = String(element?.confirmBarcodeId || element?.barcodeId || '').trim();
        if (!normalizedBarcode) continue;

        const candidateBarcodeDocs = await acceptedBarcode.find({
            tenantId,
            bookingId: { $nin: excludedBookingIds },
            "barcodes.barcode": normalizedBarcode,
        });

        for (const existingDoc of candidateBarcodeDocs) {
            // Verify if existingDoc belongs to a valid, active, non-cancelled booking in newBooking
            const bookingDoc = await newBooking.findOne({
                tenantId,
                $or: [
                    { bookingId: existingDoc.bookingId },
                    ...(mongoose.Types.ObjectId.isValid(existingDoc.bookingId) ? [{ _id: existingDoc.bookingId }] : [])
                ]
            });

            const isCurrentBooking = bookingDoc && existingBookingId && String(bookingDoc._id) === String(existingBookingId);
            const isCancelled = bookingDoc && (bookingDoc.status === "cancelled" || bookingDoc.status === "canceled");
            const isOrphaned = !bookingDoc;

            if (isOrphaned || isCancelled || isCurrentBooking) {
                // Stale, cancelled, or self-reference record in acceptedBarcode -> clean it up
                await acceptedBarcode.deleteOne({ _id: existingDoc._id }).catch(() => {});
                continue;
            }

            // Truly another active booking!
            throw new ApiError(400, `Barcode ${normalizedBarcode} is already accepted in another booking (${existingDoc.bookingId})`);
        }

        acceptedBarcodeRows.push({
            barcodeId: normalizedBarcode,
            typeOfSample: element.typeOfSample,
            testName: testnames.join(", "),
            ids: testObjects
        });
    }

    return acceptedBarcodeRows;
};

const findbookingId = async (req, res) => {
    const randomId = req.query.randomId;

    const exists = Boolean(await newBooking.findOne({ bookingId: randomId }));

    return res.status(200).json({ exists });
}

const NewBookingcontroller = asyncHandler(async (req, res) => {
    try {
        const {
            barcodeId, date, time, courierName, courierId, patientName,
            year, gender, patientPhone, doctorName, labName, franchisee,
            clinicalHistory, subFranchisee, savedDoctor, userId,
            savedLab, subFranchiseeId, savedDoctorId, savedLabId, total, tableData, testIds,
            selectedItems, createdbyuser, discountamount, discountunit, savedDoctorEmail,
            amountPaid, paymentMode, paymentNote
        } = req.body;

        const tenantId = req.user.tenantId;
        let user;
        if (req.user.role === "staff") {
            user = req.user.parentUser;
        } else {
            user = req.user._id;
        }

        // Whose booking this is: the signed-in account, or (booking "on behalf")
        // an account of its franchise network. Any other id is refused, so a
        // franchise can never book on (and spend from) someone else's wallet.
        const principal = resolvePrincipal(req.user);
        const isLabBooking = principal.isLabSide;
        let bookingOwnerId = principal.id || String(user);
        const requestedOwnerId = userId ? String(userId).trim() : "";
        // Only a real account id means "book for this account"; anything else
        // a page may send (empty, "undefined", a role name) means "myself".
        if (/^[a-f0-9]{24}$/i.test(requestedOwnerId)
            && requestedOwnerId !== principal.id && requestedOwnerId !== String(req.user._id)) {
            const owner = await loadManagedUser(principal, requestedOwnerId, { projection: "_id isActive" });
            if (owner.isActive === false) {
                return res.status(403).json({ message: "This franchise account is deactivated. Activate it before booking." });
            }
            bookingOwnerId = String(owner._id);
        }

        // Clean up optional IDs
        const cleanSubFranchiseeId = normalizeOptionalObjectIdInput(subFranchiseeId, "subFranchiseeId") || undefined;
        const cleanSavedDoctorId = normalizeOptionalObjectIdInput(savedDoctorId, "savedDoctorId") || undefined;
        const cleanSavedLabId = normalizeOptionalObjectIdInput(savedLabId, "savedLabId") || undefined;

        const issinglelayeradmin = tenantId.modelType === "1layer" &&
            (req.user.role === "admin" || (req.user.role === "staff" && req.user.parentRole === "admin"));

        const cleanPatientName = typeof patientName === "string" ? patientName.trim() : "";
        const cleanYear = normalizeAgeText(year) || normalizeAgeText(req.body.age);

        if (!cleanPatientName) {
            return res.status(400).json({ message: "Patient Name is required" });
        }

        const patientAgeError = getPatientAgeError(cleanYear);
        if (patientAgeError) {
            return res.status(400).json({ message: patientAgeError });
        }

        // Parse tableData
        let tableData2 = tableData;
        try {
            if (typeof tableData === "string") {
                tableData2 = JSON.parse(tableData);
            }
        } catch (error) {
            return res.status(400).json({ message: "Invalid table data format" });
        }

        if (!Array.isArray(tableData2)) {
            console.error("Error: tableData is not an array", tableData);
            return res.status(400).json({ message: "Invalid data format" });
        }

        if (tableData2.length === 0) {
            return res.status(400).json({ message: "At least one test, panel or package is required" });
        }

        // Validate sample barcodes (tenant-scoped, excludes cancelled bookings, honors pre-printed pool & void status)
        const barcodeValidation = await validateBarcodesForBooking({
            tenantId: tenantId._id,
            rows: tableData2,
            currentUser: req.user,
            excludeBookingIds: barcodeId ? [barcodeId] : [],
        });

        if (!barcodeValidation.valid) {
            return res
                .status(barcodeValidation.statusCode || 400)
                .json({ message: barcodeValidation.message });
        }

        // Check if booking already exists
        const existingBooking = await newBooking.findOne({
            tenantId: tenantId._id,
            bookingId: barcodeId
        });

        if (existingBooking) {
            return res.status(400).json({ message: 'Booking already exists' });
        }

        // Handle uploaded files
        let fileLink = null;
        if (req.files?.file?.length > 0) {
            const uploadableFilepath = req.files.file[0].path;
            fileLink = await storeLocalFile(uploadableFilepath, {
                category: "documents",
                fileName: req.files.file[0].originalname,
            });
        }

        // Parse tableData and selected items
        let parsedTableData, parsedSelectedTestIds, parsedSelectedItems;
        try {
            parsedTableData = typeof tableData === "string" ? JSON.parse(tableData) : tableData;
            parsedSelectedTestIds = typeof testIds === "string" ? JSON.parse(testIds) : testIds;
            parsedSelectedItems = typeof selectedItems === "string" ? JSON.parse(selectedItems) : selectedItems;
        } catch (error) {
            throw new ApiError(400, "Invalid JSON format for booking data");
        }

        if (!Array.isArray(parsedTableData) || parsedTableData.length === 0) {
            throw new ApiError(400, "At least one test, panel or package is required");
        }

        if (!Array.isArray(parsedSelectedTestIds) || parsedSelectedTestIds.length === 0) {
            throw new ApiError(400, "At least one test, panel or package is required");
        }

        const selectionSnapshot = await buildValidatedSelectionSnapshot({
            req,
            bookingUserId: bookingOwnerId,
            doctorId: cleanSavedDoctorId,
            selectedItems: parsedSelectedItems,
            fallbackIds: parsedSelectedTestIds
        });

        if (!selectionSnapshot.selectedItems || selectionSnapshot.selectedItems.length === 0) {
            throw new ApiError(400, "At least one test, panel or package is required");
        }

        const parsedTotal = selectionSnapshot.total;
        const resolvedDoctorName = savedDoctor || getDoctorDisplayName(selectionSnapshot.doctor) || "";
        const resolvedDoctorId = selectionSnapshot.doctor?._id || cleanSavedDoctorId;
        const resolvedDoctorText = doctorName || resolvedDoctorName;
        const resolvedDoctorEmail = normalizeOptionalEmail(
            savedDoctorEmail || selectionSnapshot.doctor?.email
        );
        const resolvedDoctorMeta = buildDoctorSnapshot(selectionSnapshot.doctor, {
            savedDoctor: resolvedDoctorName,
            doctorName: resolvedDoctorText,
            savedDoctorEmail: resolvedDoctorEmail,
        });

        // Extract sampleBarcodeId from parsedTableData
        const sampleBarcodeId = parsedTableData.map(entry => entry.confirmBarcodeId).filter(id => id != null);

        if (sampleBarcodeId.length === 0) {
            throw new ApiError(400, "Sample Barcode IDs are missing in tableData");
        }

        const transactionId = `#CR${Date.now()}${Math.floor(Math.random() * 1000)}`;
        const discountAmountValue = issinglelayeradmin ? Number(discountamount) || 0 : 0;
        const discountUnitValue = issinglelayeradmin ? Number(discountunit) || 0 : 0;

        // ============================================================
        // Franchise bookings: plan the wallet debit and the commissions
        // first (no writes), so nothing is charged when a check fails.
        // ============================================================
        let walletPlan = null;
        if (!isLabBooking) {
            const bookingUser = await User.findOne({ _id: bookingOwnerId, tenantId: tenantId._id })
                .select("username fullName role bookingWallet overdraftAllowed overdraftLimit createdBy isActive")
                .lean();
            if (!bookingUser) {
                throw new ApiError(404, "Booking user not found");
            }

            const allowedNegative = bookingUser.overdraftAllowed ? Number(bookingUser.overdraftLimit || 0) : 0;
            if (Number(bookingUser.bookingWallet || 0) - parsedTotal < -allowedNegative) {
                return res.status(402).json({ message: 'Insufficient Balance, recharge wallet' });
            }

            const commissionRows = [];
            const testDetailsForCurrentUser = [];
            const parentUserCache = new Map();
            const labCommissionLines = [];

            for (const selectedItem of selectionSnapshot.selectedItems) {
                const model = BOOKING_ITEM_MODEL_BY_TYPE[selectedItem.itemType];
                const testOrPackage = model
                    ? await model.findOne({ _id: selectedItem.itemId, tenantId: tenantId._id }).select("assignedPrices final_price").lean()
                    : null;

                if (!testOrPackage) {
                    throw new ApiError(404, "Test/Package with ID " + selectedItem.itemId + " not found");
                }

                const assignedPrices = testOrPackage.assignedPrices || [];
                let currentPrice = Number(selectedItem.price || 0);
                const chargedPrice = currentPrice;
                let paidToNetwork = 0;

                testDetailsForCurrentUser.push({
                    testName: selectedItem.itemName,
                    testPrice: currentPrice,
                });

                // Each account above the booking user earns
                // (price of the account below it) - (its own price).
                let parentId = bookingUser.createdBy;
                let childUsername = bookingUser.username;
                const visited = new Set([String(bookingUser._id)]);

                while (parentId && !visited.has(String(parentId))) {
                    visited.add(String(parentId));
                    let parentUser = parentUserCache.get(String(parentId));
                    if (!parentUser) {
                        parentUser = await User.findOne({ _id: parentId, tenantId: tenantId._id })
                            .select("username role createdBy")
                            .lean();
                        if (!parentUser) {
                            console.warn(`Commission chain ends: parent ${parentId} not found.`);
                            break;
                        }
                        parentUserCache.set(String(parentId), parentUser);
                    }

                    const parentPrice = assignedPrices.find(price =>
                        String(price.userId) === String(parentUser._id)
                    )?.price;

                    if (parentPrice === undefined || parentPrice === null) {
                        // No price for this account: it earns nothing, the next one up
                        // is compared with the same child price.
                        parentId = parentUser.createdBy;
                        continue;
                    }

                    const commissionForParent = Math.round((currentPrice - Number(parentPrice)) * 100) / 100;
                    if (commissionForParent > 0) {
                        paidToNetwork += commissionForParent;
                        commissionRows.push({
                            parentId: parentUser._id,
                            parentUsername: parentUser.username,
                            parentRole: parentUser.role,
                            amount: commissionForParent,
                            childUsername,
                            childPrice: currentPrice,
                            itemName: selectedItem.itemName,
                        });
                    }

                    parentId = parentUser.createdBy;
                    childUsername = parentUser.username;
                    currentPrice = Number(parentPrice);
                }

                // what the lab keeps of this item, over its own price
                labCommissionLines.push(labCommissionLine({
                    item: selectedItem,
                    chargedPrice,
                    paidToNetwork,
                    labPrice: testOrPackage.final_price,
                }));
            }

            walletPlan = {
                bookingUser,
                commissionRows,
                testDetailsForCurrentUser,
                labCommission: buildLabCommission(labCommissionLines),
            };
        }

        // Lab bookings accept their samples at once: refuse before any write
        // when a barcode is already accepted on another booking.
        if (isLabBooking) {
            for (const element of parsedTableData) {
                const existingBarcode = await acceptedBarcode.findOne({
                    tenantId: tenantId._id,
                    "barcodes.barcode": element.confirmBarcodeId,
                }).select("_id").lean();
                if (existingBarcode) {
                    return res.status(400).json({ message: `Barcode ${element.confirmBarcodeId} is already accepted.` });
                }
            }
        }

        // Resolve originating lab / franchisee name so bookings always retain their centre name
        let bookingOwnerMeta = walletPlan?.bookingUser || null;
        if (!bookingOwnerMeta && bookingOwnerId) {
            bookingOwnerMeta = await User.findOne({ _id: bookingOwnerId, tenantId: tenantId._id })
                .select("fullName username role branding.labHeading")
                .lean();
        }
        const bookingTenantMeta = tenantId?.name
            ? tenantId
            : await Tenant.findById(tenantId._id).select("name branding.labHeading").lean().catch(() => null);
        const resolvedBookingLabName = resolveBookingLabName(
            {
                labName,
                savedLab,
                subFranchisee,
                franchisee,
                createdbyuser,
            },
            {
                ownerUser: bookingOwnerMeta,
                tenant: bookingTenantMeta,
            }
        );

        // ============================================================
        // Create booking object
        // ============================================================
        const object = {
            bookingId: barcodeId,
            date,
            time,
            courierName,
            courierId,
            patientName: cleanPatientName,
            year: cleanYear,
            gender,
            patientPhone,
            doctorName: resolvedDoctorText,
            labName: cleanHeaderText(labName) || resolvedBookingLabName,
            franchisee,
            clinicalHistory,
            file: fileLink?.url || "",
            tableData: parsedTableData.map(entry => ({
                ...entry,
                barcodeId: entry.confirmBarcodeId || entry.barcodeId,
            })),
            selectedItems: selectionSnapshot.selectedItems,
            total: parsedTotal,
            subFranchisee: subFranchisee || "",
            subFranchiseeId: cleanSubFranchiseeId,
            savedDoctor: resolvedDoctorName,
            savedDoctorId: resolvedDoctorId,
            savedDoctorEmail: resolvedDoctorEmail,
            savedDoctorMeta: resolvedDoctorMeta,
            savedLab: savedLab || "",
            savedLabId: cleanSavedLabId,
            discountamount: discountAmountValue,
            discountunit: discountUnitValue,
            createdBy: bookingOwnerId,
            tenantId: tenantId._id,
            createdbyuser: createdbyuser
        };
        if (walletPlan) object.labCommission = walletPlan.labCommission;

        // Patient payment at booking time — the remainder stays as due.
        // Clients that don't send amountPaid (older pages / integrations) stay untracked
        // so they never show a false due.
        const hasPaymentInput = amountPaid !== undefined && amountPaid !== null && String(amountPaid).trim() !== "";
        if (hasPaymentInput) Object.assign(object, buildInitialPaymentState({
            total: object.total,
            discountamount: object.discountamount,
            amountPaid,
            paymentMode,
            paymentNote,
            user: req.user,
        }));

        if (isLabBooking) {
            object.status = "pending";
        }

        // ============================================================
        // Franchise bookings: take the money with one atomic update.
        // The wallet may go below 0 only within the account's overdraft.
        // ============================================================
        let walletBalanceAfter = null;
        if (walletPlan) {
            const debited = await User.findOneAndUpdate(
                {
                    _id: walletPlan.bookingUser._id,
                    tenantId: tenantId._id,
                    $expr: {
                        $gte: [
                            { $subtract: [{ $ifNull: ["$bookingWallet", 0] }, parsedTotal] },
                            {
                                $multiply: [-1, {
                                    $cond: [
                                        { $eq: ["$overdraftAllowed", true] },
                                        { $ifNull: ["$overdraftLimit", 0] },
                                        0,
                                    ],
                                }],
                            },
                        ],
                    },
                },
                { $inc: { bookingWallet: -parsedTotal } },
                { new: true, projection: { bookingWallet: 1 } }
            ).lean();
            if (!debited) {
                return res.status(402).json({ message: 'Insufficient Balance, recharge wallet' });
            }
            walletBalanceAfter = Math.round(Number(debited.bookingWallet || 0) * 100) / 100;
        }

        // ============================================================
        // Create booking (on failure the wallet debit is given back)
        // ============================================================
        let createdBooking;
        try {
            createdBooking = await newBooking.create([object]);
            if (!createdBooking || createdBooking.length === 0) {
                throw new ApiError(500, "Failed to create booking");
            }
        } catch (error) {
            if (walletPlan) {
                await User.updateOne({ _id: walletPlan.bookingUser._id }, { $inc: { bookingWallet: parsedTotal } })
                    .catch((refundError) => console.error("CRITICAL: booking failed and the wallet refund failed", {
                        userId: String(walletPlan.bookingUser._id), amount: parsedTotal, refundError,
                    }));
            }
            if (error?.code === 11000) {
                return res.status(400).json({ message: 'Booking already exists' });
            }
            throw error;
        }

        const booking = createdBooking[0];

        // ============================================================
        // Ledger + commissions (franchise) / accepted samples + ledger (lab)
        // ============================================================
        if (walletPlan) {
            const { bookingUser, commissionRows, testDetailsForCurrentUser } = walletPlan;
            await Ledger.create({
                userId: bookingUser._id,
                username: bookingUser.username,
                role: bookingUser.role,
                amount: parsedTotal,
                patientName: cleanPatientName,
                sampleBarcodeId: sampleBarcodeId,
                type: "debit",
                transactionId,
                description: `Booking for ${barcodeId}`,
                balanceAfterTransaction: walletBalanceAfter,
                testDetails: testDetailsForCurrentUser,
                discountamount: discountAmountValue,
                discountunit: discountUnitValue,
                caseId: booking._id,
            });

            for (const row of commissionRows) {
                try {
                    const credited = await User.findOneAndUpdate(
                        { _id: row.parentId },
                        { $inc: { bookingWallet: row.amount } },
                        { new: true, projection: { bookingWallet: 1 } }
                    ).lean();
                    if (!credited) continue;
                    await Ledger.create({
                        userId: row.parentId,
                        username: row.parentUsername,
                        role: row.parentRole,
                        amount: row.amount,
                        type: "credit",
                        transactionId,
                        description: `${barcodeId}`,
                        balanceAfterTransaction: Math.round(Number(credited.bookingWallet || 0) * 100) / 100,
                        receivedFrom: row.childUsername,
                        testDetails: [{
                            testName: row.itemName,
                            testPrice: row.childPrice,
                            commissionAmount: row.amount,
                        }],
                        patientName: cleanPatientName,
                        sampleBarcodeId: sampleBarcodeId,
                        discountamount: discountAmountValue,
                        discountunit: discountUnitValue,
                        caseId: booking._id,
                    });
                } catch (commissionError) {
                    console.error("Commission credit failed", {
                        bookingId: barcodeId, parentId: String(row.parentId), amount: row.amount, commissionError,
                    });
                }
            }
        }

        if (isLabBooking) {
            const labUser = await User.findById(user).select("username role").lean();
            if (labUser) {
                await Ledger.create({
                    userId: labUser._id,
                    username: labUser.username,
                    role: labUser.role,
                    amount: parsedTotal,
                    patientName: cleanPatientName,
                    sampleBarcodeId: sampleBarcodeId,
                    type: "debit",
                    transactionId,
                    description: `Booking for ${barcodeId}`,
                    discountamount: discountAmountValue,
                    discountunit: discountUnitValue,
                    caseId: booking._id,
                });
            }

            const expandedRows = await resolveExpandedItemsForBookingRows({
                rows: parsedTableData,
                tenantId: tenantId._id,
                resolvers: bookingCatalogResolvers,
            });

            const acceptedEntries = parsedTableData.map((element, rIdx) => {
                const { testnames, testObjects } = expandedRows[rIdx] || { testnames: [], testObjects: [] };
                return {
                    barcode: element.confirmBarcodeId,
                    testandpannelArray: testnames,
                    sampleType: element.typeOfSample,
                    testIds: testObjects
                };
            });
            await acceptedBarcode.updateOne(
                { tenantId: tenantId._id, bookingId: barcodeId },
                { $addToSet: { barcodes: { $each: acceptedEntries } } },
                { upsert: true }
            );
        }

        // Mark any pre-printed pool barcodes used in this booking
        await syncPrePrintedBarcodesForBooking({
            tenantId: tenantId._id,
            bookingDoc: booking,
            tableData: booking.tableData,
            actorUser: req.user,
        });

        // Staff activity tracking
        if (req.user.role === 'staff') {
            await User.findByIdAndUpdate(
                req.user._id,
                {
                    $push: {
                        activities: {
                            activityType: "booking",
                            details: {
                                staffId: req.user._id,
                                staffName: req.user.fullName,
                                action: `${req.user.fullName} created a new Booking`,
                                patientName: booking.patientName,
                                patientBookingId: booking._id
                            },
                            reference: {
                                model: "Booking",
                                id: booking._id
                            },
                            timestamp: new Date()
                        }
                    }
                }
            );
        }

        // Update ledger with caseId
        const savedcaseid = await Ledger.updateMany(
            { transactionId },
            { $set: { caseId: booking._id } }
        );

        if (!savedcaseid) {
            throw new ApiError(500, "Failed to update ledger with caseId");
        }

        // Update target achievement
        // Month in Indian time: a booking at 1 AM on the 1st belongs to the new month.
        const currentMonth = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 7);
        // The booking is already saved and paid: a failure here is logged, never
        // reported as a failed booking (the user would book the patient twice).
        if (walletPlan) {
            try {
                await Target.recordSale({
                    tenantId: tenantId._id,
                    franchiseeId: bookingOwnerId,
                    month: currentMonth,
                    amount: parsedTotal,
                    bookingId: booking._id,
                    fullName: walletPlan.bookingUser.fullName || walletPlan.bookingUser.username || req.user.fullName,
                    assignedBy: req.user._id,
                });
            } catch (targetError) {
                console.error(`Could not add booking ${booking._id} to the monthly target:`, targetError);
            }
        }

        res.status(201).json(new ApiResponse(200, booking, "Test booked successfully and commissions distributed"));

    } catch (err) {
        console.error("Booking failed:", err);
        throw err;
    }
});

// Booking cancel / restore / delete live in controllers/bookingCancellation.controller.js
// (lifecycle logic: utils/bookingCancellation.js).

// ========================================
// SEARCH BOOKING API
// ========================================

const SearchBookingController = asyncHandler(async (req, res) => {
    try {
        const bookingId = req.body.bookingId || req.body.value1;
        const { patientName } = req.body;
        const tenantId = req.user.tenantId;

        // Validate required fields
        if (!bookingId) {
            return res.status(400).json({
                success: false,
                message: 'Booking ID is required'
            });
        }

        // Build search query
        let searchQuery = {
            tenantId: tenantId._id,
            bookingId: bookingId
        };

        // Add patient name filter if provided
        if (patientName && patientName.trim()) {
            searchQuery.patientName = {
                $regex: patientName.trim(),
                $options: 'i' // Case insensitive
            };
        }

        // Find the booking with populated data
        const booking = await newBooking.findOne(searchQuery)
            .populate('createdBy', 'fullName username')
            .populate('subFranchiseeId', 'name')
            .populate('savedDoctorId', 'displayName firstName lastName email')
            .populate('savedLabId', 'name');

        if (!booking) {
            return res.status(404).json({
                success: false,
                message: 'Booking not found'
            });
        }

        // Collect all test/panel/package IDs for batch lookup (eliminates N+1 query overhead)
        const testIds = [];
        const panelIds = [];
        const packageIds = [];

        (booking.tableData || []).forEach(entry => {
            if (entry.ids && entry.ids.length > 0) {
                entry.ids.forEach(idObj => {
                    if (idObj.collectionName === "testSchema") testIds.push(idObj.id);
                    else if (idObj.collectionName === "addPannel") panelIds.push(idObj.id);
                    else if (idObj.collectionName === "Package") packageIds.push(idObj.id);
                });
            }
        });

        const [testDocs, panelDocs, packageDocs] = await Promise.all([
            testIds.length ? testSchema.find({ _id: { $in: testIds } }).select("Name").lean() : [],
            panelIds.length ? addPannel.find({ _id: { $in: panelIds } }).select("name").lean() : [],
            packageIds.length ? Package.find({ _id: { $in: packageIds } }).select("packageName").lean() : []
        ]);

        const testMap = new Map(testDocs.map(doc => [String(doc._id), doc.Name]));
        const panelMap = new Map(panelDocs.map(doc => [String(doc._id), doc.name]));
        const packageMap = new Map(packageDocs.map(doc => [String(doc._id), doc.packageName]));

        const enhancedTableData = (booking.tableData || []).map(entry => {
            const testNames = [];
            if (entry.ids && entry.ids.length > 0) {
                entry.ids.forEach(idObj => {
                    const idStr = String(idObj.id);
                    if (idObj.collectionName === "testSchema" && testMap.has(idStr)) {
                        testNames.push(testMap.get(idStr));
                    } else if (idObj.collectionName === "addPannel" && panelMap.has(idStr)) {
                        testNames.push(panelMap.get(idStr));
                    } else if (idObj.collectionName === "Package" && packageMap.has(idStr)) {
                        testNames.push(packageMap.get(idStr));
                    }
                });
            }
            return {
                ...(entry.toObject ? entry.toObject() : entry),
                testNames,
                barcodeId: entry.barcodeId || entry.confirmBarcodeId
            };
        });

        // Prepare response data
        const populatedSubFranchisee = booking.subFranchiseeId;
        const populatedDoctor = booking.savedDoctorId;
        const populatedLab = booking.savedLabId;

        const bookingData = {
            _id: booking._id,
            bookingId: booking.bookingId,
            patientName: booking.patientName,
            patientPhone: booking.patientPhone,
            date: booking.date,
            time: booking.time,
            year: booking.year,
            gender: booking.gender,
            doctorName: booking.doctorName,
            labName: booking.labName,
            franchisee: booking.franchisee,
            subFranchisee: booking.subFranchisee || populatedSubFranchisee?.name || '',
            subFranchiseeId: populatedSubFranchisee?._id || booking.subFranchiseeId || null,
            courierName: booking.courierName,
            courierId: booking.courierId,
            clinicalHistory: booking.clinicalHistory,
            total: booking.total,
            status: booking.status || 'pending',
            tableData: enhancedTableData,
            selectedItems: booking.selectedItems || [],
            savedDoctor: booking.savedDoctor || populatedDoctor?.displayName || '',
            savedDoctorId: populatedDoctor?._id || booking.savedDoctorId || null,
            savedDoctorEmail: booking.savedDoctorEmail || populatedDoctor?.email || '',
            savedLab: booking.savedLab || populatedLab?.name || '',
            savedLabId: populatedLab?._id || booking.savedLabId || null,
            file: booking.file || '',
            createdBy: booking.createdBy,
            createdAt: booking.createdAt,
            updatedAt: booking.updatedAt,
            cancelledAt: booking.cancelledAt,
            cancelledBy: booking.cancelledBy,
            discountamount: booking.discountamount || 0,
            discountunit: booking.discountunit || 0
        };

        return res.status(200).json({
            success: true,
            message: 'Booking retrieved successfully',
            data: bookingData
        });

    } catch (error) {
        console.error('Error searching booking:', error);
        return res.status(500).json({
            success: false,
            message: 'Failed to search booking',
            error: error.message
        });
    }
});

const editbookingbookedtests = async (req, res) => {
    try {
        const {
            barcodeId, date, time, courierName, courierId, patientName,
            year, gender, patientPhone, doctorName, labName, franchisee,
            clinicalHistory, subFranchisee, savedDoctor,
            savedLab, subFranchiseeId, savedDoctorId, savedLabId, total, tableData, testIds,
            selectedItems, createdbyuser, discountamount, discountunit, userId: incomingBookingUserId, savedDoctorEmail,
            replaceExistingSelection
        } = req.body;

        const userId = getEffectiveBookingUserId(req);
        const canManageAcrossTenant = canManageBookingsAcrossTenant(req);
        const tenantId = req.user.tenantId;
        let issinglelayeradmin = false;
        issinglelayeradmin = tenantId.modelType === "1layer" && req.user.role === "admin";
        const shouldReplaceSelection = parseBooleanFlag(replaceExistingSelection);

        const parsedSubFranchiseeId = normalizeOptionalObjectIdInput(subFranchiseeId, "subFranchiseeId");
        const parsedSavedDoctorId = normalizeOptionalObjectIdInput(savedDoctorId, "savedDoctorId");
        const parsedSavedLabId = normalizeOptionalObjectIdInput(savedLabId, "savedLabId");
        let tableData2 = tableData;
        if (typeof tableData === "string") {
            tableData2 = JSON.parse(tableData);
        }

        if (!Array.isArray(tableData2)) {
            console.error("Error: tableData is not an array", tableData);
            return res.status(400).json({ message: "Invalid booking sample data format" });
        }

        // Ensure all barcodeIds are present (non-empty)
        for (const element of tableData2) {
            const barcodeValue = element.confirmBarcodeId || element.barcodeId;
            if (!barcodeValue || barcodeValue.trim() === "") {
                return res.status(400).json({
                    message: `Barcode ID is missing for sample type "${element.typeOfSample || 'Unknown'}"`
                });
            }
        }


        if (!String(patientName || "").trim()) {
            return res.status(400).json({ message: "Patient Name is required" });
        }

        // Get existing booking
        const lookupBookingId = barcodeId || req.body.originalBookingId || req.body.bookingId;
        let existingBooking = null;
        if (lookupBookingId) {
            existingBooking = await newBooking.findOne(
                buildBookingAccessQuery(req, lookupBookingId)
            );
        }
        if (!existingBooking && req.body.id) {
            existingBooking = await newBooking.findById(req.body.id);
        }

        if (!existingBooking) {
            return res.status(404).json({ message: 'Booking not found' });
        }

        if (isCancelledStatus(existingBooking.status)) {
            return res.status(404).json({ message: 'Booking has been Cancelled' });
        }

        // The edited booking must keep an age: the one sent, else the saved one.
        const editAgeError = getPatientAgeError(year !== undefined ? year : existingBooking.year);
        if (editAgeError) {
            return res.status(400).json({ message: editAgeError });
        }

        const previousBarcodeIds = (existingBooking.tableData || [])
            .map(entry => entry?.barcodeId || entry?.confirmBarcodeId)
            .filter(Boolean);

        // Validate barcodes uniqueness & pre-printed pool rules (excluding current booking & cancelled bookings)
        const excludedBookingIdsForValidation = [
            ...new Set([
                existingBooking.bookingId,
                req.body.newBookingId,
                req.body.bookingId
            ].map(id => String(id || '').trim()).filter(Boolean))
        ];

        const editBarcodeValidation = await validateBarcodesForBooking({
            tenantId: tenantId._id,
            rows: tableData2,
            currentUser: req.user,
            excludeBookingDocId: existingBooking._id,
            excludeBookingIds: excludedBookingIdsForValidation,
        });

        if (!editBarcodeValidation.valid) {
            return res
                .status(editBarcodeValidation.statusCode || 400)
                .json({ message: editBarcodeValidation.message });
        }

        const effectiveSubFranchiseeId = parsedSubFranchiseeId ?? existingBooking.subFranchiseeId ?? null;
        const effectiveSavedDoctorId = parsedSavedDoctorId ?? existingBooking.savedDoctorId ?? null;
        const effectiveSavedLabId = parsedSavedLabId ?? existingBooking.savedLabId ?? null;

        // Handle file upload
        let fileLink = null;
        if (req.files?.file?.length > 0) {
            const uploadableFilepath = req.files.file[0].path;
            fileLink = await storeLocalFile(uploadableFilepath, {
                category: "documents",
                fileName: req.files.file[0].originalname,
            });
        }

        // Parse data
        let parsedTableData, parsedSelectedTestIds, parsedSelectedItems;
        try {
            parsedTableData = JSON.parse(tableData);
            parsedSelectedTestIds = JSON.parse(testIds);
            parsedSelectedItems = typeof selectedItems === "string" ? JSON.parse(selectedItems) : selectedItems;
        } catch (error) {
            throw new ApiError(400, "Invalid JSON format for booking data");
        }

        parsedTableData = normalizeBookingTableRows(parsedTableData);
        parsedSelectedTestIds = Array.isArray(parsedSelectedTestIds) ? parsedSelectedTestIds : [];
        parsedSelectedItems = Array.isArray(parsedSelectedItems) ? parsedSelectedItems : [];

        const effectiveSelectionUserId = canManageAcrossTenant
            ? (incomingBookingUserId || existingBooking.createdBy || userId)
            : userId;

        const selectionSnapshot = await buildEditSelectionSnapshot({
            req,
            bookingUserId: effectiveSelectionUserId,
            doctorId: effectiveSavedDoctorId,
            selectedItems: parsedSelectedItems,
            fallbackIds: parsedSelectedTestIds,
            existingBooking
        });

        if (
            !selectionSnapshot
            || Array.isArray(selectionSnapshot)
            || !Array.isArray(selectionSnapshot.selectedItems)
            || selectionSnapshot.selectedItems.length === 0
        ) {
            return res.status(400).json({
                message: "At least one test, panel or package must remain selected"
            });
        }

        const parsedTotal = selectionSnapshot.total;
        const resolvedDoctorName = savedDoctor || existingBooking.savedDoctor || getDoctorDisplayName(selectionSnapshot.doctor) || "";
        const resolvedDoctorId = selectionSnapshot.doctor?._id || effectiveSavedDoctorId || null;
        const resolvedDoctorText = doctorName || existingBooking.doctorName || resolvedDoctorName;
        const resolvedDoctorEmail = normalizeOptionalEmail(
            savedDoctorEmail || existingBooking.savedDoctorEmail || selectionSnapshot.doctor?.email
        );
        const resolvedDoctorMeta = buildDoctorSnapshot(selectionSnapshot.doctor, {
            savedDoctor: resolvedDoctorName,
            doctorName: resolvedDoctorText,
            savedDoctorEmail: resolvedDoctorEmail,
        });

        const sampleBarcodeId = parsedTableData.map(entry => entry.confirmBarcodeId).filter(id => id != null);
        let nextTableData = [];
        let nextSelectedItems = [];
        let nextTotal = parsedTotal;
        let acceptedBarcodeSyncMode = "merge";

        if (shouldReplaceSelection) {
            const rowBarcodeTypes = new Map();
            const barcodeConflicts = [];

            parsedTableData.forEach((entry) => {
                const normalizedBarcode = entry.confirmBarcodeId || entry.barcodeId;
                const normalizedSampleType = String(entry.typeOfSample || "").trim() || "Unknown";

                const savedSampleType = rowBarcodeTypes.get(normalizedBarcode);
                if (savedSampleType && savedSampleType !== normalizedSampleType) {
                    barcodeConflicts.push(`${normalizedBarcode} (${savedSampleType} vs ${normalizedSampleType})`);
                } else {
                    rowBarcodeTypes.set(normalizedBarcode, normalizedSampleType);
                }
            });

            if (barcodeConflicts.length > 0) {
                return res.status(400).json({
                    message: 'Same barcode cannot have different sample types',
                    conflicts: [...new Set(barcodeConflicts)]
                });
            }

            nextTableData = parsedTableData.map((entry) => ({
                typeOfSample: entry.typeOfSample,
                barcodeId: entry.confirmBarcodeId || entry.barcodeId,
                testName: entry.testName || '',
                ids: entry.ids || []
            }));
            nextSelectedItems = selectionSnapshot.selectedItems;
            nextTotal = parsedTotal;
            acceptedBarcodeSyncMode = "replace";
        } else {
            // === STRICT CHECK: Duplicate Tests in SAME Barcode + TypeOfSample ===
            const existingTableData = existingBooking.tableData || [];
            const duplicateTests = [];
            const duplicateBarcodes = [];

            // Check 1: Barcode uniqueness across entire database (excluding current booking)
            for (const newEntry of parsedTableData) {
                const barcodeInOtherBooking = await newBooking.findOne({
                    tenantId: tenantId._id,
                    _id: { $ne: existingBooking._id },
                    bookingId: { $ne: existingBooking.bookingId },
                    'tableData.barcodeId': newEntry.confirmBarcodeId || newEntry.barcodeId
                });

                if (barcodeInOtherBooking) {
                    duplicateBarcodes.push(newEntry.confirmBarcodeId || newEntry.barcodeId);
                }
            }

            if (duplicateBarcodes.length > 0) {
                return res.status(400).json({
                    message: 'Barcode already exists in another booking',
                    duplicateBarcodes: [...new Set(duplicateBarcodes)]
                });
            }

            // Check 2: Within current booking - same barcode can't have different typeOfSample
            parsedTableData.forEach(newEntry => {
                const newBarcodeId = newEntry.confirmBarcodeId || newEntry.barcodeId;
                const newTypeOfSample = newEntry.typeOfSample;

                existingTableData.forEach(existing => {
                    if (existing.barcodeId === newBarcodeId && existing.typeOfSample !== newTypeOfSample) {
                        duplicateBarcodes.push(`${newBarcodeId} (Type conflict: ${existing.typeOfSample} vs ${newTypeOfSample})`);
                    }
                });
            });

            if (duplicateBarcodes.length > 0) {
                return res.status(400).json({
                    message: 'Same barcode cannot have different sample types',
                    conflicts: [...new Set(duplicateBarcodes)]
                });
            }

            // Check 3: Duplicate tests in SAME barcode + SAME typeOfSample
            parsedTableData.forEach(newEntry => {
                const newBarcodeId = newEntry.confirmBarcodeId || newEntry.barcodeId;
                const newTypeOfSample = newEntry.typeOfSample;

                const matchingExisting = existingTableData.find(
                    existing =>
                        existing.barcodeId === newBarcodeId &&
                        existing.typeOfSample === newTypeOfSample
                );

                if (matchingExisting) {
                    if (matchingExisting.testName && newEntry.testName) {
                        const existingTestNames = matchingExisting.testName.split(',').map(t => t.trim().toLowerCase());
                        const newTestNames = newEntry.testName.split(',').map(t => t.trim().toLowerCase());

                        newTestNames.forEach(testName => {
                            if (existingTestNames.includes(testName)) {
                                duplicateTests.push(testName);
                            }
                        });
                    }

                    const existingIds = matchingExisting.ids || [];
                    const newIds = newEntry.ids || [];

                    newIds.forEach(newId => {
                        const isDuplicate = existingIds.some(
                            existingId =>
                                existingId.id.toString() === newId.id.toString() &&
                                existingId.collectionName === newId.collectionName
                        );
                        if (isDuplicate) {
                            duplicateTests.push(`${newId.collectionName}-${newId.id}`);
                        }
                    });
                }
            });

            if (duplicateTests.length > 0) {
                return res.status(400).json({
                    message: 'Tests already exist in this booking',
                    duplicateTests: [...new Set(duplicateTests)]
                });
            }

            const mergedTableData = [...existingTableData];

            parsedTableData.forEach(newEntry => {
                const newBarcodeId = newEntry.confirmBarcodeId || newEntry.barcodeId;
                const newTypeOfSample = newEntry.typeOfSample;

                const matchingIndex = mergedTableData.findIndex(
                    existing =>
                        existing.barcodeId === newBarcodeId &&
                        existing.typeOfSample === newTypeOfSample
                );

                if (matchingIndex !== -1) {
                    const existing = mergedTableData[matchingIndex];
                    const existingTestNames = existing.testName ? existing.testName.split(',').map(t => t.trim()) : [];
                    const newTestNames = newEntry.testName ? newEntry.testName.split(',').map(t => t.trim()) : [];
                    const mergedTestNames = [...new Set([...existingTestNames, ...newTestNames])];

                    const existingIds = existing.ids || [];
                    const newIds = newEntry.ids || [];
                    const mergedIds = [...existingIds];

                    newIds.forEach(newId => {
                        const isDuplicate = existingIds.some(
                            existingId =>
                                existingId.id.toString() === newId.id.toString() &&
                                existingId.collectionName === newId.collectionName
                        );
                        if (!isDuplicate) {
                            mergedIds.push(newId);
                        }
                    });

                    mergedTableData[matchingIndex] = {
                        typeOfSample: newTypeOfSample,
                        barcodeId: newBarcodeId,
                        testName: mergedTestNames.join(', '),
                        ids: mergedIds
                    };
                } else {
                    mergedTableData.push({
                        typeOfSample: newTypeOfSample,
                        barcodeId: newBarcodeId,
                        testName: newEntry.testName || '',
                        ids: newEntry.ids || []
                    });
                }
            });

            const existingSelectedItems = Array.isArray(existingBooking.selectedItems)
                ? existingBooking.selectedItems
                : [];
            const mergedSelectedItemsMap = new Map(
                existingSelectedItems.map((item) => [
                    `${item.itemType}:${item.itemId.toString()}`,
                    item
                ])
            );

            selectionSnapshot.selectedItems.forEach((item) => {
                mergedSelectedItemsMap.set(
                    `${item.itemType}:${item.itemId.toString()}`,
                    item
                );
            });

            nextTableData = mergedTableData;
            nextSelectedItems = Array.from(mergedSelectedItemsMap.values());
            nextTotal = existingBooking.total + parsedTotal;
        }

        // === Wallet and Ledger Logic (Non-Admin) ===
        let addedLabCommissionLines = null;
        if (!canManageAcrossTenant && !shouldReplaceSelection) {
            const bookingUser = await User.findById(userId);
            if (!bookingUser) {
                throw new ApiError(404, "Booking user not found");
            }

            const balanceAfterTransaction = bookingUser.bookingWallet - parsedTotal;
            const testDetailsForCurrentUser = [];
            const transactionId = `#CR${Date.now()}${Math.floor(Math.random() * 1000)}`;
            const parentUserCache = new Map();
            addedLabCommissionLines = [];

            for (const selectedItem of selectionSnapshot.selectedItems) {
                const model = BOOKING_ITEM_MODEL_BY_TYPE[selectedItem.itemType];
                const testOrPackage = model
                    ? await model.findById(selectedItem.itemId)
                    : null;

                if (!testOrPackage) {
                    throw new ApiError(404, `Test/Package with ID ${selectedItem.itemId} not found`);
                }

                const assignedPrices = testOrPackage.assignedPrices || [];
                let currentPrice = Number(selectedItem.price || 0);
                const chargedPrice = currentPrice;
                let paidToNetwork = 0;

                testDetailsForCurrentUser.push({
                    testName: selectedItem.itemName,
                    testPrice: currentPrice,
                });

                let parentId = bookingUser.createdBy;
                let childUsername = bookingUser.username;

                while (parentId) {
                    let parentUser = parentUserCache.get(parentId.toString());
                    if (!parentUser) {
                        parentUser = await User.findById(parentId);
                        if (!parentUser) break;
                        parentUserCache.set(parentId.toString(), parentUser);
                    }

                    const parentPrice = assignedPrices.find(price => price.userId.toString() === parentUser._id.toString())?.price;

                    if (parentPrice === undefined || parentPrice === null) {
                        parentId = parentUser.createdBy;
                        continue;
                    }

                    const commissionForParent = currentPrice - parentPrice;

                    if (commissionForParent <= 0) {
                        parentId = parentUser.createdBy;
                        childUsername = parentUser.username;
                        currentPrice = parentPrice;
                        continue;
                    }

                    paidToNetwork += commissionForParent;
                    const parentLedgerEntry = new Ledger({
                        userId: parentUser._id,
                        username: parentUser.username,
                        amount: commissionForParent,
                        type: "credit",
                        transactionId,
                        description: `${barcodeId}`,
                        balanceAfterTransaction: parentUser.bookingWallet + commissionForParent,
                        receivedFrom: childUsername,
                        myAmount: currentPrice,
                        testDetails: [{
                            testName: selectedItem.itemName,
                            testPrice: currentPrice,
                            commissionAmount: commissionForParent,
                        }],
                        patientName: patientName,
                        barcodeId: sampleBarcodeId,
                    });

                    await parentLedgerEntry.save();
                    parentUser.bookingWallet += commissionForParent;
                    await parentUser.save();

                    parentId = parentUser.createdBy;
                    childUsername = parentUser.username;
                    currentPrice = parentPrice;
                }

                addedLabCommissionLines.push(labCommissionLine({
                    item: selectedItem,
                    chargedPrice,
                    paidToNetwork,
                    labPrice: testOrPackage.final_price,
                }));
            }

            const bookingLedgerEntry = new Ledger({
                userId: bookingUser._id,
                username: bookingUser.username,
                amount: parsedTotal,
                patientName: patientName,
                sampleBarcodeId: sampleBarcodeId,
                type: "debit",
                transactionId,
                description: `Booking for ${barcodeId}`,
                balanceAfterTransaction,
                testDetails: testDetailsForCurrentUser,
            });

            await bookingLedgerEntry.save();
            bookingUser.bookingWallet = balanceAfterTransaction;
            await bookingUser.save();
        }

        // === Update Booking Document ===
        const incomingEditYear = year !== undefined ? normalizeAgeText(year) : "";
        const editYear = year !== undefined ? incomingEditYear : normalizeAgeText(existingBooking.year);
        const editLabName = resolveBookingLabName(
            {
                labName,
                savedLab,
                subFranchisee,
                franchisee,
                createdbyuser,
            },
            {
                booking: existingBooking,
                tenant: tenantId,
            }
        );
        const updateObject = {
            courierName,
            courierId,
            patientName,
            year: editYear,
            gender,
            patientPhone,
            doctorName: resolvedDoctorText,
            labName: cleanHeaderText(labName) || cleanHeaderText(existingBooking.labName) || editLabName,
            franchisee: franchisee || existingBooking.franchisee || "",
            clinicalHistory,
            file: fileLink?.url || existingBooking.file,
            tableData: nextTableData,
            selectedItems: nextSelectedItems,
            total: nextTotal,
            subFranchisee: subFranchisee || existingBooking.subFranchisee || "",
            subFranchiseeId: effectiveSubFranchiseeId,
            savedDoctor: resolvedDoctorName,
            savedDoctorId: resolvedDoctorId,
            savedDoctorEmail: resolvedDoctorEmail,
            savedDoctorMeta: resolvedDoctorMeta,
            savedLab: savedLab || existingBooking.savedLab || "",
            savedLabId: effectiveSavedLabId,
            discountamount: issinglelayeradmin ? Number(discountamount) : existingBooking.discountamount,
            discountunit: issinglelayeradmin ? Number(discountunit) : existingBooking.discountunit,
            createdbyuser: createdbyuser,
            status: BOOKING_STATUS.pending,
            isreportready: false,
        };
        // tests a franchise added (and paid for) join the lab's commission
        if (addedLabCommissionLines) {
            updateObject.labCommission = buildLabCommission(addedLabCommissionLines, existingBooking.labCommission);
        }

        // Editing a booking must not throw away an already-saved report's status.
        // Same tests  -> keep status from report (completed / Partially Completed).
        // Tests changed -> "Partially Completed" (new tests still need results).
        const existingReportForStatus = await reports.findOne({
            tenantId: tenantId._id,
            bookingId: existingBooking.bookingId,
        }).select("status completionMeta").lean();

        if (existingReportForStatus) {
            const previousTests = collectBookingTestNameKey(existingBooking.tableData);
            const nextTests = collectBookingTestNameKey(nextTableData);
            updateObject.isreportready = true;
            updateObject.status = previousTests === nextTests
                ? resolveBookingStatusFromReport(existingReportForStatus)
                : BOOKING_STATUS.partial;
        }

        if (date) {
            const parsedDate = new Date(date);
            if (!Number.isNaN(parsedDate.getTime())) {
                updateObject.date = parsedDate;
            }
        }

        if (time !== undefined && time !== null && String(time).trim()) {
            updateObject.time = String(time).trim();
        }

        const requestedBookingId = String(
            req.body.newBookingId || req.body.bookingId || ""
        ).trim();

        if (requestedBookingId && requestedBookingId !== existingBooking.bookingId) {
            const duplicateBooking = await newBooking.findOne({
                tenantId: tenantId._id,
                _id: { $ne: existingBooking._id },
                bookingId: requestedBookingId
            });
            if (duplicateBooking) {
                return res.status(400).json({ message: `Booking ID "${requestedBookingId}" already exists.` });
            }
            updateObject.bookingId = requestedBookingId;
        }

        const updatedDoc = await newBooking.findOneAndUpdate(
            { _id: existingBooking._id },
            { $set: updateObject },
            { new: true, returnDocument: "after" }
        );

        if (!updatedDoc) {
            throw new ApiError(404, "Failed to update booking");
        }

        // Total / discount may have changed — keep paid & due figures consistent.
        if (updatedDoc.paymentTracked) {
            const paymentFields = computePaymentFields(updatedDoc);
            await newBooking.updateOne({ _id: updatedDoc._id }, { $set: paymentFields });
            Object.assign(updatedDoc, paymentFields);
        }

        const finalBookingId = updateObject.bookingId || existingBooking.bookingId;

        if (updateObject.bookingId && updateObject.bookingId !== existingBooking.bookingId) {
            const { samples } = await import("../models/samples.model.js");
            const { reportData } = await import("../models/reportData.model.js");
            const { offlineReport } = await import("../models/offlineReport.model.js");
            const { qrReportLink } = await import("../models/qrReportLink.model.js");
            const { invoicepdf } = await import("../models/invoicepdf.model.js");
            const { printsetting } = await import("../models/printsetting.model.js").catch(() => ({}));

            await Promise.allSettled([
                samples?.updateMany({ tenantId: tenantId._id, bookingId: existingBooking.bookingId }, { $set: { bookingId: updateObject.bookingId } }),
                acceptedBarcode.updateMany({ tenantId: tenantId._id, bookingId: existingBooking.bookingId }, { $set: { bookingId: updateObject.bookingId } }),
                reports.updateMany({ tenantId: tenantId._id, bookingId: existingBooking.bookingId }, { $set: { bookingId: updateObject.bookingId } }),
                offlineReport?.updateMany({ tenantId: tenantId._id, bookingId: existingBooking.bookingId }, { $set: { bookingId: updateObject.bookingId } }),
                qrReportLink?.updateMany({ tenantId: tenantId._id, bookingId: existingBooking.bookingId }, { $set: { bookingId: updateObject.bookingId } }),
                invoicepdf?.updateMany({ tenantId: tenantId._id, bookingId: existingBooking.bookingId }, { $set: { bookingId: updateObject.bookingId } }),
                printsetting?.updateMany?.({ tenantId: tenantId._id, bookingId: existingBooking.bookingId }, { $set: { bookingId: updateObject.bookingId } }),
            ]);
        }

        // Keep accepted barcode data in sync for all booking edits
        const acceptedBarcodeRows = await buildAcceptedBarcodeRowsForSync({
            tenantId: tenantId._id,
            bookingId: finalBookingId,
            originalBookingId: existingBooking.bookingId,
            existingBookingId: existingBooking._id,
            tableData: shouldReplaceSelection ? nextTableData : parsedTableData
        });

        await syncAcceptedBarcodesForBooking({
            tenantId: tenantId._id,
            bookingId: finalBookingId,
            tableData: acceptedBarcodeRows,
            mode: acceptedBarcodeSyncMode
        });

        await syncPrePrintedBarcodesForBooking({
            tenantId: tenantId._id,
            bookingDoc: updatedDoc,
            tableData: updatedDoc.tableData,
            previousBarcodes: previousBarcodeIds,
            actorUser: req.user,
        });

        if (req.user.role === 'staff') {
            await User.findByIdAndUpdate(req.user._id, {
                $push: {
                    activities: {
                        activityType: "other",
                        details: {
                            staffId: req.user._id,
                            staffName: req.user.fullName,
                            action: `${req.user.fullName} edited booked tests in a booking`,
                            bookingName: updatedDoc.patientName,
                            bookingId: updatedDoc.bookingId,

                        },
                        reference: {
                            model: "Booking",
                            id: updatedDoc._id
                        },
                        timestamp: new Date()
                    }
                }
            });
        }

        return res.status(200).json(new ApiResponse(
            200,
            updatedDoc,
            shouldReplaceSelection ? "Booking updated successfully" : "Test edited successfully and commissions distributed"
        ));

    } catch (err) {
        console.error("Error in editbookingbookedtests:", err);
        return res.status(err.statusCode || 500).json({
            message: err.message || "Failed to edit booking"
        });
    }
}

const editBookingBarcodes = async (req, res) => {
    try {
        const { tableData, id } = req.body;
        const tenantId = req.user.tenantId._id;

        // Validate
        if (!id || !Array.isArray(tableData)) {
            return res.status(400).json({ message: "Invalid input" });
        }

        const booking = await newBooking.findOne(
            buildBookingAccessQuery(req, id, { useDocumentId: true })
        );

        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        if (booking.status === "cancelled" || booking.status === "canceled") {
            return res.status(400).json({ message: "Cancelled booking cannot be updated" });
        }

        const previousBarcodeIds = (booking.tableData || [])
            .map((entry) => entry?.barcodeId || entry?.confirmBarcodeId)
            .filter(Boolean);

        const barcodeValidation = await validateBarcodesForBooking({
            tenantId,
            rows: tableData,
            currentUser: req.user,
            excludeBookingDocId: booking._id,
            excludeBookingIds: [booking.bookingId],
        });

        if (!barcodeValidation.valid) {
            return res
                .status(barcodeValidation.statusCode || 400)
                .json({ message: barcodeValidation.message });
        }

        booking.tableData = tableData;

        // Barcode edit only — keep the report-driven status if results are already saved.
        const savedReportForStatus = await reports.findOne({
            tenantId,
            bookingId: booking.bookingId,
        }).select("status completionMeta").lean();

        if (savedReportForStatus) {
            booking.status = resolveBookingStatusFromReport(savedReportForStatus);
            booking.isreportready = true;
        } else {
            booking.status = BOOKING_STATUS.pending;
            booking.isreportready = false;
        }
        await booking.save();

        const existingAcceptedBarcode = await acceptedBarcode.findOne({
            tenantId,
            bookingId: booking.bookingId
        }).lean();

        if (existingAcceptedBarcode) {
            await syncAcceptedBarcodesForBooking({
                tenantId,
                bookingId: booking.bookingId,
                tableData
            });
        }

        await syncPrePrintedBarcodesForBooking({
            tenantId,
            bookingDoc: booking,
            tableData,
            previousBarcodes: previousBarcodeIds,
            actorUser: req.user,
        });

        // अगर staff का parentUser है तो उसे भी notify करें
        if (req.user.role === 'staff') {
            await User.findByIdAndUpdate(req.user._id, {
                $push: {
                    activities: {
                        activityType: "other",
                        details: {
                            staffId: req.user._id,
                            staffName: req.user.fullName,
                            action: `${req.user.fullName} updated barcodes in a booking`,
                            bookingName: booking.patientName,
                            bookingId: booking.bookingId,

                        },
                        reference: {
                            model: "Booking",
                            id: booking._id
                        },
                        timestamp: new Date()
                    }
                }
            });
        }

        return res.status(200).json({ message: "Barcodes updated successfully", booking });

    } catch (error) {
        console.error("Error updating barcodes:", error);
        return res.status(500).json({ message: "Something went wrong" });
    }
};


const allBookingsController = asyncHandler(async (req, res) => {

    const tenantId = req.user.tenantId._id;
    let userId;
    if (req.user.role === 'staff') {
        userId = req.user.parentUser
    } else {
        userId = req.user._id
    }


    const lastBookingDetails = await newBooking.findOne({
        tenantId: tenantId,
        createdBy: userId
    }).sort({ createdAt: -1 })

    if (!lastBookingDetails) {
        return res.status(200).json({ message: "not found", status: "empty" });
    }

    return res.status(200).json(lastBookingDetails);
})

const getAllBookingsController = asyncHandler(async (req, res) => {
    const { page = 1, limit = 50 } = req.query;
    const {
        regNo,
        patientName,
        gender,
        patientPhone,
        labName,
        status,
        franchisee,
        doctorName,
        barcode,
        startDate,
        endDate,
        paymentStatus
    } = req.body;

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit, 10) || 50);
    const skip = (pageNum - 1) * limitNum;

    let query = {
        tenantId: new mongoose.Types.ObjectId(req.user.tenantId._id),
        status: { $nin: ["cancelled", "canceled"] }
    };

    // Payment filter: "due" (partial + unpaid), "paid", "partial", "unpaid"
    const paymentFilter = String(paymentStatus || "").trim().toLowerCase();
    if (paymentFilter === "due") {
        query.paymentTracked = true;
        query.paymentStatus = { $in: ["partial", "unpaid"] };
    } else if (["paid", "partial", "unpaid"].includes(paymentFilter)) {
        query.paymentTracked = true;
        query.paymentStatus = paymentFilter;
    }
    const andConditions = [];

    const parseLocalDateBoundary = (value, endOfDay = false) => {
        if (!value) return null;

        const [year, month, day] = String(value).split("-").map(Number);
        if (!year || !month || !day) {
            return null;
        }

        return new Date(
            year,
            month - 1,
            day,
            endOfDay ? 23 : 0,
            endOfDay ? 59 : 0,
            endOfDay ? 59 : 0,
            endOfDay ? 999 : 0
        );
    };

    const parsedStartDate = parseLocalDateBoundary(startDate, false);
    const parsedEndDate = parseLocalDateBoundary(endDate, true);

    if (parsedStartDate && Number.isNaN(parsedStartDate.getTime())) {
        return res.status(400).json({ message: "Invalid start date" });
    }

    if (parsedEndDate && Number.isNaN(parsedEndDate.getTime())) {
        return res.status(400).json({ message: "Invalid end date" });
    }

    if (parsedStartDate && parsedEndDate && parsedStartDate > parsedEndDate) {
        return res.status(400).json({ message: "Start date cannot be greater than End date" });
    }

    // Apply basic filters
    if (regNo) andConditions.push({ bookingId: { $regex: regNo, $options: 'i' } });
    if (patientName) query.patientName = { $regex: patientName, $options: 'i' };
    if (gender) query.gender = { $regex: gender, $options: 'i' };
    if (patientPhone) query.patientPhone = { $regex: patientPhone, $options: 'i' };
    if (labName) query.labName = { $regex: labName, $options: 'i' };
    if (status) query.status = buildBookingStatusFilter(status);
    if (franchisee) query.createdbyuser = { $regex: franchisee, $options: 'i' };
    if (doctorName) query.doctorName = { $regex: doctorName, $options: 'i' };

    if (parsedStartDate || parsedEndDate) {
        query.createdAt = {};

        if (parsedStartDate) {
            query.createdAt.$gte = parsedStartDate;
        }

        if (parsedEndDate) {
            query.createdAt.$lte = parsedEndDate;
        }
    }

    // Handle barcode filter efficiently
    if (barcode) {
        const barcodeDocs = await acceptedBarcode.find(
            { "barcodes.barcode": { $regex: barcode, $options: 'i' } },
            { bookingId: 1 }
        ).lean();

        if (barcodeDocs.length > 0) {
            const bookingIds = barcodeDocs.map(doc => doc.bookingId);
            andConditions.push({ bookingId: { $in: bookingIds } });
        } else {
            return res.status(200).json({
                bookings: [],
                total: 0,
                page: pageNum,
                limit: limitNum,
            });
        }
    }

    if (andConditions.length > 0) {
        query.$and = andConditions;
    }

    // Single-pass high performance MongoDB Aggregation Pipeline with $facet
    const aggregationResults = await newBooking.aggregate([
        { $match: query },
        { $sort: { createdAt: -1 } },
        {
            $facet: {
                metadata: [{ $count: "total" }],
                // Billing summary for everything matching the current filters
                paymentSummary: [
                    { $match: { paymentTracked: true } },
                    {
                        $group: {
                            _id: null,
                            billed: { $sum: { $ifNull: ["$netAmount", 0] } },
                            collected: { $sum: { $ifNull: ["$amountPaid", 0] } },
                            due: { $sum: { $ifNull: ["$dueAmount", 0] } },
                            dueCount: {
                                $sum: { $cond: [{ $gt: [{ $ifNull: ["$dueAmount", 0] }, 0] }, 1, 0] }
                            },
                            trackedCount: { $sum: 1 }
                        }
                    }
                ],
                bookings: [
                    { $skip: skip },
                    { $limit: limitNum },
                    {
                        $lookup: {
                            from: "acceptedbarcodes",
                            localField: "bookingId",
                            foreignField: "bookingId",
                            as: "barcodeDoc"
                        }
                    },
                    {
                        $addFields: {
                            acceptedbarcodeObj: { $arrayElemAt: ["$barcodeDoc", 0] }
                        }
                    },
                    {
                        $addFields: {
                            acceptedbarcode: {
                                $ifNull: [
                                    {
                                        $map: {
                                            input: { $ifNull: ["$acceptedbarcodeObj.barcodes", []] },
                                            as: "b",
                                            in: "$$b.barcode"
                                        }
                                    },
                                    []
                                ]
                            }
                        }
                    },
                    {
                        $lookup: {
                            from: "lisdatas",
                            localField: "acceptedbarcode",
                            foreignField: "lisData.sample_id",
                            as: "lisDocs"
                        }
                    },
                    {
                        $addFields: {
                            lisSampleSet: {
                                $map: {
                                    input: "$lisDocs",
                                    as: "ld",
                                    in: "$$ld.lisData.sample_id"
                                }
                            }
                        }
                    },
                    {
                        $addFields: {
                            barcodeDetails: {
                                $map: {
                                    input: "$acceptedbarcode",
                                    as: "code",
                                    in: {
                                        barcode: "$$code",
                                        isLisPresent: { $in: ["$$code", "$lisSampleSet"] }
                                    }
                                }
                            }
                        }
                    },
                    {
                        $addFields: {
                            isLisPresent: {
                                $gt: [
                                    {
                                        $size: {
                                            $filter: {
                                                input: "$barcodeDetails",
                                                as: "bd",
                                                cond: { $eq: ["$$bd.isLisPresent", true] }
                                            }
                                        }
                                    },
                                    0
                                ]
                            },
                            lisStats: {
                                total: { $size: "$barcodeDetails" },
                                withLis: {
                                    $size: {
                                        $filter: {
                                            input: "$barcodeDetails",
                                            as: "bd",
                                            cond: { $eq: ["$$bd.isLisPresent", true] }
                                        }
                                    }
                                },
                                withoutLis: {
                                    $size: {
                                        $filter: {
                                            input: "$barcodeDetails",
                                            as: "bd",
                                            cond: { $eq: ["$$bd.isLisPresent", false] }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    {
                        $project: {
                            barcodeDoc: 0,
                            acceptedbarcodeObj: 0,
                            lisDocs: 0,
                            lisSampleSet: 0
                        }
                    }
                ]
            }
        }
    ]);

    const total = aggregationResults[0]?.metadata[0]?.total || 0;
    const rawBookings = aggregationResults[0]?.bookings || [];
    const bookings = await enrichBookingsWithHeaderMeta(rawBookings, {
        UserModel: User,
        TenantModel: Tenant,
        tenantId: query.tenantId,
    });
    const summaryRow = aggregationResults[0]?.paymentSummary?.[0] || {};
    const paymentSummary = {
        billed: roundMoney(summaryRow.billed),
        collected: roundMoney(summaryRow.collected),
        due: roundMoney(summaryRow.due),
        dueCount: Number(summaryRow.dueCount) || 0,
        trackedCount: Number(summaryRow.trackedCount) || 0,
    };

    return res.status(200).json({
        bookings,
        total,
        paymentSummary,
        page: pageNum,
        limit: limitNum,
    });
});

const exportCasesDataController = asyncHandler(async (req, res) => {
    const rawTenantId = req.user?.tenantId?._id || req.user?.tenantId;
    if (!rawTenantId) {
        throw new ApiError(401, "Tenant ID not found in session");
    }
    const tenantObjId = mongoose.Types.ObjectId.isValid(rawTenantId)
        ? new mongoose.Types.ObjectId(rawTenantId)
        : rawTenantId;

    const {
        bookingIds,
        regNo,
        patientName,
        gender,
        patientPhone,
        labName,
        status,
        franchisee,
        doctorName,
        barcode,
        startDate,
        endDate,
        includeResults = true
    } = req.body;

    let query = {
        tenantId: tenantObjId,
        status: { $nin: ["cancelled", "canceled"] }
    };
    const andConditions = [];

    if (Array.isArray(bookingIds) && bookingIds.length > 0) {
        const cleanIds = bookingIds.map(id => String(id).trim()).filter(Boolean);
        if (cleanIds.length > 0) {
            andConditions.push({ bookingId: { $in: cleanIds } });
        }
    } else {
        const parseLocalDateBoundary = (value, endOfDay = false) => {
            if (!value) return null;
            const [year, month, day] = String(value).split("-").map(Number);
            if (!year || !month || !day) return null;
            return new Date(year, month - 1, day, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
        };

        const parsedStartDate = parseLocalDateBoundary(startDate, false);
        const parsedEndDate = parseLocalDateBoundary(endDate, true);

        if (parsedStartDate || parsedEndDate) {
            query.createdAt = {};
            if (parsedStartDate) query.createdAt.$gte = parsedStartDate;
            if (parsedEndDate) query.createdAt.$lte = parsedEndDate;
        }

        if (regNo) andConditions.push({ bookingId: { $regex: regNo, $options: 'i' } });
        if (patientName) query.patientName = { $regex: patientName, $options: 'i' };
        if (gender) query.gender = { $regex: gender, $options: 'i' };
        if (patientPhone) query.patientPhone = { $regex: patientPhone, $options: 'i' };
        if (labName) query.labName = { $regex: labName, $options: 'i' };
        if (status) query.status = buildBookingStatusFilter(status);
        if (franchisee) {
            andConditions.push({
                $or: [
                    { createdbyuser: { $regex: franchisee, $options: 'i' } },
                    { franchisee: { $regex: franchisee, $options: 'i' } }
                ]
            });
        }
        if (doctorName) {
            andConditions.push({
                $or: [
                    { doctorName: { $regex: doctorName, $options: 'i' } },
                    { savedDoctor: { $regex: doctorName, $options: 'i' } }
                ]
            });
        }

        if (barcode) {
            const barcodeDocs = await acceptedBarcode.find(
                { "barcodes.barcode": { $regex: barcode, $options: 'i' } },
                { bookingId: 1 }
            ).lean();
            if (barcodeDocs.length > 0) {
                const matchedIds = barcodeDocs.map(doc => doc.bookingId);
                andConditions.push({ bookingId: { $in: matchedIds } });
            } else {
                return res.status(200).json({ cases: [], count: 0 });
            }
        }
    }

    if (andConditions.length > 0) {
        query.$and = andConditions;
    }

    const bookings = await newBooking.find(query)
        .sort({ createdAt: -1 })
        .limit(10000)
        .lean();

    if (!bookings || bookings.length === 0) {
        return res.status(200).json({ cases: [], count: 0 });
    }

    const allBookingIds = bookings.map(b => b.bookingId).filter(Boolean);

    const barcodeDocs = await acceptedBarcode.find(
        { bookingId: { $in: allBookingIds } },
        { bookingId: 1, barcodes: 1 }
    ).lean();

    const barcodeMap = new Map();
    barcodeDocs.forEach(item => {
        if (item && item.bookingId) {
            const list = Array.isArray(item.barcodes)
                ? item.barcodes.map(b => (typeof b === "string" ? b : b?.barcode)).filter(Boolean)
                : [];
            barcodeMap.set(item.bookingId, list);
        }
    });

    const reportMap = new Map();
    if (includeResults) {
        const reportDocs = await reports.find({
            tenantId: tenantObjId,
            bookingId: { $in: allBookingIds }
        }).select("bookingId CategoryAndTest collectedOn receivedOn reportedOn signedBy status doctorName").lean();

        reportDocs.forEach(r => {
            if (r && r.bookingId) {
                reportMap.set(r.bookingId, r);
            }
        });
    }

    const enrichedCases = bookings.map(b => {
        const rep = reportMap.get(b.bookingId) || null;
        const bCodes = barcodeMap.get(b.bookingId) || (Array.isArray(b.acceptedbarcode) ? b.acceptedbarcode : []);
        return {
            ...b,
            acceptedbarcode: bCodes,
            reportData: rep
        };
    });

    return res.status(200).json({
        success: true,
        count: enrichedCases.length,
        cases: enrichedCases
    });
});


const getDashboardDataController = asyncHandler(async (req, res) => {
    // 1. Strict Tenant ID resolution - strictly prevent data leaks across tenants
    const rawTenantId = req.user?.tenantId?._id || req.user?.tenantId;
    if (!rawTenantId) {
        throw new ApiError(401, "Tenant ID not found in session");
    }
    const tenantObjId = mongoose.Types.ObjectId.isValid(rawTenantId)
        ? new mongoose.Types.ObjectId(rawTenantId)
        : rawTenantId;
    const tenantIdStr = String(rawTenantId);
    const userRole = req.user?.role;
    const permissions = req.user?.permissions || {};

    // 2. Parse date range parameters
    const { range, days, startDate, endDate, timezone } = req.query;
    const clientTimezone = timezone || "Asia/Kolkata";
    const now = new Date();

    let start = null;
    let end = now;
    const isTodayRequested = range === "today" || range === "1_day" || range === "one_day" || (days && Number(days) === 1);

    if (startDate && endDate) {
        const pStart = new Date(startDate);
        const pEnd = new Date(endDate);
        if (!isNaN(pStart.getTime()) && !isNaN(pEnd.getTime())) {
            start = pStart;
            end = pEnd;
        }
    } else if (days && Number(days) > 0) {
        const numDays = Math.max(1, parseInt(days, 10));
        if (numDays === 1 || isTodayRequested) {
            // For 1 day / today: start of today in local date
            start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
            end = now;
        } else {
            start = new Date(now.getTime() - numDays * 24 * 60 * 60 * 1000);
            end = now;
        }
    } else if (range) {
        switch (range) {
            case "today":
            case "1_day":
            case "one_day": {
                // Today: from start of today (00:00:00.000) up to current exact moment `now`
                start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
                end = now;
                break;
            }
            case "yesterday": {
                start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
                end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
                break;
            }
            case "2_days": {
                start = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
                end = now;
                break;
            }
            case "3_days": {
                start = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
                end = now;
                break;
            }
            case "last_7_days":
            case "7_days": {
                start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
                end = now;
                break;
            }
            case "15_days": {
                start = new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000);
                end = now;
                break;
            }
            case "1_month":
            case "one_month": {
                const d = new Date(now);
                d.setMonth(d.getMonth() - 1);
                start = d;
                end = now;
                break;
            }
            case "2_month":
            case "two_month": {
                const d = new Date(now);
                d.setMonth(d.getMonth() - 2);
                start = d;
                end = now;
                break;
            }
            case "3_month":
            case "three_month": {
                const d = new Date(now);
                d.setMonth(d.getMonth() - 3);
                start = d;
                end = now;
                break;
            }
            case "6_month":
            case "six_month": {
                const d = new Date(now);
                d.setMonth(d.getMonth() - 6);
                start = d;
                end = now;
                break;
            }
            case "1_year":
            case "one_year": {
                const d = new Date(now);
                d.setFullYear(d.getFullYear() - 1);
                start = d;
                end = now;
                break;
            }
            case "5_year":
            case "five_year": {
                const d = new Date(now);
                d.setFullYear(d.getFullYear() - 5);
                start = d;
                end = now;
                break;
            }
            case "all_time":
            case "all": {
                start = null;
                end = now;
                break;
            }
            default: {
                // Default to last 30 days
                const d = new Date(now);
                d.setMonth(d.getMonth() - 1);
                start = d;
                end = now;
                break;
            }
        }
    } else {
        // Default: last 30 days
        const d = new Date(now);
        d.setMonth(d.getMonth() - 1);
        start = d;
        end = now;
    }

    // 3. Build indexed $match filter - strictly bound to this tenantId
    const bookingMatch = {
        tenantId: { $in: [tenantObjId, tenantIdStr] }
    };

    // Tenant user scoping: non-admin users only see their own bookings
    if (!canManageBookingsAcrossTenant(req)) {
        const effectiveUserId = getEffectiveBookingUserId(req);
        const userObjId = mongoose.Types.ObjectId.isValid(effectiveUserId)
            ? new mongoose.Types.ObjectId(effectiveUserId)
            : effectiveUserId;
        bookingMatch.createdBy = { $in: [userObjId, String(effectiveUserId)] };
    }

    // Date range filter: support createdAt (canonical) and date (legacy fallback)
    const dateConditions = [];
    if (start && end) {
        dateConditions.push(
            { createdAt: { $gte: start, $lte: end } },
            {
                $and: [
                    { $or: [{ createdAt: { $exists: false } }, { createdAt: null }] },
                    { date: { $gte: start, $lte: end } }
                ]
            }
        );
    } else if (start) {
        dateConditions.push(
            { createdAt: { $gte: start } },
            {
                $and: [
                    { $or: [{ createdAt: { $exists: false } }, { createdAt: null }] },
                    { date: { $gte: start } }
                ]
            }
        );
    } else if (end) {
        dateConditions.push(
            { createdAt: { $lte: end } },
            {
                $and: [
                    { $or: [{ createdAt: { $exists: false } }, { createdAt: null }] },
                    { date: { $lte: end } }
                ]
            }
        );
    }

    if (dateConditions.length > 0) {
        bookingMatch.$or = dateConditions;
    }

    const queries = [];

    // Query 1: High performance DB Aggregation Pipeline for stats and charts strictly for this tenant
    queries.push(
        newBooking.aggregate([
            { $match: bookingMatch },
            {
                $addFields: {
                    bookingDate: { $ifNull: ["$createdAt", "$date"] }
                }
            },
            {
                $facet: {
                    stats: [
                        {
                            $group: {
                                _id: null,
                                totalBookings: { $sum: 1 },
                                totalRevenue: {
                                    $sum: {
                                        $cond: [
                                            { $in: ["$status", ["cancelled", "Cancelled", "canceled", "Canceled", "rejected", "Rejected"]] },
                                            0,
                                            { $ifNull: ["$total", 0] }
                                        ]
                                    }
                                },
                                pendingTests: {
                                    $sum: {
                                        $cond: [
                                            { $in: ["$status", ["pending", "On Hold", "on hold", "Pending", "created", "in progress", "In Progress"]] },
                                            1,
                                            0
                                        ]
                                    }
                                },
                                completedTests: {
                                    $sum: {
                                        $cond: [
                                            { $in: ["$status", ["completed", "Completed", "Report Ready", "report ready", "ready", "Ready"]] },
                                            1,
                                            0
                                        ]
                                    }
                                },
                                cancelledBookings: {
                                    $sum: {
                                        $cond: [
                                            { $in: ["$status", ["cancelled", "Cancelled", "canceled", "Canceled"]] },
                                            1,
                                            0
                                        ]
                                    }
                                },
                                // what the lab earned over its own prices on franchise
                                // bookings (labCommission, written with each booking)
                                franchiseCommission: {
                                    $sum: {
                                        $cond: [
                                            { $in: ["$status", ["cancelled", "Cancelled", "canceled", "Canceled", "rejected", "Rejected"]] },
                                            0,
                                            { $ifNull: ["$labCommission.total", 0] }
                                        ]
                                    }
                                },
                                commissionBookings: {
                                    $sum: {
                                        $cond: [
                                            {
                                                $and: [
                                                    { $not: [{ $in: ["$status", ["cancelled", "Cancelled", "canceled", "Canceled", "rejected", "Rejected"]] }] },
                                                    { $eq: [{ $type: "$labCommission" }, "object"] }
                                                ]
                                            },
                                            1,
                                            0
                                        ]
                                    }
                                }
                            }
                        }
                    ],
                    monthlyRevenue: [
                        {
                            $match: {
                                bookingDate: { $exists: true, $ne: null },
                                status: { $nin: ["cancelled", "Cancelled", "canceled", "Canceled"] }
                            }
                        },
                        {
                            $group: {
                                _id: {
                                    $dateToString: {
                                        format: "%Y-%m",
                                        date: "$bookingDate",
                                        timezone: clientTimezone
                                    }
                                },
                                revenue: { $sum: { $ifNull: ["$total", 0] } },
                                count: { $sum: 1 }
                            }
                        },
                        { $sort: { _id: 1 } }
                    ],
                    dailyRevenue: [
                        {
                            $match: {
                                bookingDate: { $exists: true, $ne: null },
                                status: { $nin: ["cancelled", "Cancelled", "canceled", "Canceled"] }
                            }
                        },
                        {
                            $group: {
                                _id: {
                                    $dateToString: {
                                        format: "%Y-%m-%d",
                                        date: "$bookingDate",
                                        timezone: clientTimezone
                                    }
                                },
                                revenue: { $sum: { $ifNull: ["$total", 0] } },
                                commission: { $sum: { $ifNull: ["$labCommission.total", 0] } },
                                count: { $sum: 1 }
                            }
                        },
                        { $sort: { _id: 1 } },
                        { $limit: 365 }
                    ],
                    hourlyRevenue: [
                        {
                            $match: {
                                bookingDate: { $exists: true, $ne: null },
                                status: { $nin: ["cancelled", "Cancelled", "canceled", "Canceled"] }
                            }
                        },
                        {
                            $group: {
                                _id: {
                                    $dateToString: {
                                        format: "%H:00",
                                        date: "$bookingDate",
                                        timezone: clientTimezone
                                    }
                                },
                                revenue: { $sum: { $ifNull: ["$total", 0] } },
                                commission: { $sum: { $ifNull: ["$labCommission.total", 0] } },
                                count: { $sum: 1 }
                            }
                        },
                        { $sort: { _id: 1 } }
                    ],
                    topTests: [
                        { $unwind: "$tableData" },
                        { $match: { "tableData.testName": { $exists: true, $ne: "" } } },
                        {
                            $group: {
                                _id: "$tableData.testName",
                                count: { $sum: 1 }
                            }
                        },
                        { $sort: { count: -1 } },
                        { $limit: 8 }
                    ],
                    recentBookings: [
                        { $sort: { bookingDate: -1 } },
                        { $limit: 20 },
                        {
                            $project: {
                                bookingId: 1,
                                patientName: 1,
                                patientPhone: 1,
                                status: 1,
                                total: 1,
                                createdAt: "$bookingDate",
                                createdbyuser: 1
                            }
                        }
                    ]
                }
            }
        ])
    );

    // Query 2: Fetch franchisees strictly for this tenant
    if (permissions.canManageUsers || userRole !== 'staff') {
        queries.push(
            User.find({
                tenantId: { $in: [tenantObjId, tenantIdStr] },
                role: { $in: ['franchisee', 'subFranchisee', 'superFranchisee'] },
                isActive: true
            })
            .select('fullName address phoneNo email isActive role city state')
            .lean()
        );
    } else {
        queries.push(Promise.resolve([]));
    }

    const [aggResult, franchisees] = await Promise.all(queries);
    const facetData = aggResult[0] || {};
    const statsData = facetData.stats?.[0] || {
        totalBookings: 0,
        totalRevenue: 0,
        pendingTests: 0,
        completedTests: 0,
        cancelledBookings: 0
    };

    const monthlyEntries = facetData.monthlyRevenue || [];
    const dailyEntries = facetData.dailyRevenue || [];
    const hourlyEntries = facetData.hourlyRevenue || [];
    const topTestEntries = facetData.topTests || [];
    const recentBookings = facetData.recentBookings || [];

    const isTodayMode = isTodayRequested || range === 'today';

    let dailyChartLabels = [];
    let dailyChartData = [];
    let dailyChartCounts = [];
    let dailyChartCommission = [];
    let dailyMode = isTodayMode ? "hourly" : "daily";

    if (isTodayMode) {
        // Continuous hourly timeline from 00:00 up to current hour in client time
        const currentHourNum = (end instanceof Date && !isNaN(end.getTime())) ? end.getHours() : now.getHours();
        const hourlyMap = new Map(hourlyEntries.map(item => [item._id, item]));

        for (let h = 0; h <= currentHourNum; h++) {
            const slotLabel = `${String(h).padStart(2, '0')}:00`;
            const entry = hourlyMap.get(slotLabel);
            dailyChartLabels.push(slotLabel);
            dailyChartData.push(entry ? Math.round(entry.revenue) : 0);
            dailyChartCounts.push(entry ? entry.count : 0);
            dailyChartCommission.push(entry ? Math.round((entry.commission || 0) * 100) / 100 : 0);
        }
    } else {
        dailyChartLabels = dailyEntries.map(item => item._id);
        dailyChartData = dailyEntries.map(item => Math.round(item.revenue));
        dailyChartCounts = dailyEntries.map(item => item.count);
        dailyChartCommission = dailyEntries.map(item => Math.round((item.commission || 0) * 100) / 100);
    }

    const response = {
        filter: {
            range: range || (days ? "custom" : "1_month"),
            days: days ? Number(days) : null,
            startDate: start ? start.toISOString() : null,
            endDate: end ? end.toISOString() : null,
            isToday: isTodayMode,
            timezone: clientTimezone
        },
        stats: {
            totalBookings: statsData.totalBookings || 0,
            totalRevenue: Math.round(statsData.totalRevenue || 0),
            pendingTests: statsData.pendingTests || 0,
            completedTests: statsData.completedTests || 0,
            cancelledBookings: statsData.cancelledBookings || 0,
            activeFranchises: franchisees.length,
            franchiseCommission: Math.round((statsData.franchiseCommission || 0) * 100) / 100,
            commissionBookings: statsData.commissionBookings || 0
        },
        charts: {
            monthlyRevenue: {
                labels: monthlyEntries.map(item => item._id),
                data: monthlyEntries.map(item => Math.round(item.revenue)),
                counts: monthlyEntries.map(item => item.count)
            },
            dailyRevenue: {
                labels: dailyChartLabels,
                data: dailyChartData,
                counts: dailyChartCounts,
                commission: dailyChartCommission,
                mode: dailyMode
            },
            topTests: {
                labels: topTestEntries.map(item => item._id),
                data: topTestEntries.map(item => item.count)
            }
        },
        recentBookings,
        franchisees
    };

    return res.status(200).json(response);
});

// ---------------------------------------------------------------------------
// Samples page: Accept / Reject / Lose (lab side)
// ---------------------------------------------------------------------------
const ON_HOLD_STATUS_VALUES = ["on hold", "hold", ""];
const normalizeStatusKey = (status) => String(status || "").trim().toLowerCase();

const sanitizeAcceptedBarcodeEntry = (barcode = {}, code) => ({
    barcode: code,
    sampleType: String(barcode.sampleType || "").trim(),
    testandpannelArray: Array.isArray(barcode.testandpannelArray)
        ? barcode.testandpannelArray.map((name) => String(name || "").trim()).filter(Boolean)
        : [],
    testIds: Array.isArray(barcode.testIds)
        ? barcode.testIds
            .filter((entry) => entry && mongoose.Types.ObjectId.isValid(String(entry.id || "")))
            .map((entry) => ({ id: entry.id, collectionName: String(entry.collectionName || "") }))
        : [],
});

// Accept one sample barcode of a booking.
const updatebookingstatus = asyncHandler(async (req, res) => {
    const { barcode, status, bookingId } = req.body;
    const actor = resolveActor(req.user);
    if (!actor.isLabSide) {
        return res.status(403).json({ message: "Only the lab can accept samples." });
    }
    if (status !== undefined && status !== BOOKING_STATUS.pending) {
        return res.status(400).json({ message: "Invalid status for sample acceptance." });
    }

    const tenantId = actor.tenantId;
    const code = String(barcode?.barcode || "").trim();
    const cleanBookingId = String(bookingId || "").trim();
    if (!code || !cleanBookingId) {
        return res.status(400).json({ message: "Barcode and booking are required." });
    }

    const booking = await newBooking.findOne({ tenantId, bookingId: cleanBookingId })
        .select("_id bookingId status patientName tableData.barcodeId tableData.confirmBarcodeId")
        .lean();
    if (!booking) {
        return res.status(404).json({ message: "Booking not found." });
    }
    if (isCancelledStatus(booking.status)) {
        return res.status(400).json({ message: "This booking is cancelled. Its samples cannot be accepted." });
    }
    const belongsToBooking = (booking.tableData || []).some(
        (row) => String(row?.barcodeId || "").trim() === code || String(row?.confirmBarcodeId || "").trim() === code
    );
    if (!belongsToBooking) {
        return res.status(400).json({ message: `Barcode ${code} does not belong to booking ${cleanBookingId}.` });
    }

    const existingBarcode = await acceptedBarcode.findOne({
        tenantId,
        "barcodes.barcode": code,
    }).select("_id").lean();
    if (existingBarcode) {
        return res.status(400).json({ message: "This barcode is already accepted." });
    }

    await acceptedBarcode.updateOne(
        { tenantId, bookingId: cleanBookingId },
        { $push: { barcodes: sanitizeAcceptedBarcodeEntry(barcode, code) } },
        { upsert: true }
    );

    // The first accepted sample moves an "On Hold" franchise booking to
    // pending; a booking already in progress keeps its status.
    let updatedStatus = booking;
    if (ON_HOLD_STATUS_VALUES.includes(normalizeStatusKey(booking.status))) {
        updatedStatus = await newBooking.findOneAndUpdate(
            { _id: booking._id, tenantId },
            { $set: { status: BOOKING_STATUS.pending } },
            { new: true }
        ).lean() || booking;
    }

    if (req.user.role === 'staff') {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "other",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: `${req.user.fullName} accepted barcode samples`,
                        bookingName: updatedStatus.patientName,
                        sample: code,
                        bookingId: updatedStatus.bookingId,
                    },
                    reference: {
                        model: "Booking",
                        id: updatedStatus._id
                    },
                    timestamp: new Date()
                }
            }
        });
    }

    return res.status(200).json({ message: "this barcode sample accepted and booking status updated" });
})

// Reject (cancel) a booking from the Samples / All Cases pages.
// Uses the booking cancellation lifecycle: the franchise wallet is refunded,
// commissions are reversed, barcodes released, and a booking can never be
// refunded twice (the cancel claims the booking atomically).
const rejectBookingcontroller = async (req, res) => {
    try {
        const { bookingId, reason } = req.body || {};
        const cleanBookingId = String(bookingId || "").trim();
        if (!cleanBookingId) {
            return res.status(400).json({ message: "Booking is required." });
        }
        const actor = resolveActor(req.user);
        const booking = await newBooking.findOne({ tenantId: actor.tenantId, bookingId: cleanBookingId }).lean();
        assertCanManage(booking, actor, "cancel");

        const result = await cancelBooking({
            booking,
            actor,
            reason: String(reason || "").trim() || "Sample rejected",
            retentionDays: DEFAULT_RETENTION_DAYS,
        });

        const refundText = result.refundAmount > 0
            ? ` ₹${result.refundAmount} refunded to the booking wallet${result.commissionReversed > 0 ? `, ₹${result.commissionReversed} commission reversed` : ""}.`
            : "";
        return res.status(200).json({
            message: `Booking ${result.bookingId} cancelled.${refundText}`,
            ...result,
        });
    } catch (error) {
        if (error instanceof BookingLifecycleError) {
            return res.status(error.statusCode).json({ message: error.message });
        }
        console.error("Reject booking failed:", error);
        return res.status(500).json({ message: "Could not cancel the booking. Please try again." });
    }
};

const CompleteBookingcontroller = async (req, res) => {
    const { bookingid } = req.body;
    const tenantId = req.user?.tenantId?._id;

    if (!bookingid) {
        return res.status(400).json({ message: "bookingid is required" });
    }

    const bookingDoc = await newBooking.findOne({ bookingId: bookingid, tenantId })
        .select("status")
        .lean();

    if (!bookingDoc) {
        return res.status(404).json({ message: "Booking not found" });
    }

    if (isCancelledStatus(bookingDoc.status)) {
        return res.status(400).json({ message: "Cancelled booking status cannot be changed" });
    }

    // Status always comes from the saved report — a booking without saved
    // results must never be marked completed.
    const updatedStatus = await syncBookingStatusFromReport({ bookingId: bookingid, tenantId });

    if (!updatedStatus) {
        return res.status(400).json({ message: "Report results are not saved yet for this booking" });
    }

    // अगर staff का parentUser है तो उसे भी notify करें
    if (req.user.role === 'staff') {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "other",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: `${req.user.fullName} completed bookings status`,
                        bookingName: updatedStatus.patientName,
                        bookingId: updatedStatus.bookingId,
                    },
                    reference: {
                        model: "Booking",
                        id: updatedStatus._id
                    },
                    timestamp: new Date()
                }
            }
        });
    }

    return res.status(200).json({ message: "booking status updated successfully" });
}

const statusBookingcontroller = async (req, res) => {
    const { bookingid } = req.body;
    const tenantId = req.user?.tenantId?._id;
    const status = MANUAL_BOOKING_STATUSES.find(
        (allowed) => allowed.toLowerCase() === String(req.body.status || "").trim().toLowerCase()
    );

    if (!bookingid || !status) {
        return res.status(400).json({ message: `Invalid status. Allowed: ${MANUAL_BOOKING_STATUSES.join(", ")}` });
    }

    const bookingDoc = await newBooking.findOne({ bookingId: bookingid, tenantId })
        .select("status")
        .lean();

    if (!bookingDoc) {
        return res.status(404).json({ message: "Booking not found" });
    }

    if (isCancelledStatus(bookingDoc.status)) {
        return res.status(400).json({ message: "Cancelled booking status cannot be changed" });
    }

    const updatedStatus = await newBooking.findOneAndUpdate(
        { bookingId: bookingid, tenantId },
        { status },
        { new: true }
    );

    if (!updatedStatus) {
        return res.status(400).json({ message: "Status not updated" });
    }

    // अगर staff का parentUser है तो उसे भी notify करें
    if (req.user.role === 'staff') {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "booking_updated",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: `${req.user.fullName} updated booking ${status}`,
                        bookingName: updatedStatus.patientName,
                        bookingId: updatedStatus.bookingId,

                    },
                    reference: {
                        model: "Booking",
                        id: updatedStatus._id
                    },
                    timestamp: new Date()
                }
            }
        });
    }
    return res.status(200).json({ message: "booking status updated successfully" });
}

// "Lose": take back an accepted sample barcode (sample lost / to be recollected).
const deleteBarcode = asyncHandler(async (req, res) => {
    const { barcodeId } = req.body;
    const actor = resolveActor(req.user);
    if (!actor.isLabSide) {
        return res.status(403).json({ message: "Only the lab can mark a sample as lost." });
    }

    const code = String(barcodeId || "").trim();
    if (!code) {
        return res.status(400).json({ message: "Barcode is required." });
    }
    const tenantId = actor.tenantId;

    const savedBarcode = await acceptedBarcode.findOne({ tenantId, "barcodes.barcode": code });
    if (!savedBarcode) {
        return res.status(404).json({ message: "this barcode is not recieved" });
    }

    const booking = await newBooking.findOne({ tenantId, bookingId: savedBarcode.bookingId })
        .select("_id bookingId status isreportready")
        .lean();
    if (booking?.isreportready) {
        return res.status(400).json({ message: "The report of this booking is already processed. The sample cannot be marked lost." });
    }

    await acceptedBarcode.updateOne(
        { _id: savedBarcode._id, tenantId },
        { $pull: { barcodes: { barcode: code } } }
    );

    await releasePrePrintedBarcodesForBooking({
        tenantId,
        barcodes: [code],
        cleanupAcceptedBarcodes: false,
    });

    // No accepted sample left: the booking waits for its sample again.
    const remaining = await acceptedBarcode.findOne({ _id: savedBarcode._id }).select("barcodes.barcode").lean();
    let bookingStatus = booking?.status;
    if (booking && !(remaining?.barcodes || []).length && normalizeStatusKey(booking.status) === "pending") {
        await newBooking.updateOne(
            { _id: booking._id, tenantId, status: booking.status },
            { $set: { status: BOOKING_STATUS.onHold } }
        );
        bookingStatus = BOOKING_STATUS.onHold;
    }

    if (req.user.role === 'staff') {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "other",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: `${req.user.fullName} Deleted Barcode`,
                        barcodeId: code,

                    },
                    reference: {
                        model: "Booking",
                        id: savedBarcode._id
                    },
                    timestamp: new Date()
                }
            }
        });
    }

    return res.status(200).json({
        message: "this Barcode sample deleted successfully",
        bookingId: savedBarcode.bookingId,
        bookingStatus,
        remainingAccepted: (remaining?.barcodes || []).length,
    });
});

const getbarcodebooking = asyncHandler(async (req, res) => {
    const { barcodeId } = req.body;
    const tid = req.user.tenantId._id;
    const code = String(barcodeId || "").trim();
    if (!code) {
        return res.status(400).json({ message: "Enter a barcode." });
    }
    // Sample reception is a lab desk: a franchise must not read other
    // branches' patients by typing their barcodes.
    if (!resolvePrincipal(req.user).isLabSide) {
        return res.status(403).json({ message: "Only the lab can look up samples by barcode." });
    }

    try {
        const data = await getbarcodetestsandpanels(tid, code);
        const [accepted, owner] = await Promise.all([
            acceptedBarcode.exists({ tenantId: tid, bookingId: data.booking.bookingId, "barcodes.barcode": code }),
            data.booking.createdBy
                ? User.findById(data.booking.createdBy).select("fullName username role").lean()
                : null,
        ]);
        return res.status(200).json({
            ...data,
            sampleAccepted: Boolean(accepted),
            bookedBy: owner ? { fullName: owner.fullName || "", username: owner.username || "", role: owner.role || "" } : null,
        });
    } catch (error) {
        if (error instanceof ApiError) {
            return res.status(error.statusCode).json({ message: error.message });
        }
        throw error;
    }
})
async function getbarcodetestsandpanels(tid, barcodeId) {
    const barcodeBooking = await newBooking.findOne(
        {
            tenantId: tid,
            "tableData.barcodeId": barcodeId,
            status: { $nin: ["cancelled", "canceled"] },
        }
    ) || await newBooking.findOne(
        {
            tenantId: tid,
            "tableData.barcodeId": barcodeId
        }
    );

    if (!barcodeBooking) {
        throw new ApiError(404, "No booking found for this barcode.");
    }

    if (isCancelledStatus(barcodeBooking.status)) {
        throw new ApiError(400, "this booking is already cancelled");
    }

    // Check tableData
    if (!barcodeBooking.tableData || barcodeBooking.tableData.length === 0) {
        throw new ApiError(400, "No table data found for this booking");
    }

    const barcodeIndex = barcodeBooking.tableData.findIndex(item => item.barcodeId === barcodeId);
    const barcodeobject = barcodeIndex >= 0 ? barcodeBooking.tableData[barcodeIndex] : null;

    if (!barcodeobject) {
        throw new ApiError(404, "Barcode not found in this booking");
    }

    const expandedRows = await resolveExpandedItemsForBookingRows({
        rows: barcodeBooking.tableData,
        tenantId: tid,
        resolvers: bookingCatalogResolvers,
    });

    const { testnames, testObjects } = expandedRows[barcodeIndex] || { testnames: [], testObjects: [] };

    return {
        booking: barcodeBooking,
        bookedtest: barcodeobject.testName,
        message: "barcode bookings retrieved successfully",
        sampletype: barcodeobject.typeOfSample,
        testandpannels: testnames,
        testIds: testObjects,
        barcodeobject
    };
}

const getbarcodetestsandpannels = asyncHandler(async (req, res) => {

    const { barcodeId, tests, sampletype, bookingId } = req.body;
    const tenantId = req.user?.tenantId?._id || req.user?.tenantId || null;

    const barcode = await getBarcodeTestsAndPanelsCore({
        barcodeId,
        tests,
        sampletype,
        tenantId
    });

    return res.status(200).json(barcode);
})

async function getBarcodeTestsAndPanelsCore({ barcodeId, tests, sampletype, tenantId = null }) {
    const barcode = {};
    const testandpannelArray = [];

    console.log("this is barcodeId", barcodeId, "that is testnames", tests, "sampletype", sampletype);

    const resolveSingleItemByName = async (itemName, isSingleSample = false) => {
        const cleanName = String(itemName || "").trim();
        if (!cleanName) return;

        const { resolvedByName: pkgByName } = await bookingCatalogResolvers.resolvePackagesByRefs({
            names: [cleanName],
            tenantId,
        });
        const pkg = pkgByName.get(cleanName.toLowerCase());
        if (pkg) {
            const matchedNames = [];
            for (const test of pkg.testIds || []) {
                const samples = extractTestSampleTypes(test);
                if (matchesBookingSampleType(samples, sampletype, isSingleSample)) {
                    if (test?.Name) matchedNames.push(test.Name);
                }
            }
            for (const panel of pkg.pannelIds || []) {
                const samples = deriveLivePanelSampleTypes(panel);
                if (matchesBookingSampleType(samples, sampletype, isSingleSample)) {
                    if (panel?.name) matchedNames.push(panel.name);
                }
            }
            // Rescue all package tests/panels if none matched when sampletype wasn't paired
            if (matchedNames.length === 0) {
                (pkg.testIds || []).forEach((t) => { if (t?.Name) matchedNames.push(t.Name); });
                (pkg.pannelIds || []).forEach((p) => { if (p?.name) matchedNames.push(p.name); });
            }
            testandpannelArray.push(...matchedNames);
            return;
        }

        const [{ resolvedByName: testByName }, { resolvedByName: panelByName }] = await Promise.all([
            bookingCatalogResolvers.resolveTestsByRefs({ names: [cleanName], tenantId }),
            bookingCatalogResolvers.resolvePanelsByRefs({ names: [cleanName], tenantId }),
        ]);

        const singleTest = testByName.get(cleanName.toLowerCase());
        if (singleTest?.Name) {
            testandpannelArray.push(singleTest.Name);
        }

        const panel = panelByName.get(cleanName.toLowerCase());
        if (panel?.name) {
            testandpannelArray.push(panel.name);
        }
    };

    if (tests) {
        const items = String(tests).includes(",")
            ? String(tests).split(",").map((s) => s.trim()).filter(Boolean)
            : [String(tests).trim()].filter(Boolean);

        for (const element of items) {
            await resolveSingleItemByName(element, items.length === 1 && !sampletype);
        }
    }

    barcode.barcode = barcodeId;
    barcode.sampleType = sampletype;
    barcode.testandpannelArray = [...new Set(testandpannelArray.filter(Boolean))];

    return barcode;
}

const bookingreportgenOrnot = asyncHandler(async (req, res) => {
    const { bookingid } = req.body

    const updatedisreportready = await newBooking.findOneAndUpdate(
        { bookingId: bookingid }, { isreportready: true }, { new: true }
    )

    if (!updatedisreportready) {
        throw new Error("isreportready not updated");
    }
    // अगर staff का parentUser है तो उसे भी notify करें
    if (req.user.role === 'staff') {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "booking_updated",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: `${req.user.fullName} Marked report as ready`,
                        bookingName: updatedisreportready.patientName,
                        bookingId: updatedisreportready.bookingId,

                    },
                    reference: {
                        model: "Booking",
                        id: updatedisreportready._id
                    },
                    timestamp: new Date()
                }
            }
        });
    }

    return res.status(200).json(new ApiResponse(200, updatedisreportready, "updated isreportready successfully"));
})

const getthirtydayspreviousBookingsController = asyncHandler(async (req, res) => {
    // Calculate the date 30 days ago from today
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    // Retrieve bookings from the last 30 days, sorted by 'createdAt' in descending order
    const bookings = await newBooking.find({
        createdAt: { $gte: thirtyDaysAgo }
    }).sort({ createdAt: -1 });

    if (!bookings || bookings.length === 0) {
        throw new ApiError(404, "No bookings found in the last 30 days");
    }

    return res.status(200).json(new ApiResponse(200, bookings, "Bookings from the last 30 days retrieved successfully"));
});

const getTestNameController = async (req, res) => {
    const { bookingId } = req.body;
    const tid = req.user?.tenantId?._id || req.user?.tenantId;

    try {
        console.log("Received bookingId:", bookingId);

        let [barcodes, bookingDoc] = await Promise.all([
            acceptedBarcode.findOne({
                tenantId: tid,
                bookingId: bookingId
            }),
            newBooking.findOne({
                tenantId: tid,
                bookingId: bookingId
            })
        ]);

        const hasValidBarcodes = barcodes
            && Array.isArray(barcodes.barcodes)
            && barcodes.barcodes.length > 0
            && barcodes.barcodes.some(b => Array.isArray(b.testIds) && b.testIds.length > 0);

        if (!hasValidBarcodes && bookingDoc && Array.isArray(bookingDoc.tableData) && bookingDoc.tableData.length > 0) {
            const healedRows = await buildAcceptedBarcodeRowsForSync({
                tenantId: tid,
                bookingId: bookingId,
                existingBookingId: bookingDoc._id,
                tableData: bookingDoc.tableData
            });

            if (healedRows.length > 0) {
                await syncAcceptedBarcodesForBooking({
                    tenantId: tid,
                    bookingId: bookingId,
                    tableData: healedRows,
                    mode: "replace"
                });
                barcodes = await acceptedBarcode.findOne({
                    tenantId: tid,
                    bookingId: bookingId
                });
            }
        }

        if (!barcodes && !bookingDoc) {
            console.log("no barcodes found");
            return res.status(404).json({ message: "No test and panels found for this booking ID." });
        }

        const mergedResult = await resolveBookedInvestigationsForLabReport({
            tenantId: tid,
            acceptedBarcodeDoc: barcodes,
            bookingDoc,
            resolvers: bookingCatalogResolvers,
            hydrateCategories: hydrateCategoriesOnBarcodeResult,
        });

        return res.status(200).json([mergedResult]);
    } catch (error) {
        console.error("Error fetching barcodes:", error.message);
        return res.status(500).json({ message: "Internal server error." });
    }
};

const getallbarcodesController = async (req, res) => {

    try {

        // Find barcodes scoped to current tenant when authenticated
        const tenantFilter = req.user?.tenantId?._id
            ? { tenantId: req.user.tenantId._id }
            : {};
        const barcodes = await acceptedBarcode.find(tenantFilter);

        // Handle case when no data is found
        if (!barcodes) {
            console.log("no barcodes found")
            return res.status(404).json({ message: "No test and panels found for this booking ID." });
        }

        // Return data if found
        return res.status(200).json(barcodes);
    } catch (error) {
        // Handle server errors
        console.error("Error fetching barcodes:", error.message);
        return res.status(500).json({ message: "Internal server error." });
    }
};
// GET: Fetch bookings
// ---------------------------------------------------------------------------
// Booking lists (List Booking, All Reports, Pending, Report Complete, Dashboard)
// ---------------------------------------------------------------------------
const IST_OFFSET_MS = 330 * 60 * 1000;

/** Start / end of an Indian calendar day, from "YYYY-MM-DD" or any date string. */
function parseIstDayBoundary(value, endOfDay) {
    const raw = String(value || "").trim();
    if (!raw || raw === "undefined" || raw === "null") return null;
    let day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
    if (!day) {
        const instant = new Date(raw);
        if (Number.isNaN(instant.getTime())) return undefined;
        day = new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
    }
    const boundary = new Date(`${day}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+05:30`);
    return Number.isNaN(boundary.getTime()) ? undefined : boundary;
}

/**
 * Whose bookings a list may show (a createdBy filter), or null for the whole lab.
 * - nothing asked: the signed-in account (staff: their parent); the lab side
 *   sees the whole lab when `labSeesAll` is set;
 * - "network": the account and its whole franchise downline;
 * - an id: that account, only when it is the signed-in account or in its network.
 */
async function resolveBookingOwnerFilter(req, requestedId, { labSeesAll = false } = {}) {
    const principal = resolvePrincipal(req.user);
    const raw = String(requestedId || "").trim();
    const isEmpty = !raw || raw === "undefined" || raw === "null";
    if (isEmpty) {
        return labSeesAll && principal.isLabSide ? null : principal.objectId;
    }
    if (raw === principal.id || raw === String(req.user._id)) {
        return principal.objectId;
    }
    if (raw === "network" || raw === "all") {
        if (principal.isLabSide) return null;
        return { $in: await getDownlineIds(principal.id, principal.tenantId, { includeRoot: true }) };
    }
    const target = await loadManagedUser(principal, raw, { allowSelf: true, projection: "_id" });
    return target._id;
}

const sendListError = (res, error) => {
    const statusCode = Number(error?.statusCode) || 500;
    if (statusCode >= 500) console.error('Error fetching bookings:', error);
    return res.status(statusCode).json({
        success: false,
        error: 'Failed to fetch bookings',
        message: statusCode >= 500 ? 'Failed to fetch bookings' : error.message,
    });
};

const loadBooking = asyncHandler(async (req, res) => {
    try {
        const { status, startDate, endDate, franchiseeId } = req.query;
        const query = { tenantId: req.user.tenantId._id };

        const ownerFilter = await resolveBookingOwnerFilter(req, franchiseeId);
        if (ownerFilter) query.createdBy = ownerFilter;

        const statusFilter = status ? buildBookingStatusFilter(status) : null;
        if (statusFilter) query.status = statusFilter;

        if (startDate || endDate) {
            const from = parseIstDayBoundary(startDate, false);
            const to = parseIstDayBoundary(endDate, true);
            if (from === undefined || to === undefined) {
                return res.status(400).json({ success: false, error: 'Invalid date format' });
            }
            if (from || to) {
                query.createdAt = {};
                if (from) query.createdAt.$gte = from;
                if (to) query.createdAt.$lte = to;
            }
        } else {
            // Default: the last 24 hours
            const now = new Date();
            query.createdAt = { $gte: new Date(now.getTime() - 24 * 60 * 60 * 1000), $lte: now };
        }

        const rawBookings = await newBooking.find(query)
            .populate('createdBy', 'fullName username role branding.labHeading')
            .sort({ createdAt: -1 })
            .limit(5000)
            .lean();

        const bookings = await enrichBookingsWithHeaderMeta(rawBookings, {
            UserModel: User,
            TenantModel: Tenant,
            tenantId: req.user.tenantId._id,
        });

        return res.status(200).json({
            success: true,
            count: bookings.length,
            data: bookings
        });
    } catch (error) {
        return sendListError(res, error);
    }
});

const loadAllBooking = asyncHandler(async (req, res) => {
    try {
        const { userId, franchiseeId, startDate, endDate, status } = req.query;
        const query = { tenantId: req.user.tenantId._id };

        const ownerFilter = await resolveBookingOwnerFilter(req, franchiseeId || userId, { labSeesAll: true });
        if (ownerFilter) query.createdBy = ownerFilter;

        const statusFilter = status ? buildBookingStatusFilter(status) : null;
        if (statusFilter) query.status = statusFilter;

        if (startDate || endDate) {
            const from = parseIstDayBoundary(startDate, false);
            const to = parseIstDayBoundary(endDate, true);
            if (from === undefined || to === undefined) {
                return res.status(400).json({ success: false, error: 'Invalid date format' });
            }
            if (from || to) {
                query.createdAt = {};
                if (from) query.createdAt.$gte = from;
                if (to) query.createdAt.$lte = to;
            }
        }

        const rawBookings = await newBooking.find(query)
            .populate('createdBy', 'fullName username role branding.labHeading')
            .sort({ createdAt: -1 })
            .limit(5000)
            .lean();

        const bookings = await enrichBookingsWithHeaderMeta(rawBookings, {
            UserModel: User,
            TenantModel: Tenant,
            tenantId: req.user.tenantId._id,
        });

        return res.status(200).json({
            success: true,
            count: bookings.length,
            data: bookings
        });
    } catch (error) {
        return sendListError(res, error);
    }
});

const getBookingcontroller = async (req, res) => {
    try {
        const { value1, id, bookingId } = req.body;
        const requestedIdentifier = String(value1 || bookingId || id || "").trim();

        if (!requestedIdentifier) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        // 1. Try finding by bookingId using tenant access query
        let booking = await newBooking.findOne({
            ...buildBookingAccessQuery(req, requestedIdentifier),
            status: { $ne: "cancelled" }
        });

        // 2. If not found, and id was passed or requestedIdentifier is a valid ObjectId, search by _id
        const docId = id || (mongoose.Types.ObjectId.isValid(requestedIdentifier) ? requestedIdentifier : null);
        if (!booking && docId && mongoose.Types.ObjectId.isValid(docId)) {
            booking = await newBooking.findOne({
                ...buildBookingAccessQuery(req, docId, { useDocumentId: true }),
                status: { $ne: "cancelled" }
            });
        }

        // 3. If still not found, try case-insensitive bookingId match within tenant
        if (!booking) {
            const tenantId = req.user.tenantId?._id || req.user.tenantId;
            const fallbackQuery = {
                tenantId,
                bookingId: { $regex: new RegExp(`^${requestedIdentifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
                status: { $ne: "cancelled" }
            };
            if (!canManageBookingsAcrossTenant(req)) {
                fallbackQuery.createdBy = getEffectiveBookingUserId(req);
            }
            booking = await newBooking.findOne(fallbackQuery);
        }

        if (!booking) {
            return res.status(404).json({ message: "Booking not found or cancelled" });
        }

        const tenantId = req.user.tenantId?._id || req.user.tenantId;
        const bookingObj = booking.toObject ? booking.toObject() : { ...booking };

        try {
            const linkedReport = await reports.findOne(
                { bookingId: bookingObj.bookingId, ...(tenantId ? { tenantId } : {}) },
                {
                    categorizedPDF: 1,
                    registeredOn: 1,
                    collectedOn: 1,
                    receivedOn: 1,
                    reportedOn: 1,
                    year: 1,
                    gender: 1,
                    patientName: 1,
                    labName: 1,
                    savedLab: 1,
                    franchisee: 1,
                    subFranchisee: 1,
                    createdbyuser: 1,
                }
            ).lean();
            if (linkedReport) {
                if (!bookingObj.registeredOn && linkedReport.registeredOn) bookingObj.registeredOn = linkedReport.registeredOn;
                if (!bookingObj.collectedOn && linkedReport.collectedOn) bookingObj.collectedOn = linkedReport.collectedOn;
                if (!bookingObj.receivedOn && linkedReport.receivedOn) bookingObj.receivedOn = linkedReport.receivedOn;
                if (!bookingObj.reportedOn && linkedReport.reportedOn) bookingObj.reportedOn = linkedReport.reportedOn;
                if (!normalizeAgeText(bookingObj.year) && normalizeAgeText(linkedReport.year)) bookingObj.year = normalizeAgeText(linkedReport.year);
                if (!bookingObj.gender && linkedReport.gender) bookingObj.gender = linkedReport.gender;
                if (!cleanHeaderText(bookingObj.labName) && cleanHeaderText(linkedReport.labName)) bookingObj.labName = linkedReport.labName;
                if (typeof bookingObj.categorizedPDF !== "boolean" && typeof linkedReport.categorizedPDF === "boolean") {
                    bookingObj.categorizedPDF = linkedReport.categorizedPDF;
                }
            }
        } catch (e) {}

        const [enrichedBooking] = await enrichBookingsWithHeaderMeta([bookingObj], {
            UserModel: User,
            TenantModel: Tenant,
            tenantId,
        });

        return res.status(200).json(enrichedBooking || bookingObj);
    } catch (error) {
        console.error("Error fetching booking:", error);
        return res.status(500).json({ message: "Something went wrong while fetching booking" });
    }
};

const editBookingController = async (req, res) => {
    try {
        const {
            bookingId, date, time, courierName, courierId, patientName,
            year, gender, patientPhone, doctorName, labName, franchisee,
            clinicalHistory, subFranchisee, savedDoctor, savedLab, savedDoctorEmail
        } = req.body;

        let { subFranchiseeId, savedDoctorId, savedLabId } = req.body;

        subFranchiseeId = normalizeOptionalObjectIdInput(subFranchiseeId, "subFranchiseeId");
        savedDoctorId = normalizeOptionalObjectIdInput(savedDoctorId, "savedDoctorId");
        savedLabId = normalizeOptionalObjectIdInput(savedLabId, "savedLabId");

        // 🔍 Pehle purani booking lao
        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const booking = await newBooking.findOne(buildBookingAccessQuery(req, bookingId));
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        if (isCancelledStatus(booking.status)) {
            return res.status(400).json({ message: "Cancelled booking cannot be updated" });
        }

        // The edited booking must keep a patient name and an age: the ones
        // sent, else the saved ones.
        const nextPatientName = patientName !== undefined ? patientName : booking.patientName;
        if (!String(nextPatientName || "").trim()) {
            return res.status(400).json({ message: "Patient Name is required" });
        }
        const editAgeError = getPatientAgeError(year !== undefined ? year : booking.year);
        if (editAgeError) {
            return res.status(400).json({ message: editAgeError });
        }

        let filelink;
        if (req.files && req.files.file && req.files.file.length > 0) {
            const uploadableFilepath = req.files.file[0].path;
            filelink = await storeLocalFile(uploadableFilepath, {
                category: "documents",
                fileName: req.files.file[0].originalname,
            });
        }

        // 🆕 New values object
        const nextEditYear = year !== undefined ? normalizeAgeText(year) : normalizeAgeText(booking.year);
        const updates = {
            courierName,
            courierId,
            patientName,
            date,
            time,
            year: nextEditYear,
            gender,
            patientPhone,
            doctorName,
            labName: cleanHeaderText(labName) || resolveBookingLabName({ labName, savedLab, subFranchisee, franchisee }, { booking, tenant: req.user?.tenantId }),
            franchisee,
            clinicalHistory,
            file: filelink?.url ?? booking.file,
            subFranchisee: subFranchisee || "",
            subFranchiseeId,
            savedDoctor: savedDoctor || "",
            savedDoctorId,
            savedDoctorEmail: normalizeOptionalEmail(savedDoctorEmail),
            savedDoctorMeta: buildDoctorSnapshot(
                {
                    _id: savedDoctorId || undefined,
                    displayName: savedDoctor || doctorName || "",
                    email: savedDoctorEmail || "",
                },
                {
                    savedDoctor,
                    doctorName,
                    savedDoctorEmail,
                }
            ),
            savedLab: savedLab || "",
            savedLabId
        };

        // 🧠 CHANGE TRACKING LOGIC with proper comparison
        let historyLogs = [];

        Object.keys(updates).forEach((field) => {
            let oldValue = booking[field];
            let newValue = updates[field];

            // ✅ Skip null/undefined checks - normalize
            if (oldValue === null || oldValue === undefined) oldValue = "";
            if (newValue === null || newValue === undefined) newValue = "";

            // ✅ Special handling for Date field
            if (field === 'date') {
                // Convert both to YYYY-MM-DD format for comparison
                const oldDate = oldValue ? new Date(oldValue).toISOString().split('T')[0] : "";
                const newDate = newValue ? new Date(newValue).toISOString().split('T')[0] : "";
                
                if (oldDate === newDate) {
                    return; // Skip if dates are same
                }
                
                // Store actual Date objects for history
                oldValue = oldValue ? new Date(oldValue) : "";
                newValue = newValue ? new Date(newValue) : "";
            }
            
            // ✅ Special handling for ObjectId fields
            else if (field === 'subFranchiseeId' || field === 'savedDoctorId' || field === 'savedLabId') {
                // Convert to string for comparison
                const oldId = oldValue ? oldValue.toString() : "";
                const newId = newValue ? newValue.toString() : "";
                
                if (oldId === newId) {
                    return; // Skip if IDs are same
                }
            }
            
            // ✅ String fields - trim and normalize
            else if (typeof oldValue === 'string' && typeof newValue === 'string') {
                oldValue = oldValue.trim();
                newValue = newValue.trim();
                
                if (oldValue === newValue) {
                    return; // Skip if strings are same
                }
            }
            
            // ✅ General comparison for other fields
            else {
                if (JSON.stringify(oldValue) === JSON.stringify(newValue)) {
                    return; // Skip if values are same
                }
            }

            // 📝 Log the change
            historyLogs.push({
                fieldName: field,
                oldValue: booking[field], // Store original value from DB
                newValue: updates[field],  // Store new value from request
                editedById: req.user._id,
                editedByName: req.user.fullName,
                editedAt: new Date()
            });

            booking[field] = updates[field]; // apply change
        });

        // 📝 History push only if changes exist
        if (historyLogs.length > 0) {
            booking.editHistory.push(...historyLogs);
        }

        await booking.save();

        // 🔔 Activity log (staff case)
        if (req.user.role === 'staff' && historyLogs.length > 0) {
            await User.findByIdAndUpdate(req.user._id, {
                $push: {
                    activities: {
                        activityType: "booking_updated",
                        details: {
                            staffId: req.user._id,
                            staffName: req.user.fullName,
                            action: `${req.user.fullName} edited booking fields.`,
                            bookingName: booking.patientName,
                            bookingId: booking.bookingId,
                        },
                        reference: {
                            model: "Booking",
                            id: booking._id
                        },
                        timestamp: new Date()
                    }
                }
            });
        }

        return res.status(200).json({
            message: historyLogs.length > 0 ? "Booking updated successfully" : "No changes detected",
            data: booking,
            changesTracked: historyLogs.length
        });

    } catch (error) {
        console.error("Edit booking error:", error);
        return res.status(500).json({ message: "Server error while updating booking" });
    }
};

const searchit = asyncHandler(async (req, res) => {
    let userId;
    if (req.user.role === 'staff') {
        userId = req.user.parentUser
    } else {
        userId = req.user._id
    }
    const search = req.query.search || ''; // Extract 'search' from the query
    // Typed text is matched literally: "(" or "+" in a name must not break the query.
    const safeSearch = escapeRegex(String(search).slice(0, 100));
    try {
        // Use a regex for flexible search
        const bookings = await newBooking.find({
            $and: [
                { createdBy: userId },
                { tenantId: req.user.tenantId._id },
                {
                    $or: [
                        { bookingId: { $regex: safeSearch, $options: 'i' } },
                        { patientName: { $regex: safeSearch, $options: 'i' } },
                        { "tableData.barcodeId": { $regex: safeSearch, $options: 'i' } }
                    ]
                }
            ]
        });

        res.status(200).json({ bookings });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to fetch bookings.' });
    }
});

const updategeneratedbillvariable = async (req, res) => {
    const { bookingid } = req.params;

    // console.log(bookingid);
    // Lab side: any booking of the lab. Franchise side: its own bookings only.
    const billPrincipal = resolvePrincipal(req.user);
    const billQuery = { tenantId: billPrincipal.tenantId, bookingId: bookingid };
    if (!billPrincipal.isLabSide) billQuery.createdBy = billPrincipal.objectId;
    const updateddoc = await newBooking.findOneAndUpdate(
        billQuery,
        { billGenerated: true },
        { new: true }
    );

    if (!updateddoc) {
        console.log(updateddoc);
        return res.status(501).json("something went wrong! try again");
    }

    // अगर staff का parentUser है तो उसे भी notify करें
    if (req.user.role === 'staff') {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "other",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: `${req.user.fullName} updated billGenerated to true for a booking`,
                        bookingName: updateddoc.patientName,
                        bookingId: updateddoc.bookingId,

                    },
                    reference: {
                        model: "Booking",
                        id: updateddoc._id
                    },
                    timestamp: new Date()
                }
            }
        });
    }

    return res.status(200).json(updateddoc);
}

const HoldBookings = asyncHandler(async (req, res) => {
    let userId;
    if (req.user.role === 'staff') {
        userId = req.user.parentUser;
    } else {
        userId = req.user._id;
    }
    const tenantId = req.user.tenantId;

    const holdList = await newBooking.aggregate([
        {
            $match: {
                createdBy: new mongoose.Types.ObjectId(userId),
                tenantId: new mongoose.Types.ObjectId(tenantId._id),
                status: { $in: ["Hold", "clinical"] }
            }
        },
        { $sort: { createdAt: -1 } },
        {
            $lookup: {
                from: "conversations",
                let: { bId: "$bookingId" },
                pipeline: [
                    {
                        $match: {
                            $expr: {
                                $and: [
                                    { $eq: ["$bookingId", "$$bId"] },
                                    { $eq: ["$tenantId", new mongoose.Types.ObjectId(tenantId._id)] }
                                ]
                            }
                        }
                    },
                    { $project: { messages: 1, _id: 0 } }
                ],
                as: "convData"
            }
        },
        {
            $addFields: {
                messages: { $arrayElemAt: ["$convData.messages", 0] }
            }
        },
        { $project: { convData: 0 } }
    ]);

    if (!holdList || holdList.length === 0) {
        return res.status(200).json(new ApiResponse(200, "empty"));
    }

    return res.status(200).json(new ApiResponse(200, holdList, "Hold bookings fetched successfully"));
});

const canceledBookings = asyncHandler(async (req, res) => {
    let userId;
    if (req.user.role === 'staff') {
        userId = req.user.parentUser;
    } else {
        userId = req.user._id;
    }
    const tenantId = req.user.tenantId;

    const cancelList = await newBooking.aggregate([
        {
            $match: {
                createdBy: new mongoose.Types.ObjectId(userId),
                tenantId: new mongoose.Types.ObjectId(tenantId._id),
                status: "cancelled"
            }
        },
        { $sort: { createdAt: -1 } },
        {
            $lookup: {
                from: "conversations",
                let: { bId: "$bookingId" },
                pipeline: [
                    {
                        $match: {
                            $expr: {
                                $and: [
                                    { $eq: ["$bookingId", "$$bId"] },
                                    { $eq: ["$tenantId", new mongoose.Types.ObjectId(tenantId._id)] }
                                ]
                            }
                        }
                    },
                    { $project: { messages: 1, _id: 0 } }
                ],
                as: "convData"
            }
        },
        {
            $addFields: {
                messages: { $arrayElemAt: ["$convData.messages", 0] }
            }
        },
        { $project: { convData: 0 } }
    ]);

    if (!cancelList || cancelList.length === 0) {
        return res.status(200).json(new ApiResponse(200, "empty"));
    }

    return res.status(200).json(new ApiResponse(200, cancelList, "Hold bookings fetched successfully"));
});

const countBookingsForAllTenants = asyncHandler(async (req, res) => {
    try {
        // Aggregate booking counts and join tenant details
        const bookingCounts = await testSchema.aggregate([
            { $group: { _id: "$tenantId", count: { $sum: 1 } } },
            {
                $lookup: {
                    from: "tenants", // MongoDB collection name (plural, lowercase)
                    localField: "_id",
                    foreignField: "_id",
                    as: "tenantDetails"
                }
            },
            { $unwind: "$tenantDetails" }
        ]);
        res.status(200).json(bookingCounts);
    } catch (error) {
        console.error("Error counting bookings for tenants:", error);
        res.status(500).json({ error: "Internal server error" });
    }
});


// URL parameter से bookingId लेने के लिए
const DeleteBookingByParamsController = asyncHandler(async (req, res) => {
    try {
        const { bookingId } = req.params;
        const tenantId = req.user.tenantId;
        // Validate bookingId
        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        // Find and delete the booking
        const deletedBooking = await newBooking.findOneAndDelete({
            tenantId: tenantId._id,
            bookingId: bookingId
        });

        if (!deletedBooking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        await releasePrePrintedBarcodesForBooking({
            tenantId: tenantId._id,
            bookingDoc: deletedBooking,
            bookingId: deletedBooking.bookingId,
            cleanupAcceptedBarcodes: true,
        });

        // अगर staff का parentUser है तो उसे भी notify करें
        if (req.user.role === 'staff') {
            await User.findByIdAndUpdate(req.user._id, {
                $push: {
                    activities: {
                        activityType: "booking_deleted",
                        details: {
                            staffId: req.user._id,
                            staffName: req.user.fullName,
                            action: `${req.user.fullName} updated deleted a booking`,
                            bookingName: deletedBooking.patientName,
                            bookingId: bookingId,

                        },
                        reference: {
                            model: "Booking",
                            id: deletedBooking._id
                        },
                        timestamp: new Date()
                    }
                }
            });
        }
        res.status(200).json({
            success: true,
            message: "Booking deleted successfully",
            deletedBooking: deletedBooking
        });

    } catch (err) {
        console.error("Booking deletion failed:", err);
        return res.status(500).json({
            message: "Failed to delete booking",
            error: process.env.NODE_ENV === 'development' ? err.message : undefined
        });
    }
});

const getAllCancelledBookingsController = asyncHandler(async (req, res) => {
    const { page = 1, limit = 50 } = req.query;
    const {
        regNo,
        patientName,
        gender,
        patientPhone,
        labName,
        status,
        franchisee,
        doctorName,
        barcode
    } = req.body;

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit, 10) || 50);
    const skip = (pageNum - 1) * limitNum;

    let query = {
        tenantId: new mongoose.Types.ObjectId(req.user.tenantId._id),
        status: { $in: ["cancelled", "canceled"] }
    };

    // Apply basic filters
    if (regNo) query.bookingId = { $regex: regNo, $options: 'i' };
    if (patientName) query.patientName = { $regex: patientName, $options: 'i' };
    if (gender) query.gender = { $regex: gender, $options: 'i' };
    if (patientPhone) query.patientPhone = { $regex: patientPhone, $options: 'i' };
    if (labName) query.labName = { $regex: labName, $options: 'i' };
    if (status) query.status = buildBookingStatusFilter(status);
    if (franchisee) query.createdbyuser = { $regex: franchisee, $options: 'i' };
    if (doctorName) query.doctorName = { $regex: doctorName, $options: 'i' };

    // Handle barcode filter efficiently
    if (barcode) {
        const barcodeDocs = await acceptedBarcode.find(
            { "barcodes.barcode": { $regex: barcode, $options: 'i' } },
            { bookingId: 1 }
        ).lean();

        if (barcodeDocs.length > 0) {
            const bookingIds = barcodeDocs.map(doc => doc.bookingId);
            query.bookingId = { $in: bookingIds };
        } else {
            return res.status(200).json({
                bookings: [],
                total: 0,
                page: pageNum,
                limit: limitNum,
            });
        }
    }

    const aggregationResults = await newBooking.aggregate([
        { $match: query },
        { $sort: { createdAt: -1 } },
        {
            $facet: {
                metadata: [{ $count: "total" }],
                bookings: [
                    { $skip: skip },
                    { $limit: limitNum },
                    {
                        $lookup: {
                            from: "acceptedbarcodes",
                            localField: "bookingId",
                            foreignField: "bookingId",
                            as: "barcodeDoc"
                        }
                    },
                    {
                        $addFields: {
                            acceptedbarcodeObj: { $arrayElemAt: ["$barcodeDoc", 0] }
                        }
                    },
                    {
                        $addFields: {
                            acceptedbarcode: {
                                $ifNull: [
                                    {
                                        $map: {
                                            input: { $ifNull: ["$acceptedbarcodeObj.barcodes", []] },
                                            as: "b",
                                            in: "$$b.barcode"
                                        }
                                    },
                                    []
                                ]
                            }
                        }
                    },
                    {
                        $lookup: {
                            from: "lisdatas",
                            localField: "acceptedbarcode",
                            foreignField: "lisData.sample_id",
                            as: "lisDocs"
                        }
                    },
                    {
                        $addFields: {
                            lisSampleSet: {
                                $map: {
                                    input: "$lisDocs",
                                    as: "ld",
                                    in: "$$ld.lisData.sample_id"
                                }
                            }
                        }
                    },
                    {
                        $addFields: {
                            barcodeDetails: {
                                $map: {
                                    input: "$acceptedbarcode",
                                    as: "code",
                                    in: {
                                        barcode: "$$code",
                                        isLisPresent: { $in: ["$$code", "$lisSampleSet"] }
                                    }
                                }
                            }
                        }
                    },
                    {
                        $addFields: {
                            isLisPresent: {
                                $gt: [
                                    {
                                        $size: {
                                            $filter: {
                                                input: "$barcodeDetails",
                                                as: "bd",
                                                cond: { $eq: ["$$bd.isLisPresent", true] }
                                            }
                                        }
                                    },
                                    0
                                ]
                            },
                            lisStats: {
                                total: { $size: "$barcodeDetails" },
                                withLis: {
                                    $size: {
                                        $filter: {
                                            input: "$barcodeDetails",
                                            as: "bd",
                                            cond: { $eq: ["$$bd.isLisPresent", true] }
                                        }
                                    }
                                },
                                withoutLis: {
                                    $size: {
                                        $filter: {
                                            input: "$barcodeDetails",
                                            as: "bd",
                                            cond: { $eq: ["$$bd.isLisPresent", false] }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    {
                        $project: {
                            barcodeDoc: 0,
                            acceptedbarcodeObj: 0,
                            lisDocs: 0,
                            lisSampleSet: 0
                        }
                    }
                ]
            }
        }
    ]);

    const total = aggregationResults[0]?.metadata[0]?.total || 0;
    const bookings = aggregationResults[0]?.bookings || [];

    return res.status(200).json({
        bookings,
        total,
        page: pageNum,
        limit: limitNum,
    });
});

// ============================================================
// Patient payments / dues
// ============================================================

/** Patient-side report lock for this booking (QR / WhatsApp / download page). */
const serializeReportAccess = (booking) => {
    const lock = evaluatePaymentLock(booking);
    const release = booking.reportRelease || null;
    return {
        locked: lock.locked,
        reason: lock.reason,
        released: Boolean(release?.released),
        releasedAt: release?.released ? release.at : null,
        releasedByName: release?.released ? (release.byName || "") : "",
        releaseNote: release?.released ? (release.note || "") : "",
    };
};

const serializeBookingPayment = (booking) => ({
    reportAccess: serializeReportAccess(booking),
    bookingId: booking.bookingId,
    patientName: booking.patientName,
    total: roundMoney(booking.total),
    discountamount: roundMoney(booking.discountamount),
    netAmount: roundMoney(booking.netAmount),
    amountPaid: roundMoney(booking.amountPaid),
    dueAmount: roundMoney(booking.dueAmount),
    paymentStatus: booking.paymentStatus,
    paymentTracked: Boolean(booking.paymentTracked),
    paymentMode: booking.paymentMode || "",
    payments: (booking.payments || []).map((p) => ({
        _id: p._id,
        amount: roundMoney(p.amount),
        mode: p.mode,
        note: p.note || "",
        receivedAt: p.receivedAt,
        receivedByName: p.receivedByName || "",
    })),
});

/** GET /bookings/:bookingId/payments — payment history + live due for one booking. */
const getBookingPaymentsController = asyncHandler(async (req, res) => {
    const bookingId = String(req.params.bookingId || "").trim();
    if (!bookingId) {
        return res.status(400).json({ message: "bookingId is required" });
    }

    const booking = await newBooking.findOne(buildBookingAccessQuery(req, bookingId))
        .select("bookingId patientName total discountamount netAmount amountPaid dueAmount paymentStatus paymentTracked paymentMode payments status reportRelease")
        .lean();

    if (!booking) {
        return res.status(404).json({ message: "Booking not found" });
    }

    // Legacy booking (created before payment tracking): show figures as if nothing recorded yet.
    const view = booking.paymentTracked ? booking : { ...booking, ...computePaymentFields(booking) };
    return res.status(200).json(new ApiResponse(200, serializeBookingPayment(view), "Payment details fetched"));
});

/** POST /bookings/:bookingId/payments — record a payment against the due amount. */
const addBookingPaymentController = asyncHandler(async (req, res) => {
    const bookingId = String(req.params.bookingId || "").trim();
    const amount = roundMoney(req.body?.amount);
    const { mode, note } = req.body || {};

    if (!bookingId) {
        return res.status(400).json({ message: "bookingId is required" });
    }
    if (!(amount > 0)) {
        return res.status(400).json({ message: "Amount must be greater than 0" });
    }

    const booking = await newBooking.findOne(buildBookingAccessQuery(req, bookingId));
    if (!booking) {
        return res.status(404).json({ message: "Booking not found" });
    }
    if (isCancelledStatus(booking.status)) {
        return res.status(400).json({ message: "Cancelled booking par payment record nahi ho sakta" });
    }

    const current = computePaymentFields(booking);
    if (current.dueAmount <= 0) {
        return res.status(400).json({ message: "Is booking ka koi due baaki nahi hai" });
    }
    if (amount > current.dueAmount) {
        return res.status(400).json({ message: `Amount due (₹${current.dueAmount}) se zyada nahi ho sakta` });
    }

    booking.payments.push(buildPaymentEntry({ amount, mode, note, user: req.user }));
    booking.paymentTracked = true;
    if (!booking.paymentMode) booking.paymentMode = booking.payments[0]?.mode || "Cash";
    Object.assign(booking, computePaymentFields(booking));
    await booking.save();

    if (req.user.role === "staff") {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "other",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: `${req.user.fullName} collected ₹${amount} for booking ${booking.bookingId}`,
                        bookingName: booking.patientName,
                        bookingId: booking.bookingId,
                    },
                    reference: { model: "Booking", id: booking._id },
                    timestamp: new Date()
                }
            }
        });
    }

    return res.status(200).json(new ApiResponse(200, serializeBookingPayment(booking), "Payment recorded successfully"));
});

/**
 * POST /bookings/:bookingId/report-release  { release: boolean, note?: string }
 *
 * Lets the lab hand the report to a patient who still owes money (credit
 * patient, urgent case, corporate billing...) without recording a fake
 * payment. Turning it off locks the report again while the due remains.
 * Every change is stamped with who / when / why.
 */
const setReportReleaseController = asyncHandler(async (req, res) => {
    const bookingId = String(req.params.bookingId || "").trim();
    const release = req.body?.release === true || req.body?.release === "true";
    const note = String(req.body?.note || "").trim().slice(0, 200);

    if (!bookingId) {
        return res.status(400).json({ message: "bookingId is required" });
    }

    const booking = await newBooking.findOne(buildBookingAccessQuery(req, bookingId));
    if (!booking) {
        return res.status(404).json({ message: "Booking not found" });
    }
    if (isCancelledStatus(booking.status)) {
        return res.status(400).json({ message: "This booking is cancelled." });
    }

    const actorName = String(req.user.fullName || req.user.username || "").trim();
    booking.reportRelease = {
        released: release,
        at: new Date(),
        by: req.user._id,
        byName: actorName,
        note,
    };
    await booking.save();

    if (req.user.role === "staff") {
        await User.findByIdAndUpdate(req.user._id, {
            $push: {
                activities: {
                    activityType: "other",
                    details: {
                        staffId: req.user._id,
                        staffName: req.user.fullName,
                        action: release
                            ? `${req.user.fullName} released the report for booking ${booking.bookingId} before full payment`
                            : `${req.user.fullName} locked the report for booking ${booking.bookingId} until payment`,
                        bookingName: booking.patientName,
                        bookingId: booking.bookingId,
                    },
                    reference: { model: "Booking", id: booking._id },
                    timestamp: new Date()
                }
            }
        });
    }

    const view = booking.paymentTracked ? booking.toObject() : { ...booking.toObject(), ...computePaymentFields(booking) };
    return res.status(200).json(new ApiResponse(
        200,
        serializeBookingPayment(view),
        release ? "Report released to the patient." : "Report locked until the due is paid."
    ));
});

/**
 * GET /bookings/patient-lookup?phone=XXXXXXXXXX
 * Repeat-patient helper for the booking page: last known details,
 * visit count and outstanding dues for this phone number.
 */
const patientLookupController = asyncHandler(async (req, res) => {
    const digits = String(req.query.phone || "").replace(/\D/g, "");
    if (digits.length < 10) {
        return res.status(400).json({ message: "Valid 10 digit phone required" });
    }
    const lastTen = digits.slice(-10);

    const query = {
        tenantId: req.user.tenantId._id,
        patientPhone: { $regex: `${lastTen}$` },
        status: { $nin: ["cancelled", "canceled", "Cancelled", "Canceled"] },
    };
    if (!canManageBookingsAcrossTenant(req)) {
        query.createdBy = getEffectiveBookingUserId(req);
    }

    const bookings = await newBooking.find(query)
        .select("bookingId patientName year gender patientPhone doctorName savedDoctorId createdAt netAmount dueAmount paymentTracked")
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();

    if (!bookings.length) {
        return res.status(200).json(new ApiResponse(200, { found: false }, "No previous visits"));
    }

    const latest = bookings[0];
    const dueBookings = bookings.filter((b) => b.paymentTracked && Number(b.dueAmount) > 0);

    return res.status(200).json(new ApiResponse(200, {
        found: true,
        visits: bookings.length,
        lastVisitAt: latest.createdAt,
        patient: {
            patientName: latest.patientName || "",
            year: latest.year || "",
            gender: latest.gender || "",
            patientPhone: latest.patientPhone || "",
            doctorName: latest.doctorName || "",
            savedDoctorId: latest.savedDoctorId || null,
        },
        outstandingDue: roundMoney(dueBookings.reduce((sum, b) => sum + Number(b.dueAmount || 0), 0)),
        dueBookings: dueBookings.slice(0, 5).map((b) => ({
            bookingId: b.bookingId,
            dueAmount: roundMoney(b.dueAmount),
            createdAt: b.createdAt,
        })),
    }, "Patient found"));
});

export {
    getBookingPaymentsController,
    addBookingPaymentController,
    setReportReleaseController,
    patientLookupController,
canceledBookings,
    loadAllBooking,
    loadBooking,
    NewBookingcontroller,
    allBookingsController,
    getAllBookingsController,
    updatebookingstatus,
    getbarcodebooking,
    bookingreportgenOrnot,
    getthirtydayspreviousBookingsController,
    getbarcodetestsandpannels,
    rejectBookingcontroller,
    deleteBarcode,
    getTestNameController,
    getBookingcontroller,
    editBookingController,
    CompleteBookingcontroller,
    statusBookingcontroller,
    searchit,
    findbookingId,
    getallbarcodesController,
    updategeneratedbillvariable,
    HoldBookings,
    editbookingbookedtests,
    editBookingBarcodes,
    getDashboardDataController,
    countBookingsForAllTenants,
    DeleteBookingByParamsController,
    SearchBookingController,
    getAllCancelledBookingsController,
    exportCasesDataController
}
