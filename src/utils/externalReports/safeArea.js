import { DEFAULT_SAFE_AREA_MM } from "../../config/externalReports.config.js";
import { customization } from "../../models/printsetting.model.js";
import { defaultpdfsetting } from "../../models/defaultpdfsettings.model.js";

const parsePositiveCmToMm = (raw, fallbackMm) => {
    if (raw === undefined || raw === null || String(raw).trim() === "") {
        return fallbackMm;
    }
    const parsedCm = Number(String(raw).trim());
    if (!Number.isFinite(parsedCm) || parsedCm < 0) {
        return fallbackMm;
    }
    return parsedCm * 10;
};

const clampMm = (val, minMm, maxMm) => Math.max(minMm, Math.min(maxMm, Math.round(val * 10) / 10));

/**
 * Derive printable safe-area margins inside our letterhead from tenant
 * PrintSetting / DefaultPdfSettings records (stored in cm), falling back
 * cleanly to sensible defaults.
 */
export function deriveSafeAreaFromSettings(printSettingDoc = null, defaultPdfDoc = null) {
    const headerCmRaw = printSettingDoc?.headermargin ?? defaultPdfDoc?.headermargin;
    const footerCmRaw = printSettingDoc?.footermargin ?? defaultPdfDoc?.footermargin;
    const leftCmRaw = printSettingDoc?.marginLeft ?? defaultPdfDoc?.marginLeft;
    const rightCmRaw = printSettingDoc?.marginRight ?? defaultPdfDoc?.marginRight;

    const headerMm = parsePositiveCmToMm(headerCmRaw, DEFAULT_SAFE_AREA_MM.topMm - 6);
    const footerMm = parsePositiveCmToMm(footerCmRaw, 10);
    const leftMm = parsePositiveCmToMm(leftCmRaw, DEFAULT_SAFE_AREA_MM.leftMm);
    const rightMm = parsePositiveCmToMm(rightCmRaw, DEFAULT_SAFE_AREA_MM.rightMm);

    // Letterhead header templates carry visual branding ~6 mm below configured margin,
    // and footer branding/signatures require a minimum clearance band.
    const hasConfiguredHeader = headerCmRaw !== undefined && headerCmRaw !== null && String(headerCmRaw).trim() !== "";
    const hasConfiguredFooter = footerCmRaw !== undefined && footerCmRaw !== null && String(footerCmRaw).trim() !== "";

    return {
        topMm: hasConfiguredHeader
            ? clampMm(headerMm + 6, 15, 90)
            : DEFAULT_SAFE_AREA_MM.topMm,
        bottomMm: hasConfiguredFooter
            ? clampMm(Math.max(DEFAULT_SAFE_AREA_MM.bottomMm, footerMm + 16), 15, 80)
            : DEFAULT_SAFE_AREA_MM.bottomMm,
        leftMm: clampMm(leftMm || DEFAULT_SAFE_AREA_MM.leftMm, 6, 40),
        rightMm: clampMm(rightMm || DEFAULT_SAFE_AREA_MM.rightMm, 6, 40),
    };
}

export async function loadTenantSafeAreaMm(tenantId) {
    if (!tenantId) {
        return { ...DEFAULT_SAFE_AREA_MM };
    }
    try {
        const [defaultDoc, printDoc] = await Promise.all([
            defaultpdfsetting.findOne({ tenantId })
                .select("headermargin footermargin marginLeft marginRight hasUserSavedPrintSettings")
                .lean(),
            customization.findOne({ tenantId })
                .sort({ updatedAt: -1 })
                .select("headermargin footermargin marginLeft marginRight")
                .lean(),
        ]);
        const primaryDoc = defaultDoc?.hasUserSavedPrintSettings ? defaultDoc : (printDoc || defaultDoc);
        return deriveSafeAreaFromSettings(primaryDoc, defaultDoc);
    } catch {
        return { ...DEFAULT_SAFE_AREA_MM };
    }
}
