import "dotenv/config";
import crypto from "crypto";
import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import { v2 as cloudinary } from "cloudinary";
import {
    DEFAULT_UPLOAD_SUBDIRECTORIES,
    resolveRuntimePath,
} from "./runtimePaths.js";

export const UPLOAD_ROOT = resolveRuntimePath("uploads");
export const UPLOAD_SUBDIRECTORIES = [...DEFAULT_UPLOAD_SUBDIRECTORIES];
export const EXTERNAL_REPORTS_SUBDIR = "external-reports";

const isExternalReportPath = (value = "") => {
    const normalized = String(value || "").trim().replace(/\\/g, "/");
    return /(?:^|\/)external-reports\//i.test(normalized);
};

const isWithinDirectory = (targetPath, directoryPath) => {
    const relativePath = path.relative(directoryPath, targetPath);
    return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
};

const sanitizeSegment = (value, fallback = "file") => {
    const sanitized = String(value || "")
        .normalize("NFKD")
        .replace(/[^\w.-]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "");

    return sanitized || fallback;
};

export const getCloudinaryConfig = () => ({
    cloud_name: String(process.env.CLOUDINARY_NAME || "").trim(),
    api_key: String(process.env.CLOUD_API_KEY || process.env.CLOUDINARY_API_KEY || "").trim(),
    api_secret: String(process.env.CLOUD_API_SECRET || process.env.CLOUDINARY_API_SECRET || "").trim(),
});

export const isCloudinaryEnabled = () => {
    if (
        String(process.env.OFFLINE_MODE || "").trim().toLowerCase() === "true" ||
        String(process.env.DISABLE_CLOUDINARY || "").trim().toLowerCase() === "true"
    ) {
        return false;
    }
    const config = getCloudinaryConfig();
    return Boolean(config.cloud_name && config.api_key && config.api_secret);
};

export const getCloudinaryRootFolder = () => sanitizeSegment(
    process.env.CLOUDINARY_ROOT_FOLDER || "labflow",
    "labflow"
);

export const ensureCloudinaryConfigured = () => {
    if (!isCloudinaryEnabled()) {
        return false;
    }
    const config = getCloudinaryConfig();
    cloudinary.config({
        cloud_name: config.cloud_name,
        api_key: config.api_key,
        api_secret: config.api_secret,
        secure: true,
    });
    return true;
};

// Backward-compatible constant getter
export const CLOUDINARY_CONFIG = new Proxy({}, {
    get: (_, prop) => getCloudinaryConfig()[prop]
});
export const getCLOUDINARY_ENABLED = () => isCloudinaryEnabled();
const isCloudinaryActive = () => ensureCloudinaryConfigured();

const normalizeCategory = (category = "documents") => {
    return UPLOAD_SUBDIRECTORIES.includes(category) ? category : "documents";
};

const buildStoredFileMetadata = (category, fileName) => {
    const publicId = `${category}/${fileName}`;
    const publicUrl = `/uploads/${category}/${fileName}`;

    return {
        url: publicUrl,
        secure_url: publicUrl,
        public_id: publicId,
        path: path.join(UPLOAD_ROOT, category, fileName),
    };
};

const moveFile = async (sourcePath, destinationPath) => {
    try {
        await fsPromises.rename(sourcePath, destinationPath);
    } catch (error) {
        if (error?.code !== "EXDEV") {
            throw error;
        }

        await fsPromises.copyFile(sourcePath, destinationPath);
        await fsPromises.unlink(sourcePath);
    }
};

const unlinkIfExists = async (filePath) => {
    if (!filePath) return;

    try {
        await fsPromises.unlink(filePath);
    } catch (error) {
        if (error?.code !== "ENOENT") {
            throw error;
        }
    }
};

const isHttpUrl = (value) => /^https?:\/\//i.test(String(value || "").trim());

const isCloudinaryPublicId = (value) => {
    const normalizedValue = String(value || "").trim().replace(/\\/g, "/");
    const rootFolder = getCloudinaryRootFolder();
    return Boolean(normalizedValue && (normalizedValue.startsWith(`${rootFolder}/`) || normalizedValue.startsWith("labflow/")));
};

