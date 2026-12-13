import { Router } from 'express';
import {
    assignTarget,
    removeTarget,
    getTargetOverview,
    getTargets,
    getFranchiseePerformance,
    updateTargetAchievement,
    getTargetAnalytics,
    getCurrentMonthTarget
} from '../controllers/target.controller.js';
import { verifyJWT } from '../../middlewares/auth.middleware.js';
import { authorizeRoles, checkStaffPermission } from '../../middlewares/role.middleware.js';

const router = Router();

// All routes are protected and require authentication
router.use(verifyJWT);

// Assign or update the target of an account below you (lab, super franchisee,
// franchisee in a 4-layer lab); the controller checks the network.
router.post(
    '/assign-target',
    authorizeRoles(['admin', 'superFranchisee', 'franchisee', 'staff']),
    checkStaffPermission('canManagePayments'),
    assignTarget
);

// Remove the target of an account below you (same rights as assigning one)
router.post(
    '/remove-target',
    authorizeRoles(['admin', 'superFranchisee', 'franchisee', 'staff']),
    checkStaffPermission('canManagePayments'),
    removeTarget
);

// Targets page: one month of one level of your network
router.post('/overview', getTargetOverview);

// Get targets for a month
router.post('/get-targets', getTargets);

// Get franchisee performance history
router.get(
    '/performance/:franchiseeId/:months?',
    getFranchiseePerformance
);

// Update target achievement (Called by booking system)
router.post(
    '/update-achievement',
    authorizeRoles(['admin', 'superFranchisee', 'franchisee', 'staff']),
    checkStaffPermission('canManageBookings'),
    updateTargetAchievement
);

// Get target analytics (Admin & SuperFranchisee only)
router.get(
    '/analytics',
    authorizeRoles(['admin', 'superFranchisee', 'franchisee', 'staff']),
    checkStaffPermission('canViewReports'),
    getTargetAnalytics
);
// Get current month target for logged-in franchisee
router.get(
    '/targets/current',
    authorizeRoles(['franchisee', 'superFranchisee','subFranchisee', 'staff']),
    getCurrentMonthTarget
);

export default router;