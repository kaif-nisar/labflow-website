import fs from "fs";
import path from "path";
import crypto from "crypto";
import multer from "multer";
import rateLimit from "express-rate-limit";
import { resolveRuntimePath } from "../src/utils/runtimePaths.js";
import { getExternalReportLimits, HARD_LIMITS } from "../src/config/externalReports.config.js";

const TEMP_UPLOAD_DIR = resolveRuntimePath("temp", "external-reports");
fs.mkdirSync(TEMP_UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        fs.mkdir(TEMP_UPLOAD_DIR, { recursive: true }, (err) => {
            cb(err, TEMP_UPLOAD_DIR);
        });
    },
    filename: (_req, _file, cb) => {
        // Random temp filename; never trust client filename on disk.
        cb(null, `${Date.now()}-${crypto.randomUUID()}.tmp`);
    },
});

const rawMulter = multer({
    storage,
    limits: {
        fileSize: HARD_LIMITS.MAX_FILE_BYTES,
        files: HARD_LIMITS.MAX_ACTIVE_PER_BOOKING,
    },
});

/**
 * Dedicated strict multipart middleware for external report uploads.
 * Does NOT loosen or share the global multer uploader. Validates downward-only
 * dynamic size/count limits after multer, while magic-byte validation happens in
 * the controller with guaranteed temp file cleanup in finally.
 */
export function externalReportUploadMiddleware(req, res, next) {
    const limits = getExternalReportLimits();
    const handler = rawMulter.array("files", limits.maxActivePerBooking);
    handler(req, res, (err) => {
        if (!err) {
            return next();
        }
        if (err instanceof multer.MulterError) {
            if (err.code === "LIMIT_FILE_SIZE") {
                const maxMb = (limits.maxFileBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "");
                return res.status(413).json({
                    code: "FILE_TOO_LARGE",
                    message: `Each file must be at most ${maxMb} MB.`,
                });
            }
            if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
                return res.status(400).json({
                    code: "TOO_MANY_FILES",
                    message: `You can upload at most ${limits.maxActivePerBooking} files at once.`,
                });
            }
        }
        return res.status(400).json({
            code: "UPLOAD_ERROR",
            message: err?.message || "Failed to parse uploaded files.",
        });
    });
}

export const externalReportUploadRateLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        code: "RATE_LIMITED",
        message: "Too many external report uploads from this connection. Please wait a few minutes.",
    },
});
