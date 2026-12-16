// superAdminMiddleware.js
import { asyncHandler } from "../src/utils/asyncHandler.js";
import jwt from "jsonwebtoken";
import { AUTH_COOKIE_NAMES, accessTokenVerifyOptions } from "../src/config/auth.config.js";
import { loadSuperAdminPrincipal } from "./auth.middleware.js";

export const verifySuperAdmin = asyncHandler(async (req, res, next) => {
    try {
        const token = req.cookies?.[AUTH_COOKIE_NAMES.access] || req.header("Authorization")?.replace("Bearer ", "");

        if (!token) {
            console.log("No token found, Unauthorized access");
            return res.status(401).json({
                success: false,
                message: "Unauthorized access"
            });
        }
        // Signature, expiry, issuer and audience: a token minted by another app
        // (even one sharing the secret) is rejected here.
        const decodedToken = jwt.verify(token, process.env.SUPER_ADMIN_ACCESS_TOKEN_SECRET, accessTokenVerifyOptions());

        if (!decodedToken._id || (decodedToken.role !== "superAdmin" && decodedToken.role !== "staff")) {
            console.log("Access forbidden: Role is not superAdmin");
            return res.status(403).json({
                success: false,
                message: "Access forbidden: Super Admins only"
            });
        }

        // Same short-lived cache as the main auth middleware (emptied on every
        // super admin write), instead of one query per request.
        const superAdmin = await loadSuperAdminPrincipal(decodedToken._id);

        if (!superAdmin) {
            console.log("Super Admin not found in DB");
            return res.status(401).json({
                success: false,
                message: "Invalid token or Super Admin not found"
            });
        }
        req.user = superAdmin;
        req.superAdmin = superAdmin;
        next(); // Proceed to the next middleware/route handler
    } catch (error) {
        console.error("Error in verifying Super Admin:", error);
        return res.status(401).json({
            success: false,
            message: "Invalid token or session expired"
        });
    }
});