const stripCloudinaryFileExtension = (value) => String(value || "").replace(/\.[a-z0-9]{1,8}$/i, "");

const inferCloudinaryResourceType = (value) => {
    const normalizedValue = String(value || "").trim();

    if (isHttpUrl(normalizedValue)) {
        if (normalizedValue.includes("/image/upload/")) return "image";
        if (normalizedValue.includes("/video/upload/")) return "video";
        if (normalizedValue.includes("/raw/upload/")) return "raw";
    }

    const cleanPath = normalizedValue.split("?")[0].split("#")[0];
    const extension = path.extname(cleanPath).toLowerCase();
    const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".tif", ".tiff"]);
    const videoExtensions = new Set([".mp4", ".mov", ".avi", ".webm", ".mkv", ".m4v"]);
    const rawExtensions = new Set([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".csv", ".txt", ".json", ".zip", ".bin"]);

    if (imageExtensions.has(extension)) return "image";
    if (videoExtensions.has(extension)) return "video";
    if (rawExtensions.has(extension)) return "raw";
    if (
        normalizedValue.includes("signature") ||
        normalizedValue.includes("logo") ||
        normalizedValue.includes("profile") ||
        normalizedValue.includes("template")
    ) {
        return "image";
    }
    return "image";
};

const buildCloudinaryUrl = (publicId, resourceType = inferCloudinaryResourceType(publicId)) => {
    if (!ensureCloudinaryConfigured() || !publicId) {
        return "";
    }

    return cloudinary.url(publicId, {
        secure: true,
        resource_type: resourceType,
        type: "upload",
    });
};

export const ensureUploadDirectoriesSync = () => {
    if (!fs.existsSync(UPLOAD_ROOT)) {
        fs.mkdirSync(UPLOAD_ROOT, { recursive: true });
    }

    for (const directoryName of UPLOAD_SUBDIRECTORIES) {
        const directoryPath = path.join(UPLOAD_ROOT, directoryName);
        if (!fs.existsSync(directoryPath)) {
            fs.mkdirSync(directoryPath, { recursive: true });
        }
    }
};

export const ensureUploadDirectories = async () => {
    await fsPromises.mkdir(UPLOAD_ROOT, { recursive: true });

    await Promise.all(
        UPLOAD_SUBDIRECTORIES.map((directoryName) =>
            fsPromises.mkdir(path.join(UPLOAD_ROOT, directoryName), { recursive: true })
        )
    );
};

const resolveStoredFilePath = (identifier) => {
    if (!identifier) {
        return null;
    }

    let normalizedIdentifier = String(identifier).trim();

    if (!normalizedIdentifier) {
        return null;
    }

    if (/^https?:\/\//i.test(normalizedIdentifier)) {
        try {
            const parsedUrl = new URL(normalizedIdentifier);
            normalizedIdentifier = parsedUrl.pathname;
        } catch (error) {
            return null;
        }
    }

    if (normalizedIdentifier.startsWith("/uploads/")) {
        normalizedIdentifier = normalizedIdentifier.slice("/uploads/".length);
    } else if (normalizedIdentifier.startsWith("uploads/")) {
        normalizedIdentifier = normalizedIdentifier.slice("uploads/".length);
    }

    if (path.isAbsolute(normalizedIdentifier)) {
        const absolutePath = path.normalize(normalizedIdentifier);
        return isWithinDirectory(absolutePath, UPLOAD_ROOT) ? absolutePath : null;
    }

    const candidatePath = path.normalize(path.join(UPLOAD_ROOT, normalizedIdentifier.replace(/\\/g, "/")));
    return isWithinDirectory(candidatePath, UPLOAD_ROOT) ? candidatePath : null;
};

export const resolveLocalStoredFilePath = (identifier) => {
    return resolveStoredFilePath(identifier);
};

