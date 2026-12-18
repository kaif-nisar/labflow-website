export const SIXTY_DAYS_MS = 60 * 24 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const EXTERNAL_REPORTS_FOLDER = "external-reports";

export const HARD_LIMITS = Object.freeze({
    MAX_FILE_BYTES: 15 * 1024 * 1024,          // 15 MB per file (ceiling)
    MAX_PAGES_PER_FILE: 50,                    // 50 pages per file (ceiling)
    MAX_ACTIVE_PER_BOOKING: 10,                // 10 active attachments per booking (ceiling)
    MAX_TENANT_ACTIVE_BYTES: 500 * 1024 * 1024,// 500 MB active per tenant (ceiling)
    RETENTION_MS: SIXTY_DAYS_MS,               // 60 days hard max (no API/env can extend)
    CROP_MM_MIN: 0,
    CROP_MM_MAX: 60,
    SIGNED_URL_MAX_TTL_SECONDS: 300,           // <= 5 minutes
    EXPIRING_SOON_DAYS: 7,
    CRITICAL_EXPIRING_DAYS: 2,
    ORPHAN_GRACE_MS: 4 * 60 * 60 * 1000,       // 4 hours grace for in-flight uploads
    DELETE_LEASE_MS: 5 * 60 * 1000,            // 5 min lease per claiming worker
    SWEEP_BATCH_SIZE: 50,
    SWEEP_TIME_BUDGET_MS: 45 * 1000,
    RETRY_BACKOFF_BASE_MS: 15 * 60 * 1000,     // 15 min base exponential backoff
    RETRY_BACKOFF_MAX_MS: 24 * 60 * 60 * 1000, // 24 hour max backoff
});

export const DEFAULT_SAFE_AREA_MM = Object.freeze({
    topMm: 34,
    bottomMm: 28,
    leftMm: 8,
    rightMm: 8,
});

/**
 * Env overrides may ONLY narrow/shorten limits downward — never raise them above
 * the hard ceiling.
 */
function clampDownwardInt(envKey, ceiling, floor = 1) {
    const raw = process.env[envKey];
    if (raw === undefined || raw === null || String(raw).trim() === "") {
        return ceiling;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return ceiling;
    }
    return Math.max(floor, Math.min(ceiling, Math.floor(parsed)));
}

export function getExternalReportLimits() {
    let retentionMs = HARD_LIMITS.RETENTION_MS;
    const rawRetentionMs = process.env.EXTERNAL_REPORT_RETENTION_MS;
    const rawRetentionDays = process.env.EXTERNAL_REPORT_RETENTION_DAYS;

    if (rawRetentionMs !== undefined && String(rawRetentionMs).trim() !== "") {
        const parsedMs = Number(rawRetentionMs);
        if (Number.isFinite(parsedMs) && parsedMs > 0) {
            retentionMs = Math.min(HARD_LIMITS.RETENTION_MS, Math.max(100, Math.floor(parsedMs)));
        }
    } else if (rawRetentionDays !== undefined && String(rawRetentionDays).trim() !== "") {
        const parsedDays = Number(rawRetentionDays);
        if (Number.isFinite(parsedDays) && parsedDays > 0) {
            retentionMs = Math.min(
                HARD_LIMITS.RETENTION_MS,
                Math.max(1000, Math.floor(parsedDays * DAY_MS))
            );
        }
    }

    return Object.freeze({
        maxFileBytes: clampDownwardInt(
            "EXTERNAL_REPORT_MAX_FILE_BYTES",
            HARD_LIMITS.MAX_FILE_BYTES,
            1024
        ),
        maxPagesPerFile: clampDownwardInt(
            "EXTERNAL_REPORT_MAX_PAGES",
            HARD_LIMITS.MAX_PAGES_PER_FILE,
            1
        ),
        maxActivePerBooking: clampDownwardInt(
            "EXTERNAL_REPORT_MAX_PER_BOOKING",
            HARD_LIMITS.MAX_ACTIVE_PER_BOOKING,
            1
        ),
        maxTenantActiveBytes: clampDownwardInt(
            "EXTERNAL_REPORT_MAX_TENANT_BYTES",
            HARD_LIMITS.MAX_TENANT_ACTIVE_BYTES,
            1024 * 1024
        ),
        retentionMs,
        cropMmMin: HARD_LIMITS.CROP_MM_MIN,
        cropMmMax: HARD_LIMITS.CROP_MM_MAX,
        expiringSoonDays: HARD_LIMITS.EXPIRING_SOON_DAYS,
        criticalExpiringDays: HARD_LIMITS.CRITICAL_EXPIRING_DAYS,
        orphanGraceMs: clampDownwardInt(
            "EXTERNAL_REPORT_ORPHAN_GRACE_MS",
            HARD_LIMITS.ORPHAN_GRACE_MS,
            1000
        ),
        deleteLeaseMs: HARD_LIMITS.DELETE_LEASE_MS,
        sweepBatchSize: HARD_LIMITS.SWEEP_BATCH_SIZE,
        sweepTimeBudgetMs: HARD_LIMITS.SWEEP_TIME_BUDGET_MS,
        retryBackoffBaseMs: HARD_LIMITS.RETRY_BACKOFF_BASE_MS,
        retryBackoffMaxMs: HARD_LIMITS.RETRY_BACKOFF_MAX_MS,
    });
}

export function computeExpiresAt(uploadedAt = new Date()) {
    const baseMs = uploadedAt instanceof Date ? uploadedAt.getTime() : new Date(uploadedAt).getTime();
    const validBase = Number.isFinite(baseMs) ? baseMs : Date.now();
    const { retentionMs } = getExternalReportLimits();
    return new Date(validBase + Math.min(retentionMs, SIXTY_DAYS_MS));
}

export function clampExpiresAt(uploadedAt, candidateExpiresAt) {
    const baseMs = new Date(uploadedAt || Date.now()).getTime();
    const hardCap = baseMs + SIXTY_DAYS_MS;
    const candidateMs = new Date(candidateExpiresAt).getTime();
    if (!Number.isFinite(candidateMs) || candidateMs <= baseMs) {
        return computeExpiresAt(new Date(baseMs));
    }
    return new Date(Math.min(candidateMs, hardCap));
}

export function computeDaysLeft(expiresAt, now = new Date()) {
    const expMs = new Date(expiresAt).getTime();
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    if (!Number.isFinite(expMs)) return 0;
    const diff = expMs - nowMs;
    if (diff <= 0) return 0;
    return Math.ceil(diff / DAY_MS);
}
