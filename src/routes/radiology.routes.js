/* ==========================================================================
   /api/v1/radiology - X-Ray / Ultrasound reporting
   Who may call what: see src/utils/radiology/access.js.
   ========================================================================== */
import { Router } from "express";
import { verifyJWT } from "../../middlewares/auth.middleware.js";
import { upload } from "../../middlewares/multer_middlewares.js";
import { checkStaffPermission } from "../../middlewares/role.middleware.js";
import { requireLabSide, requireSetupRights } from "../utils/radiology/access.js";
import {
    cloneTemplate,
    createPhrase,
    createRadiologist,
    createStudy,
    createTemplate,
    deletePhrase,
    deleteTemplate,
    getCatalog,
    getOverview,
    getSettings,
    getTemplate,
    installCatalog,
    linkStudy,
    listLabLogins,
    listLinkableTests,
    listPhrases,
    listRadiologists,
    listStudies,
    listTemplates,
    reorderTemplates,
    updatePhrase,
    updateRadiologist,
    updateSettings,
    updateStudy,
    updateTemplate,
    uploadRadiologistSignature,
} from "../controllers/radiologySetup.controller.js";
import {
    cancelAmendment,
    deleteImage,
    emailReport,
    finalizeReport,
    getBookingStudies,
    getBookingsRadiologyStatus,
    getFormFPdf,
    getFormFRegister,
    getPublicReportMeta,
    getPublicReportPdf,
    getReport,
    getReportPdf,
    getShareLink,
    getWorklist,
    listVersions,
    openStudyReport,
    previewTemplateSwitch,
    saveReport,
    startAmendment,
    trackAction,
    updateFormF,
    uploadImages,
} from "../controllers/radiologyReport.controller.js";

const router = Router();

/* patient link (WhatsApp / QR): secret token + payment and wallet gates, no login */
router.get("/public/reports/:id", getPublicReportMeta);
router.get("/public/reports/:id/pdf", getPublicReportPdf);

router.use(verifyJWT);

const view = checkStaffPermission("canViewReports");

/* set-up */
router.get("/overview", requireLabSide, getOverview);
router.get("/settings", requireLabSide, getSettings);
router.put("/settings", requireSetupRights, updateSettings);
router.get("/catalog", requireSetupRights, getCatalog);
router.post("/catalog/install", requireSetupRights, installCatalog);

router.get("/studies", requireLabSide, listStudies);
router.get("/studies/linkable", requireSetupRights, listLinkableTests);
router.post("/studies", requireSetupRights, createStudy);
router.post("/studies/link", requireSetupRights, linkStudy);
router.patch("/studies/:testId", requireSetupRights, updateStudy);

router.get("/templates", requireLabSide, listTemplates);
router.post("/templates", requireSetupRights, createTemplate);
router.post("/templates/reorder", requireSetupRights, reorderTemplates);
router.get("/templates/:id", requireLabSide, getTemplate);
router.get("/templates/:templateId/sections", requireLabSide, previewTemplateSwitch);
router.put("/templates/:id", requireSetupRights, updateTemplate);
router.post("/templates/:id/clone", requireSetupRights, cloneTemplate);
router.delete("/templates/:id", requireSetupRights, deleteTemplate);

router.get("/phrases", requireLabSide, listPhrases);
router.post("/phrases", requireSetupRights, createPhrase);
router.put("/phrases/:id", requireSetupRights, updatePhrase);
router.delete("/phrases/:id", requireSetupRights, deletePhrase);

router.get("/radiologists", requireLabSide, listRadiologists);
router.get("/radiologists/logins", requireSetupRights, listLabLogins);
router.post("/radiologists", requireSetupRights, createRadiologist);
router.put("/radiologists/:id", requireSetupRights, updateRadiologist);
router.post("/radiologists/:id/signature", requireSetupRights, upload.single("signature"), uploadRadiologistSignature);

/* worklist and booking status */
router.get("/worklist", view, requireLabSide, getWorklist);
router.get("/bookings/:bookingId/studies", view, getBookingStudies);
router.post("/bookings/status", view, getBookingsRadiologyStatus);

/* reports */
router.get("/reports/study", view, openStudyReport);
router.post("/reports/save", view, requireLabSide, saveReport);
router.get("/reports/:id", view, getReport);
router.post("/reports/:id/finalize", view, requireLabSide, finalizeReport);
router.post("/reports/:id/amend", view, requireLabSide, startAmendment);
router.post("/reports/:id/cancel-amendment", view, requireLabSide, cancelAmendment);
router.get("/reports/:id/versions", view, listVersions);
router.post("/reports/:id/images", view, requireLabSide, upload.array("images", 12), uploadImages);
router.delete("/reports/:id/images/:imageId", view, requireLabSide, deleteImage);
router.get("/reports/:id/pdf", view, getReportPdf);
router.post("/reports/:id/track", view, trackAction);
router.post("/reports/:id/email", view, emailReport);
router.get("/reports/:id/share-link", view, getShareLink);
router.get("/reports/:id/form-f.pdf", view, requireLabSide, getFormFPdf);
router.put("/reports/:id/form-f", view, requireLabSide, updateFormF);
router.get("/form-f/register", view, requireLabSide, getFormFRegister);

export default router;