export const normalizeStoredUploadPublicId = (identifier) => {
    if (!identifier) {
        return "";
    }

    let normalizedIdentifier = String(identifier).trim().replace(/\\/g, "/");
    if (!normalizedIdentifier) {
        return "";
    }

    if (isHttpUrl(normalizedIdentifier)) {
        try {
            const parsedUrl = new URL(normalizedIdentifier);
            const match = parsedUrl.pathname.match(/\/(?:image|video|raw)\/upload\/(?:v\d+\/)?(.+)$/i);
            if (!match?.[1]) {
                return "";
            }

            if (/\/raw\/upload\//i.test(parsedUrl.pathname)) {
                return match[1];
            }

            return stripCloudinaryFileExtension(match[1]);
        } catch {
            return "";
        }
    }

    if (normalizedIdentifier.startsWith("/uploads/")) {
        normalizedIdentifier = normalizedIdentifier.slice("/uploads/".length);
    } else if (normalizedIdentifier.startsWith("uploads/")) {
        normalizedIdentifier = normalizedIdentifier.slice("uploads/".length);
    }

    if (path.isAbsolute(normalizedIdentifier)) {
        const resolvedPath = resolveStoredFilePath(normalizedIdentifier);
        if (!resolvedPath) {
            return "";
        }

        return path.relative(UPLOAD_ROOT, resolvedPath).replace(/\\/g, "/");
    }

    if (isCloudinaryPublicId(normalizedIdentifier)) {
        if (inferCloudinaryResourceType(normalizedIdentifier) === "raw") {
            return normalizedIdentifier;
        }
        return stripCloudinaryFileExtension(normalizedIdentifier);
    }

    return normalizedIdentifier;
};

export const normalizeStoredUploadUrl = (identifier) => {
    if (!identifier) {
        return "";
    }

    const rawValue = String(identifier).trim();
    if (!rawValue) {
        return "";
    }

    if (rawValue.startsWith("data:") || isHttpUrl(rawValue)) {
        return rawValue;
    }

    // Only treat as an already-valid data value (e.g. a raw base64 blob) when
    // it clearly cannot be a Cloudinary public_id or a local file path. Cloudinary
    // public IDs look like "labflow/signatures/abc-123" — they would match the
    // base64 character set, so we explicitly skip them here and let the
    // isCloudinaryPublicId() branch below handle them.
    if (!isCloudinaryPublicId(rawValue) && !rawValue.startsWith("/")) {
        const cleanBase64 = rawValue.replace(/\s+/g, "");
        if (cleanBase64.length > 100 && /^[A-Za-z0-9+/=_-]+$/.test(cleanBase64)) {
            return rawValue;
        }
    }

    if (isCloudinaryPublicId(rawValue)) {
        return buildCloudinaryUrl(
            normalizeStoredUploadPublicId(rawValue),
            inferCloudinaryResourceType(rawValue)
        );
    }

    const resolvedPath = resolveStoredFilePath(identifier);
    if (!resolvedPath) {
        return "";
    }

    const relativePath = path.relative(UPLOAD_ROOT, resolvedPath).replace(/\\/g, "/");
    if (!relativePath || relativePath.startsWith("..")) {
        return "";
    }

    return `/uploads/${relativePath}`;
};

export const doesLocalFileExist = async (identifier) => {
    if (!identifier) {
        return false;
    }

    const rawValue = String(identifier).trim();
    if (!rawValue) {
        return false;
    }

    if (rawValue.startsWith("data:") || isHttpUrl(rawValue) || isCloudinaryPublicId(rawValue)) {
        return true;
    }

    const cleanBase64 = rawValue.replace(/\s+/g, "");
    if (cleanBase64.length > 20 && /^[A-Za-z0-9+/=_-]+$/.test(cleanBase64)) {
        return true;
    }

    const filePath = resolveStoredFilePath(identifier);
    if (!filePath) {
        return false;
    }

    try {
        await fsPromises.access(filePath);
        return true;
    } catch {
        return false;
    }
};

