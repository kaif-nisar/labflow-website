// Integration test: portal login, token refresh, session cache and site isolation.
// Runs against a THROWAWAY local MongoDB replica set (transactions are used).
//
// The test DROPS its database. It refuses to run unless AUTH_SESSION_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "auth_session_test":
//
//   mongod --port 27996 --replSet rs0 --dbpath <empty dir>   (then rs.initiate())
//   AUTH_SESSION_TEST_URI="mongodb://127.0.0.1:27996/labflow_auth_session_test?replicaSet=rs0&directConnection=true" \
//     node tests/auth-session-integration.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const URI = process.env.AUTH_SESSION_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/auth_session_test/i.test(dbName)) {
  console.log("SKIP  auth session integration test - set AUTH_SESSION_TEST_URI to a LOCAL throwaway database whose name contains 'auth_session_test'");
  process.exit(0);
}

process.env.SUPER_ADMIN_ACCESS_TOKEN_SECRET = "auth-test-access-secret-0123456789abcdef";
process.env.SUPER_ADMIN_REFRESH_TOKEN_SECRET = "auth-test-refresh-secret-0123456789abcdef";
process.env.ACCESS_TOKEN_EXPIRY = "1d";
process.env.REFRESH_TOKEN_EXPIRY = "10d";
process.env.NODE_ENV = "test";
for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_SECURE", "EMAIL_USER", "EMAIL_PASS", "EMAIL_SERVICE"]) {
  delete process.env[key];
}

const { default: mongoose } = await import("mongoose");
const { default: jwt } = await import("jsonwebtoken");
const { default: bcrypt } = await import("bcryptjs");
const { User } = await import("../src/models/user.model.js");
const { Tenant } = await import("../src/models/tenant.model.js");
const auth = await import("../middlewares/auth.middleware.js");
const { loginUser } = await import("../src/controllers/user.controller.js");
const { toSafeSessionUser } = await import("../src/utils/sessionPayload.js");
const { AUTH_COOKIE_NAMES, accessTokenSignOptions, DEVICE_SESSION_SCHEME } = await import("../src/config/auth.config.js");
const { getAuthSessionCacheStats } = await import("../src/utils/authSessionCache.js");

await mongoose.connect(URI, { monitorCommands: true });
await mongoose.connection.db.dropDatabase();
// Build the schema indexes now, so index creation is not counted as session work.
await User.init();
await Tenant.init();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;
const sha = (value) => createHash("sha256").update(String(value)).digest("hex");

// Every command the driver sends, to prove what the cache saves.
const commands = [];
mongoose.connection.getClient().on("commandStarted", (event) => {
  commands.push({ name: event.commandName, coll: event.command?.[event.commandName] });
});
const countCommands = async (fn) => {
  const start = commands.length;
  await fn();
  await new Promise((resolve) => setTimeout(resolve, 50));
  return commands
    .slice(start)
    .filter((c) => ["users", "tenants"].includes(c.coll) && ["find", "aggregate", "update", "findAndModify", "insert", "delete"].includes(c.name));
};

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();
const A = new ObjectId(); // lab admin, device-restricted, 1 device
const F = new ObjectId(); // super franchisee created by A, 1 device
const password = await bcrypt.hash("Secret#123", 10);
const inAYear = new Date(Date.now() + 365 * 864e5);
await db.collection("tenants").insertOne({
  _id: T,
  name: "Isolation Lab",
  code: "ISO1",
  subscriptionPlan: { isActive: true, startDate: new Date(), endDate: inAYear },
  adminDetails: { userId: A },
  createdAt: new Date(),
  updatedAt: new Date(),
});
const baseUser = (id, extra) => ({
  _id: id,
  tenantId: T,
  password,
  isActive: true,
  is_device_restriction_enabled: true,
  max_allowed_devices: 1,
  refreshTokenHashes: [],
  subscription: { plan: "basic", isActive: true, startDate: new Date(), endDate: inAYear },
  createdAt: new Date(),
  updatedAt: new Date(),
  ...extra,
});
await db.collection("users").insertMany([
  baseUser(A, {
    username: "iso_admin",
    email: "iso_admin@test.local",
    fullName: "iso admin",
    role: "admin",
    // A session left from before this version (token format without iss/aud):
    // it must not keep the only device slot busy.
    active_sessions: [{ session_token: "legacy-hash", expires_at: new Date(Date.now() + 12 * 3600e3), last_activity_at: new Date() }],
  }),
  baseUser(F, {
    username: "iso_franchise",
    email: "iso_franchise@test.local",
    fullName: "iso franchise",
    role: "superFranchisee",
    createdBy: A,
    active_sessions: [],
  }),
]);

