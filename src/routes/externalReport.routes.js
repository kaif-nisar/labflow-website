import express from "express";
import { verifyJWT } from "../../middlewares/auth.middleware.js";
import { authorizeRoles, checkStaffPermission } from "../../middlewares/role.middleware.js";
import {
    externalReportUploadMiddleware,
    externalReportUploadRateLimiter,
} from "../../middlewares/externalReportUpload.middleware.js";
import {
    PORTAL_EXTERNAL_REPORT_ROLES,
    hasExternalReportWritePermission,
} from "../utils/externalReports/bookingAccess.js";
import {
    batchExternalReportCountsController,
    deleteExternalReportController,
    downloadCombinedReportController,
    downloadExternalReportFileController,
    guardExternalReportUpload,
    listBookingExternalReportsController,
    previewExternalReportController,
    reorderExternalReportsController,
    uploadExternalReportsController,
} from "../controllers/externalReport.controller.js";
import { updateExternalReportController } from "../controllers/externalReport.controller.js";

const router = express.Router();

const requirePortalRoles = authorizeRoles([...PORTAL_EXTERNAL_REPORT_ROLES]);
const requireViewReports = checkStaffPermission("canViewReports");
const requireWritePermission = (req, res, next) => {
    if (!hasExternalReportWritePermission(req.user)) {
        return res.status(403).json({
            message:
                "Permission denied: booking or test management permission is required to modify external reports.",
        });
    }
    return next();
};

// Static path registered BEFORE parameterized :bookingId route
router.get(
    "/bookings/external-report-counts",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    batchExternalReportCountsController
);

router.post(
    "/bookings/:bookingId/external-reports",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    requireWritePermission,
    externalReportUploadRateLimiter,
    guardExternalReportUpload,
    externalReportUploadMiddleware,
    uploadExternalReportsController
);

router.get(
    "/bookings/:bookingId/external-reports",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    listBookingExternalReportsController
);

router.patch(
    "/bookings/:bookingId/external-reports/reorder",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    requireWritePermission,
    reorderExternalReportsController
);

router.post(
    "/bookings/:bookingId/combined-report",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    downloadCombinedReportController
);

router.patch(
    "/external-reports/:id",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    requireWritePermission,
    updateExternalReportController
);

router.delete(
    "/external-reports/:id",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    requireWritePermission,
    deleteExternalReportController
);

router.get(
    "/external-reports/:id/file",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    downloadExternalReportFileController
);

router.post(
    "/external-reports/:id/preview",
    verifyJWT,
    requirePortalRoles,
    requireViewReports,
    previewExternalReportController
);

export default router;