export const storeLocalFile = async (localFilePath, options = {}) => {
    if (!localFilePath) {
        throw new Error("Local file path is required for storage.");
    }

    const sourcePath = path.resolve(localFilePath);
    const category = normalizeCategory(options.category);
    const parsedName = path.parse(options.fileName || path.basename(sourcePath));
    const safeBaseName = sanitizeSegment(parsedName.name, "upload");
    const safeExtension = parsedName.ext
        ? `.${sanitizeSegment(parsedName.ext.slice(1), "bin")}`
        : path.extname(sourcePath);
    const generatedBaseName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeBaseName}`;

    if (ensureCloudinaryConfigured()) {
        try {
            const extLower = safeExtension.toLowerCase();
            const isImage = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"].includes(extLower)
                || ["signatures", "logos", "profiles"].includes(category);
            const isRawDocument = extLower === ".pdf";
            const resolvedResourceType = isRawDocument ? "raw" : (isImage ? "image" : "auto");
            const cloudinaryPublicId = resolvedResourceType === "raw"
                ? `${generatedBaseName}${safeExtension}`
                : generatedBaseName;

            const uploadResult = await cloudinary.uploader.upload(sourcePath, {
                folder: `${getCloudinaryRootFolder()}/${category}`,
                public_id: cloudinaryPublicId,
                resource_type: resolvedResourceType,
                use_filename: false,
                unique_filename: false,
                overwrite: false,
                invalidate: true,
            });

            return {
                url: uploadResult.secure_url,
                secure_url: uploadResult.secure_url,
                public_id: uploadResult.public_id,
                path: uploadResult.secure_url,
                resource_type: uploadResult.resource_type,
                format: uploadResult.format,
            };
        } finally {
            await unlinkIfExists(sourcePath);
        }
    }

    await ensureUploadDirectories();

    const finalFileName = `${generatedBaseName}${safeExtension}`;
    const destinationPath = path.join(UPLOAD_ROOT, category, finalFileName);

    await moveFile(sourcePath, destinationPath);

    return buildStoredFileMetadata(category, finalFileName);
};

export const deleteLocalFile = async (identifier, options = {}) => {
    const normalizedPublicId = normalizeStoredUploadPublicId(identifier);

    if (ensureCloudinaryConfigured() && isCloudinaryPublicId(normalizedPublicId)) {
        const preferredResourceType = options?.resourceType || inferCloudinaryResourceType(identifier || normalizedPublicId);
        const resourceTypes = [preferredResourceType, "image", "raw", "video"]
            .filter((value, index, array) => value && array.indexOf(value) === index);

        const explicitDeliveryType = options?.deliveryType || options?.type;
        const deliveryTypes = explicitDeliveryType
            ? [explicitDeliveryType]
            : isExternalReportPath(normalizedPublicId)
            ? ["authenticated", "private", "upload"]
            : ["upload"];

        let sawNotFound = false;
        for (const deliveryType of deliveryTypes) {
            for (const resourceType of resourceTypes) {
                const result = await cloudinary.uploader.destroy(normalizedPublicId, {
                    resource_type: resourceType,
                    type: deliveryType,
                    invalidate: true,
                });

                if (result?.result === "ok") {
                    return result;
                }
                if (result?.result === "not found") {
                    sawNotFound = true;
                }
            }
        }
        if (sawNotFound) {
            return { result: "not found" };
        }
    }

    const filePath = resolveStoredFilePath(identifier);

    if (!filePath) {
        return { result: "not found" };
    }

    try {
        await fsPromises.unlink(filePath);
        return { result: "ok" };
    } catch (error) {
        if (error?.code === "ENOENT") {
            return { result: "not found" };
        }

        throw error;
    }
};

export const formatExternalExpiryTag = (expiresAt) => {
    const d = expiresAt instanceof Date ? expiresAt : new Date(expiresAt || Date.now());
    const valid = Number.isNaN(d.getTime()) ? new Date() : d;
    return `exp-${valid.toISOString().slice(0, 10)}`;
};

export const buildExternalReportFolderParts = (tenantId, bookingId) => {
    const safeTenant = sanitizeSegment(String(tenantId || "tenant"), "tenant");
    const safeBooking = sanitizeSegment(String(bookingId || "booking"), "booking");
    const relativeFolder = `${EXTERNAL_REPORTS_SUBDIR}/${safeTenant}/${safeBooking}`;
    const cloudinaryFolder = `${getCloudinaryRootFolder()}/${relativeFolder}`;
    return { safeTenant, safeBooking, relativeFolder, cloudinaryFolder };
};

export const resolveExternalReportLocalPath = (publicId) => {
    if (!publicId || typeof publicId !== "string") {
        return null;
    }
    const normalized = String(publicId).trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normalized.startsWith(`${EXTERNAL_REPORTS_SUBDIR}/`)) {
        return null;
    }
    const externalRoot = path.join(UPLOAD_ROOT, EXTERNAL_REPORTS_SUBDIR);
    const resolved = path.normalize(path.join(UPLOAD_ROOT, normalized));
    return isWithinDirectory(resolved, externalRoot) ? resolved : null;
};

/**
 * Store a validated external-report PDF privately on Cloudinary (resource_type: "raw",
 * type: "authenticated", tagged for 60d expiry) or under UPLOAD_ROOT/external-reports locally.
 * Always deletes the temporary file at localFilePath.
 */
export const storeExternalReportFile = async (localFilePath, options = {}) => {
    if (!localFilePath) {
        throw new Error("Local file path is required for external report storage.");
    }

    const sourcePath = path.resolve(localFilePath);
    const { tenantId, bookingId, fileName, expiresAt, bytes } = options;
    const { relativeFolder, cloudinaryFolder } = buildExternalReportFolderParts(tenantId, bookingId);
    const parsedName = path.parse(fileName || path.basename(sourcePath));
    const safeBaseName = sanitizeSegment(parsedName.name, "external-report").slice(0, 64);
    const finalFileName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeBaseName}.pdf`;

    if (ensureCloudinaryConfigured()) {
        try {
            const stat = bytes ? { size: bytes } : await fsPromises.stat(sourcePath);
            const uploadResult = await cloudinary.uploader.upload(sourcePath, {
                folder: cloudinaryFolder,
                public_id: finalFileName,
                resource_type: "raw",
                type: "authenticated",
                tags: ["external-report", formatExternalExpiryTag(expiresAt)],
                use_filename: false,
                unique_filename: false,
                overwrite: false,
                invalidate: true,
            });

            return {
                provider: "cloudinary",
                publicId: uploadResult.public_id,
                resourceType: uploadResult.resource_type || "raw",
                deliveryType: "authenticated",
                bytes: Number(uploadResult.bytes || stat.size || 0),
            };
        } finally {
            await unlinkIfExists(sourcePath);
        }
    }

    const destDir = path.join(UPLOAD_ROOT, relativeFolder);
    await fsPromises.mkdir(destDir, { recursive: true });
    const destinationPath = path.join(destDir, finalFileName);
    const stat = bytes ? { size: bytes } : await fsPromises.stat(sourcePath);
    await moveFile(sourcePath, destinationPath);

    return {
        provider: "local",
        publicId: `${relativeFolder}/${finalFileName}`,
        resourceType: "raw",
        deliveryType: "local",
        bytes: Number(stat.size || 0),
    };
};