/* --------------------------------------------------------------- helpers */
const makeReq = ({ cookies = {}, body = {}, method = "GET", path = "/api/test", hostname = "lab.example.test" } = {}) => ({
  method,
  path,
  originalUrl: path,
  hostname,
  body,
  query: {},
  cookies: { ...cookies },
  headers: { "user-agent": "auth-test", "x-forwarded-for": "10.0.0.7" },
  header(name) {
    return this.headers[String(name).toLowerCase()];
  },
  ip: "10.0.0.7",
  socket: {},
});
const makeRes = (req) => ({
  req,
  statusCode: 200,
  cookies: {},
  cleared: [],
  headers: {},
  body: undefined,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    this.done?.({ sent: true });
    return this;
  },
  cookie(name, value, options) {
    this.cookies[name] = { value, options };
    return this;
  },
  clearCookie(name) {
    this.cleared.push(name);
    return this;
  },
  setHeader(key, value) {
    this.headers[String(key).toLowerCase()] = value;
  },
  getHeader(key) {
    return this.headers[String(key).toLowerCase()];
  },
  on() {},
});
// Runs an Express-style handler and waits for next() or a response.
const run = (handler, req, res = makeRes(req)) =>
  new Promise((resolve) => {
    res.done = () => resolve({ res, error: null, next: false });
    handler(req, res, (error) => resolve({ res, error: error || null, next: true }));
  });

