/* ==========================================================================
   /api/v1/smart-report - patient-friendly PDF made from a saved report
   Download: lab side, or a franchise for the bookings of its own network
       (checked in the controller with the same gates as /user/get-pdf).
   Notes (the explanations): the lab only; staff need "Manage tests".
   ========================================================================== */
import { Router } from "express";
import { verifyJWT } from "../../middlewares/auth.middleware.js";
import { checkStaffPermission } from "../../middlewares/role.middleware.js";
import {
    deleteSmartReportNote,
    downloadSmartReport,
    getSmartReportOptions,
    listSmartReportNotes,
    saveSmartReportNote,
} from "../controllers/smartReport.controller.js";

const router = Router();
router.use(verifyJWT);

const view = checkStaffPermission("canViewReports");
const manage = checkStaffPermission("canManageTest");

router.get("/options", view, getSmartReportOptions);
router.post("/pdf", view, downloadSmartReport);
router.route("/notes")
    .get(manage, listSmartReportNotes)
    .post(manage, saveSmartReportNote)
    .delete(manage, deleteSmartReportNote);

export default router;