export const getExternalReportSignedUrl = (storage = {}, ttlSeconds = 300) => {
    if (!storage?.publicId) {
        throw new Error("External report storage publicId is required");
    }
    if (storage.provider !== "cloudinary" || !ensureCloudinaryConfigured()) {
        return "";
    }
    const clampedTtl = Math.max(30, Math.min(300, Math.floor(Number(ttlSeconds) || 300)));
    const expiresAtSec = Math.floor(Date.now() / 1000) + clampedTtl;
    return cloudinary.utils.private_download_url(storage.publicId, "", {
        resource_type: storage.resourceType || "raw",
        type: storage.deliveryType || "authenticated",
        expires_at: expiresAtSec,
    });
};

export const readExternalReportBuffer = async (storage = {}) => {
    if (!storage?.publicId) {
        const err = new Error("External report file path is missing");
        err.code = "ENOENT";
        throw err;
    }

    if (storage.provider === "local") {
        const localPath = resolveExternalReportLocalPath(storage.publicId);
        if (!localPath) {
            const err = new Error("Invalid external report local path");
            err.code = "ENOENT";
            throw err;
        }
        return fsPromises.readFile(localPath);
    }

    if (storage.provider === "cloudinary") {
        if (!ensureCloudinaryConfigured()) {
            throw new Error("Cloudinary storage is not configured to read cloud-backed attachment");
        }
        const signedUrl = getExternalReportSignedUrl(storage, 120);
        const response = await fetch(signedUrl, {
            method: "GET",
            signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) {
            const err = new Error(`Failed to fetch external report from Cloudinary (HTTP ${response.status})`);
            if (response.status === 404) {
                err.code = "ENOENT";
            }
            throw err;
        }
        const arrayBuf = await response.arrayBuffer();
        return Buffer.from(arrayBuf);
    }

    const err = new Error(`Unsupported storage provider: ${storage.provider}`);
    err.code = "UNSUPPORTED_PROVIDER";
    throw err;
};

async function walkExternalLocalFiles(rootDir, baseDir, results = []) {
    let entries;
    try {
        entries = await fsPromises.readdir(rootDir, { withFileTypes: true });
    } catch (error) {
        if (error?.code === "ENOENT") {
            return results;
        }
        throw error;
    }

    for (const entry of entries) {
        const fullPath = path.join(rootDir, entry.name);
        if (entry.isDirectory()) {
            await walkExternalLocalFiles(fullPath, baseDir, results);
        } else if (entry.isFile()) {
            const stat = await fsPromises.stat(fullPath).catch(() => null);
            const rel = path.relative(baseDir, fullPath).replace(/\\/g, "/");
            results.push({
                provider: "local",
                publicId: rel,
                resourceType: "raw",
                deliveryType: "local",
                bytes: Number(stat?.size || 0),
                createdAt: stat?.birthtime || stat?.mtime || new Date(),
                mtime: stat?.mtime || new Date(),
            });
        }
    }
    return results;
}

/**
 * List all stored external-report files across Cloudinary (paginated via next_cursor)
 * and the local UPLOAD_ROOT/external-reports directory for orphan / TTL sweeping.
 */
export const listExternalReportStorageEntries = async ({ includeLocal = true } = {}) => {
    const entries = [];

    if (ensureCloudinaryConfigured()) {
        const prefix = `${getCloudinaryRootFolder()}/${EXTERNAL_REPORTS_SUBDIR}/`;
        for (const deliveryType of ["authenticated", "private"]) {
            let nextCursor;
            do {
                const page = await cloudinary.api.resources({
                    type: deliveryType,
                    resource_type: "raw",
                    prefix,
                    max_results: 500,
                    tags: true,
                    ...(nextCursor ? { next_cursor: nextCursor } : {}),
                });
                const resources = Array.isArray(page?.resources) ? page.resources : [];
                for (const resItem of resources) {
                    entries.push({
                        provider: "cloudinary",
                        publicId: resItem.public_id,
                        resourceType: resItem.resource_type || "raw",
                        deliveryType,
                        bytes: Number(resItem.bytes || 0),
                        createdAt: resItem.created_at ? new Date(resItem.created_at) : new Date(),
                        tags: Array.isArray(resItem.tags) ? resItem.tags : [],
                    });
                }
                nextCursor = page?.next_cursor || undefined;
            } while (nextCursor);
        }
    }

    if (includeLocal) {
        const localExternalRoot = path.join(UPLOAD_ROOT, EXTERNAL_REPORTS_SUBDIR);
        await walkExternalLocalFiles(localExternalRoot, UPLOAD_ROOT, entries);
    }

    return entries;
};

ensureUploadDirectoriesSync();