const login = async (username) => {
  const req = makeReq({ method: "POST", path: "/api/v1/user/login-admin", body: { username, email: username, password: "Secret#123" } });
  const { res, error } = await run(loginUser, req);
  return { res, error };
};
const cookiesFrom = (res) => ({
  [AUTH_COOKIE_NAMES.access]: res.cookies[AUTH_COOKIE_NAMES.access]?.value,
  [AUTH_COOKIE_NAMES.refresh]: res.cookies[AUTH_COOKIE_NAMES.refresh]?.value,
});
const verify = (cookies, extra = {}) => run(auth.verifyJWT, makeReq({ cookies, ...extra }));
const userSessions = async (id) => (await db.collection("users").findOne({ _id: id }, { projection: { active_sessions: 1 } })).active_sessions;

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name} -> ${error.message}`);
    process.exitCode = 1;
  }
};

/* ----------------------------------------------------------------- tests */
let adminCookies = null;

await check("login sets the app-specific cookies and returns the session (no /api/session round trip)", async () => {
  const { res, error } = await login("iso_admin");
  assert.equal(error, null, error?.message);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  adminCookies = cookiesFrom(res);
  assert.ok(adminCookies[AUTH_COOKIE_NAMES.access], "access cookie");
  assert.ok(adminCookies[AUTH_COOKIE_NAMES.refresh], "refresh cookie");
  assert.equal(res.cookies.accessToken, undefined, "old generic cookie name must not be set");
  assert.equal(res.body.redirectTo, "/admin/admin.html");
  assert.equal(res.body.session?.authenticated, true);
  assert.equal(res.body.session?.redirectTo, "/admin/admin.html");
  assert.equal(res.body.session?.user?.username, "iso_admin");
  assert.equal(res.body.session?.user?.password, undefined, "no password in the payload");
  assert.equal(res.body.session?.user?.active_sessions, undefined, "no device records in the payload");
});

await check("a session from the old token format does not block the only device slot", async () => {
  const sessions = await userSessions(A);
  assert.equal(sessions.length, 1, "legacy session pruned, new one added");
  assert.equal(sessions[0].scheme, DEVICE_SESSION_SCHEME);
  assert.equal(sessions[0].session_token, sha(adminCookies[AUTH_COOKIE_NAMES.access]));
  assert.equal(sessions[0].refresh_token_hash, sha(adminCookies[AUTH_COOKIE_NAMES.refresh]));
});

await check("tokens carry iss and aud", async () => {
  const decoded = jwt.decode(adminCookies[AUTH_COOKIE_NAMES.access]);
  assert.ok(decoded.iss, "iss");
  assert.ok(decoded.aud, "aud");
  assert.notEqual(jwt.decode(adminCookies[AUTH_COOKIE_NAMES.refresh]).aud, decoded.aud, "refresh token has its own audience");
});

await check("verifyJWT accepts the session and req.user matches a direct query exactly", async () => {
  const { error, res } = await verify(adminCookies);
  assert.equal(error, null, error?.message);
  const req = res.req;
  assert.equal(String(req.user._id), String(A));
  assert.equal(req.user.tenantId?.constructor?.modelName, "Tenant", "tenant populated as a Tenant document");
  assert.equal(req.user.tenantId.adminDetails.userId.username, "iso_admin", "tenant admin populated");
  assert.ok(req.user.populated("tenantId"), "tenantId is marked populated");
  assert.equal(typeof req.user.logActivity, "function", "document methods available");

  const direct = await User.findById(A)
    .select("-password -refreshToken -activities")
    .populate({ path: "createdBy", select: "-password -refreshToken -activities" })
    .populate({ path: "tenantId", populate: { path: "adminDetails.userId", select: "-password -refreshToken -activities" } });
  // Same values (property order inside the JSON may differ, which no consumer can observe).
  const canonical = (value) => JSON.stringify(value, (key, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
  assert.equal(canonical(toSafeSessionUser(req.user)), canonical(toSafeSessionUser(direct)), "session payload identical");
  const diffPaths = (a, b, path = "", out = []) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return out;
    if (a && b && typeof a === "object" && typeof b === "object") {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[key], b[key], path ? `${path}.${key}` : key, out);
      return out;
    }
    out.push(`${path}: cached=${JSON.stringify(a)} direct=${JSON.stringify(b)}`);
    return out;
  };
  // "Last seen" bookkeeping (written at most once a minute, without emptying the
  // cache) is the only thing a cached copy may lag on; no auth decision reads it.
  const docDiff = diffPaths(JSON.parse(canonical(req.user.toObject())), JSON.parse(canonical(direct.toObject())))
    .filter((line) => !/active_sessions\.\d+\.(last_activity_at|ip_address|location|device_fingerprint)/.test(line));
  assert.deepEqual(docDiff, [], "document identical");
  const jsonDiff = diffPaths(JSON.parse(canonical(req.user.toJSON())), JSON.parse(canonical(direct.toJSON())))
    .filter((line) => !/active_sessions\.\d+\.(last_activity_at|ip_address|location|device_fingerprint)/.test(line));
  assert.deepEqual(jsonDiff, [], "JSON output identical");
});

await check("repeated requests are served from the session cache: no user/tenant queries, no write", async () => {
  await verify(adminCookies);
  const used = await countCommands(async () => {
    for (let i = 0; i < 5; i += 1) {
      const { error } = await verify(adminCookies);
      assert.equal(error, null, error?.message);
    }
  });
  assert.deepEqual(used, [], `expected no users/tenants commands, got ${JSON.stringify(used)}`);
  assert.ok(getAuthSessionCacheStats().hits >= 5);
});

await check("each request gets its own req.user (changes never leak between requests)", async () => {
  const first = await verify(adminCookies);
  first.res.req.user.fullName = "changed in request 1";
  first.res.req.user.tenantId.name = "changed tenant";
  const second = await verify(adminCookies);
  assert.equal(second.res.req.user.fullName, "iso admin");
  assert.equal(second.res.req.user.tenantId.name, "Isolation Lab");
});

await check("an activity-log write keeps the cache; any other user write empties it", async () => {
  await User.updateOne({ _id: A }, { $push: { activities: { activityType: "test", timestamp: new Date() } } });
  let used = await countCommands(() => verify(adminCookies));
  assert.deepEqual(used, [], "activity log write must not reload the session");

  await User.updateOne({ _id: A }, { $set: { fullName: "iso admin renamed" } });
  const { res } = await verify(adminCookies);
  assert.equal(res.req.user.fullName, "iso admin renamed", "fresh data after a write");
});

await check("a write inside a transaction is not hidden by a read made before the commit", async () => {
  const session = await mongoose.startSession();
  await session.withTransaction(async () => {
    await User.updateOne({ _id: A }, { $set: { fullName: "iso admin txn" } }, { session });
    // A request in between reads the committed (old) value and caches it.
    const during = await verify(adminCookies);
    assert.equal(during.res.req.user.fullName, "iso admin renamed");
  });
  await session.endSession();
  const after = await verify(adminCookies);
  assert.equal(after.res.req.user.fullName, "iso admin txn");
});

let rotated = null;
await check("DAILY LOGOUT BUG: after the access token expires, the refreshed session still passes verifyJWT", async () => {
  // Browser state the next morning: the access cookie expired with its token.
  const req = makeReq({ cookies: { [AUTH_COOKIE_NAMES.refresh]: adminCookies[AUTH_COOKIE_NAMES.refresh] } });
  rotated = await auth.resolvePortalSession(req, { type: "user", strict: true, allowRefresh: true });
  assert.ok(rotated?.tokens?.accessToken, "refresh must restore the session");
  const { error } = await verify({ [AUTH_COOKIE_NAMES.access]: rotated.tokens.accessToken, [AUTH_COOKIE_NAMES.refresh]: rotated.tokens.refreshToken });
  assert.equal(error, null, `refreshed token rejected: ${error?.code} ${error?.message}`);

  const sessions = await userSessions(A);
  assert.equal(sessions.length, 1, "the device keeps ONE session (moved, not added)");
  assert.equal(sessions[0].session_token, sha(rotated.tokens.accessToken));
  assert.equal(sessions[0].refresh_token_hash, sha(rotated.tokens.refreshToken));
});

await check("a second tab refreshing with the same old cookie gets the same tokens", async () => {
  const req = makeReq({ cookies: { [AUTH_COOKIE_NAMES.refresh]: adminCookies[AUTH_COOKIE_NAMES.refresh] } });
  const again = await auth.resolvePortalSession(req, { type: "user", strict: true, allowRefresh: true });
  assert.deepEqual(again?.tokens, rotated.tokens);
});

await check("portal page with an expired access token is refreshed in place (no login redirect chain)", async () => {
  const expired = jwt.sign({ _id: A, tenantId: T, role: "admin" }, process.env.SUPER_ADMIN_ACCESS_TOKEN_SECRET, accessTokenSignOptions({ expiresIn: -60 }));
  const req = makeReq({ path: "/admin.html", cookies: { [AUTH_COOKIE_NAMES.access]: expired, [AUTH_COOKIE_NAMES.refresh]: rotated.tokens.refreshToken } });
  const res = makeRes(req);
  const step = await run(auth.refreshExpiredPortalPageSession("user"), req, res);
  assert.equal(step.error, null);
  assert.ok(res.cookies[AUTH_COOKIE_NAMES.access]?.value, "new access cookie set on the page response");
  const { error } = await run(auth.verifyJWT, req, res);
  assert.equal(error, null, `page request still rejected: ${error?.message}`);
});

await check("a refresh is refused when the device lost its slot to another device", async () => {
  const { res } = await login("iso_franchise");
  const franchiseCookies = cookiesFrom(res);
  // This device's session expired and was pruned; another device then signed in.
  await User.updateOne({ _id: F }, {
    $set: {
      active_sessions: [{ session_token: "other-device", refresh_token_hash: "other", scheme: DEVICE_SESSION_SCHEME, expires_at: new Date(Date.now() + 3600e3), last_activity_at: new Date() }],
    },
  });
  const req = makeReq({ cookies: { [AUTH_COOKIE_NAMES.refresh]: franchiseCookies[AUTH_COOKIE_NAMES.refresh] } });
  const session = await auth.resolvePortalSession(req, { type: "user", strict: true, allowRefresh: true });
  assert.equal(session, null, "must sign in again (device limit)");
  assert.equal((await userSessions(F)).length, 1, "the other device keeps its slot");
});

await check("deactivating an account takes effect on the next request (cache emptied)", async () => {
  await User.updateOne({ _id: F }, { $set: { active_sessions: [] } });
  const { res } = await login("iso_franchise");
  const franchiseCookies = cookiesFrom(res);
  assert.equal((await verify(franchiseCookies)).error, null);
  await User.updateOne({ _id: F }, { $set: { isActive: false } });
  const { error } = await verify(franchiseCookies);
  assert.equal(error?.code, "ACCOUNT_DEACTIVATED");
});

await check("cookies named like the other copy of the app are ignored", async () => {
  const { error } = await verify({ accessToken: rotated.tokens.accessToken, refreshToken: rotated.tokens.refreshToken });
  assert.equal(error?.statusCode, 401);
});

await check("a token signed with the same secret by another app (other iss/aud) is rejected", async () => {
  const foreign = jwt.sign({ _id: A, tenantId: T, role: "admin" }, process.env.SUPER_ADMIN_ACCESS_TOKEN_SECRET, { expiresIn: "1d", issuer: "occuhealth.in", audience: "occuhealth-portal" });
  const { error } = await verify({ [AUTH_COOKIE_NAMES.access]: foreign });
  assert.equal(error?.statusCode, 401);
  const legacy = jwt.sign({ _id: A, tenantId: T, role: "admin" }, process.env.SUPER_ADMIN_ACCESS_TOKEN_SECRET, { expiresIn: "1d" });
  assert.equal((await verify({ [AUTH_COOKIE_NAMES.access]: legacy })).error?.statusCode, 401);
});

await check("old-name cookies are expired on a real domain, never on localhost", async () => {
  const onDomain = makeRes(makeReq({ cookies: { accessToken: "x", refreshToken: "y" }, hostname: "labflowlis.com" }));
  auth.clearAuthCookies(onDomain);
  assert.ok(onDomain.cleared.includes("accessToken") && onDomain.cleared.includes("refreshToken"));
  const onLocalhost = makeRes(makeReq({ cookies: { accessToken: "x", refreshToken: "y" }, hostname: "localhost" }));
  auth.clearAuthCookies(onLocalhost);
  assert.ok(!onLocalhost.cleared.includes("accessToken"), "the other app on another localhost port keeps its cookie");
});

console.log(results.join("\n"));
console.log(process.exitCode ? "\nSome checks failed" : "\nAll checks passed");
await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
