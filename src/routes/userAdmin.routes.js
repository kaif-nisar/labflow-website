import { Router } from "express";
import { verifySuperAdmin } from "../../middlewares/superAdminMiddleware.js";
import { authorizeRoles, checkStaffPermission } from "../../middlewares/role.middleware.js";
import {
    adjustWallet,
    bulkAction,
    deleteUser,
    exportUsersCsv,
    getDeleteCheck,
    getMeta,
    getUser,
    listAudit,
    listDeleted,
    listUsers,
    restoreUser,
    setPassword,
    setPremium,
    signOutEverywhere,
    updateUser,
} from "../controllers/userAdmin.controller.js";

const router = Router();

// Super Admin and super-admin staff with "manage users". Delete / restore are
// further limited to the Super Admin account (checked in the controller),
// wallet changes to accounts with the payments permission.
router.use(verifySuperAdmin, authorizeRoles(["superAdmin", "staff"]), checkStaffPermission("canManageUsers"));

router.get("/", listUsers);
router.get("/meta", getMeta);
router.get("/export.csv", exportUsersCsv);
router.get("/audit", listAudit);
router.get("/deleted", listDeleted);
router.post("/deleted/:auditId/restore", restoreUser);
router.post("/bulk", bulkAction);
router.get("/:id", getUser);
router.patch("/:id", updateUser);
router.post("/:id/password", setPassword);
router.post("/:id/sign-out", signOutEverywhere);
router.post("/:id/wallet", adjustWallet);
router.post("/:id/premium", setPremium);
router.get("/:id/delete-check", getDeleteCheck);
router.post("/:id/delete", deleteUser);

export default router;
