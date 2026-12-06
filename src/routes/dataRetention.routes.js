import { Router } from "express";
import { verifySuperAdmin } from "../../middlewares/superAdminMiddleware.js";
import {
    cancelRun,
    downloadRunLog,
    dropIndex,
    getIndexReport,
    getOverview,
    getRun,
    getSettings,
    listRuns,
    requireSuperAdminOwner,
    startRun,
    updateSettings,
} from "../controllers/dataRetention.controller.js";

const router = Router();

// Super Admin account only (super-admin staff are refused)
router.use(verifySuperAdmin, requireSuperAdminOwner);

router.get("/overview", getOverview);
router.get("/settings", getSettings);
router.put("/settings", updateSettings);
router.get("/runs", listRuns);
router.post("/runs", startRun);
router.get("/runs/:id", getRun);
router.post("/runs/:id/cancel", cancelRun);
router.get("/runs/:id/log.csv", downloadRunLog);
router.get("/indexes", getIndexReport);
router.post("/indexes/drop", dropIndex);

export default router;
