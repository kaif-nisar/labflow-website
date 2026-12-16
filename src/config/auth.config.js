/**
 * Every auth name the browser or another app can see, in one place.
 *
 * Two copies of this codebase run side by side (this site and a second site
 * built from it). Cookies are shared by every port of the same host, so with the
 * old generic names ("accessToken" / "refreshToken") a login on one site
 * overwrote, and then cleared, the other site's session. Tokens also carried no
 * issuer/audience, so a token from one deployment was a valid token for any
 * other deployment that used the same secret.
 *
 * Override per deployment with env vars; the defaults identify this site.
 *   AUTH_APP_ID      prefix for cookie names              (default "labflow")
 *   JWT_ISSUER       "iss" claim written and required      (default "labflowlis.com")
 *   JWT_AUDIENCE     "aud" claim of access tokens          (default "labflow-portal")
 */
const sanitizeId = (value, fallback) => {
    const cleaned = String(value ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return cleaned || fallback;
};

export const AUTH_APP_ID = sanitizeId(process.env.AUTH_APP_ID, "labflow");

export const AUTH_COOKIE_NAMES = Object.freeze({
    access: `${AUTH_APP_ID}_access_token`,
    refresh: `${AUTH_APP_ID}_refresh_token`,
});

// Names used before the rename. They are never read again; on a real domain
// they are expired once so browsers drop them (see clearLegacyAuthCookies).
export const LEGACY_AUTH_COOKIE_NAMES = Object.freeze(["accessToken", "refreshToken"]);

// Request headers are not stored by the browser, so they cannot leak between
// sites; their names stay as they are for existing API clients.
export const AUTH_HEADER_NAMES = Object.freeze({
    deviceSession: "x-session-token",
    refresh: "x-refresh-token",
    deviceFingerprint: "x-device-fingerprint",
});

export const JWT_ISSUER = String(process.env.JWT_ISSUER || "labflowlis.com").trim();
export const JWT_AUDIENCE = String(process.env.JWT_AUDIENCE || "labflow-portal").trim();
// Refresh tokens get their own audience, so one can never be used as the other
// even if both secrets were ever set to the same value.
export const JWT_REFRESH_AUDIENCE = `${JWT_AUDIENCE}:refresh`;
const JWT_ALGORITHM = "HS256";

/** Options for jwt.sign() of an access token. */
export const accessTokenSignOptions = (extra = {}) => ({
    algorithm: JWT_ALGORITHM,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: process.env.ACCESS_TOKEN_EXPIRY,
    ...extra,
});

/** Options for jwt.sign() of a refresh token. */
export const refreshTokenSignOptions = (extra = {}) => ({
    algorithm: JWT_ALGORITHM,
    issuer: JWT_ISSUER,
    audience: JWT_REFRESH_AUDIENCE,
    expiresIn: process.env.REFRESH_TOKEN_EXPIRY,
    ...extra,
});

/** Options for jwt.verify() of an access token: wrong iss/aud/alg = invalid token. */
export const accessTokenVerifyOptions = () => ({
    algorithms: [JWT_ALGORITHM],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
});

/** Options for jwt.verify() of a refresh token. */
export const refreshTokenVerifyOptions = () => ({
    algorithms: [JWT_ALGORITHM],
    issuer: JWT_ISSUER,
    audience: JWT_REFRESH_AUDIENCE,
});

// Device sessions written by this version carry `scheme: 2`. Older entries
// belong to tokens without iss/aud, which can no longer sign in, so they are
// dropped instead of blocking a device slot until they expire.
export const DEVICE_SESSION_SCHEME = 2;

const PLACEHOLDER_SECRET = /^(your[_-]|change[_-]?me|secret$|password$|test)/i;

/**
 * Warns (once, at start-up) about secrets that make tokens forgeable.
 * Returns the list of problems so a test can assert on it.
 */
export function checkJwtSecrets({ log = console.warn } = {}) {
    const problems = [];
    const access = String(process.env.SUPER_ADMIN_ACCESS_TOKEN_SECRET || "");
    const refresh = String(process.env.SUPER_ADMIN_REFRESH_TOKEN_SECRET || "");

    for (const [name, value] of [
        ["SUPER_ADMIN_ACCESS_TOKEN_SECRET", access],
        ["SUPER_ADMIN_REFRESH_TOKEN_SECRET", refresh],
    ]) {
        if (!value) problems.push(`${name} is not set`);
        else if (PLACEHOLDER_SECRET.test(value)) problems.push(`${name} is a placeholder value`);
        else if (value.length < 32) problems.push(`${name} is shorter than 32 characters`);
    }
    if (access && access === refresh) {
        problems.push("access and refresh token secrets are identical");
    }

    if (problems.length) {
        log(
            `\n⚠️  JWT SECRET PROBLEM (${problems.join("; ")}).\n` +
            "   Anyone who knows the value can create valid login tokens. Set two long random\n" +
            "   values in .env (see PERF_REPORT.md, \"Auth isolation\"). Changing them signs everyone out once.\n"
        );
    }
    return problems;
}
