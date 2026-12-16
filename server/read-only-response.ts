import { TRPCError } from "@trpc/server";

// Response policy only: do not import a resolver, database, provider, or bootstrap.
// The caller already applies the independent global credential/capability policy.
const MAX_NODES = 100_000;
const MAX_DEPTH = 64;
const FAILURE_MESSAGE = "Read-only response could not be safely projected.";

const API_KEY_FIELDS = new Set([
  "id",
  "name",
  "agencyName",
  "createdById",
  "lastUsedAt",
  "isActive",
  "createdAt",
]);
const OAUTH_CLIENT_FIELDS = new Set([
  "id",
  "name",
  "clientId",
  "isActive",
  "createdById",
  "createdAt",
]);
const SUPPLIER_FIELDS = new Set([
  "id",
  "name",
  "categories",
  "locations",
  "travelTypes",
  "imageUrl",
  "commission",
  "accountManager",
  "phone",
  "email",
  "outOfHoursContactName",
  "outOfHoursPhone",
  "outOfHoursEmail",
  "credentialStage",
  "isActive",
  "sortOrder",
  "priceTier",
  "aiEnrichedAt",
  "requiresLoginRequest",
  "isPreferredPartner",
  "createdAt",
  "updatedAt",
]);
const SUPPLIER_ENVELOPE_FIELDS = new Set([
  "suppliers",
  "total",
  "page",
  "pageSize",
  "totalPages",
  "agentStage",
]);
const SUPPLIER_LOGIN_FIELDS = new Set([
  "id",
  "userId",
  "prospectId",
  "supplierName",
  "welcomeEmailSentAt",
  "createdAt",
  "updatedAt",
]);
const PROFILE_FIELDS = new Set([
  "name",
  "email",
  "phone",
  "crmEmail",
  "address",
  "addressLine1",
  "addressLine2",
  "city",
  "postcode",
  "county",
  "country",
  "dateOfBirth",
  "membershipTier",
]);
const PAYMENT_CONFIG_URL_FIELDS = new Set([
  "stripeJoiningFeeUrl",
  "businessClassDay1Url",
  "businessClassDay15Url",
  "businessClassDay28Url",
  "firstClassDay1Url",
  "firstClassDay15Url",
  "firstClassDay28Url",
]);
const DEBUG_ERROR_PATHS = new Set([
  "membershipPayments.listIssues",
  "membershipPayments.overview",
  "membershipPayments.accountDetail",
  "crm.agentCrm.getOverview",
]);
const EXTERNAL_MAIL_PATHS = new Set([
  "inbox.getEmailBody",
  "inbox.getLinkedEmails",
  "inbox.search",
  "inbox.searchForBooking",
]);
const AGENT_EMAIL_PATHS = new Set([
  "crm.agentEmailLog.list",
  "crm.agentEmailLog.getBody",
]);
const CHANGE_REQUEST_PATHS = new Set([
  "crm.agentCrm.getMyChangeRequests",
  "crm.agentCrm.listChangeRequests",
]);
const RAW_PAYLOAD_PATHS = new Set([
  "gocardless.adminGetPaymentEvents",
  "gocardless.adminGetRecentFailedPayments",
]);

type Role =
  | "ordinary"
  | "apiKey"
  | "oauthClient"
  | "supplier"
  | "supplierEnvelope"
  | "supplierLogin"
  | "payment"
  | "paymentConfig"
  | "email"
  | "emailEnvelope"
  | "showcaseRow"
  | "showcaseRequest";

function failure(): TRPCError {
  // No cause: neither user values nor getter/provider errors belong in the error.
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: FAILURE_MESSAGE,
  });
}

function allowedFields(role: Role): ReadonlySet<string> | undefined {
  switch (role) {
    case "apiKey":
      return API_KEY_FIELDS;
    case "oauthClient":
      return OAUTH_CLIENT_FIELDS;
    case "supplier":
      return SUPPLIER_FIELDS;
    case "supplierEnvelope":
      return SUPPLIER_ENVELOPE_FIELDS;
    case "supplierLogin":
      return SUPPLIER_LOGIN_FIELDS;
    default:
      return undefined;
  }
}

/** Only the supplier-logo object namespace, never arbitrary trade/login URLs.
 * suppliers.uploadLogo writes supplier-logos/<id>-logo-<timestamp>.webp via
 * storagePut. Public read-storage hosts are distinct from the write API endpoint.
 * Custom storage domains cannot be certified by this pure, environment-free helper.
 */
function readStorageLogo(value: unknown): unknown {
  if (value == null) return value;
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    )
      return null;
    const publicHost =
      /^pub-[a-z0-9-]+\.r2\.dev$/i.test(url.hostname) ||
      /^[a-z0-9-]+\.cloudfront\.net$/i.test(url.hostname);
    return publicHost &&
      /^\/supplier-logos\/\d+-logo-\d+\.webp$/.test(url.pathname)
      ? value
      : null;
  } catch {
    return null;
  }
}

function rootRole(path: string): Role {
  switch (path) {
    case "apiKeys.list":
      return "apiKey";
    case "oauthClients.list":
      return "oauthClient";
    case "suppliers.list":
      return "supplierEnvelope";
    case "suppliers.get":
    case "suppliers.preferredPartners":
      return "supplier";
    case "payments.listForBooking":
      return "payment";
    case "crm.paymentConfig.get":
      return "paymentConfig";
    case "crm.agentEmailLog.list":
      return "emailEnvelope";
    case "consumerSite.admin.listShowcaseEditRequests":
      return "showcaseRow";
    case "crm.supplierLogins.list":
      return "supplierLogin";
    case "inbox.searchForBooking":
      return "emailEnvelope";
    default:
      return AGENT_EMAIL_PATHS.has(path) || EXTERNAL_MAIL_PATHS.has(path)
        ? "email"
        : "ordinary";
  }
}

/** Pure projection of concrete, source-reviewed credential-bearing responses.
 * Root row policies and recursive, exact field policies are intentionally separate:
 * IDs, notes, money, business PII, HTML and read-download URLs are otherwise retained.
 * Ownership is new even on paths with no projection; dates, graphs and typed data
 * retain their types. A fixed TRPC error bounds traversal and conceals failure data.
 */
export function projectReadOnlyResponse<T>(path: string, data: T): T {
  let nodes = 0;
  // The same object may occur both as an ordinary value and a restricted row.
  // Memoizing by role prevents an earlier ordinary clone bypassing a projection.
  const seen = new WeakMap<object, Map<Role, unknown>>();
  const externalMail = EXTERNAL_MAIL_PATHS.has(path);
  const crm = path.startsWith("crm.");
  const hideDebug = DEBUG_ERROR_PATHS.has(path);
  const hidePayload = RAW_PAYLOAD_PATHS.has(path);
  const hideSnapshots = path === "staffCalls.get";
  const reviewValues = CHANGE_REQUEST_PATHS.has(path);

  function remember(source: object, role: Role, target: unknown): void {
    let byRole = seen.get(source);
    if (!byRole) {
      byRole = new Map();
      seen.set(source, byRole);
    }
    byRole.set(role, target);
  }

  function walk(
    value: unknown,
    depth: number,
    role: Role = "ordinary"
  ): unknown {
    if (depth > MAX_DEPTH) throw failure();
    if (value === null || typeof value !== "object") return value;
    if (++nodes > MAX_NODES) throw failure();
    const byRole = seen.get(value);
    if (byRole?.has(role)) return byRole.get(role);

    if (value instanceof Date) {
      const result = new Date(value.getTime());
      remember(value, role, result);
      return result;
    }
    if (value instanceof RegExp) {
      const result = new RegExp(value.source, value.flags);
      result.lastIndex = value.lastIndex;
      remember(value, role, result);
      return result;
    }
    if (value instanceof ArrayBuffer) {
      const result = value.slice(0);
      remember(value, role, result);
      return result;
    }
    if (
      typeof SharedArrayBuffer !== "undefined" &&
      value instanceof SharedArrayBuffer
    ) {
      const result = value.slice(0);
      remember(value, role, result);
      return result;
    }
    if (ArrayBuffer.isView(value)) {
      const buffer = walk(value.buffer, depth + 1) as ArrayBuffer;
      let result: ArrayBufferView;
      if (value instanceof DataView) {
        result = new DataView(buffer, value.byteOffset, value.byteLength);
      } else if (Buffer.isBuffer(value)) {
        result = Buffer.from(buffer, value.byteOffset, value.byteLength);
      } else {
        const typed = value as unknown as {
          constructor: new (
            buffer: ArrayBuffer,
            offset: number,
            length: number
          ) => ArrayBufferView;
          length: number;
        };
        result = new typed.constructor(buffer, value.byteOffset, typed.length);
      }
      remember(value, role, result);
      return result;
    }
    if (value instanceof Map) {
      const result = new Map();
      remember(value, role, result);
      value.forEach((entry, key) =>
        result.set(walk(key, depth + 1), walk(entry, depth + 1))
      );
      return result;
    }
    if (value instanceof Set) {
      const result = new Set();
      remember(value, role, result);
      value.forEach(entry => result.add(walk(entry, depth + 1)));
      return result;
    }

    const array = Array.isArray(value);
    const result: Record<PropertyKey, unknown> = array
      ? new Array(value.length)
      : Object.create(
          Object.getPrototypeOf(value) === null ? null : Object.prototype
        );
    remember(value, role, result);
    const fields = array ? undefined : allowedFields(role);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const fieldName = descriptors.fieldName?.value;
    const valuesWithheld =
      reviewValues &&
      !PROFILE_FIELDS.has(fieldName) &&
      (Object.hasOwn(descriptors, "currentValue") ||
        Object.hasOwn(descriptors, "requestedValue"));

    for (const key of Reflect.ownKeys(descriptors)) {
      if (array && key === "length") continue;
      if (fields && (typeof key !== "string" || !fields.has(key))) continue;
      if (role === "payment" && !array && key === "id") continue;
      if (hideSnapshots && (key === "beforeState" || key === "afterState"))
        continue;
      if (hidePayload && key === "rawPayload") continue;
      if (role === "showcaseRequest" && key === "draft") continue;
      if (
        valuesWithheld &&
        (key === "currentValue" || key === "requestedValue")
      )
        continue;
      if (
        role === "email" &&
        !array &&
        (key === "bodyHtml" ||
          key === "bodyText" ||
          (externalMail && key === "snippet"))
      )
        continue;
      const descriptor = descriptors[key as keyof typeof descriptors];
      if (!descriptor || !Object.hasOwn(descriptor, "value")) throw failure();
      let entry = descriptor.value;
      let childRole: Role = "ordinary";
      // Arrays apply their row role only to elements, not to arbitrary properties.
      if (array && typeof key === "string" && /^(0|[1-9]\d*)$/.test(key)) {
        childRole = role === "supplierEnvelope" ? "supplier" : role;
      } else if (role === "supplierEnvelope" && key === "suppliers") {
        childRole = "supplier";
      } else if (
        role === "emailEnvelope" &&
        (key === "rows" || key === "results")
      ) {
        childRole = "email";
      } else if (role === "showcaseRow" && key === "request") {
        childRole = "showcaseRequest";
      }
      if (crm && key === "supplierLogins" && Array.isArray(entry))
        childRole = "supplierLogin";
      if (role === "supplier" && key === "imageUrl")
        entry = readStorageLogo(entry);
      if (
        hideDebug &&
        (key === "lastError" || key === "syncError") &&
        typeof entry === "string" &&
        entry.length > 0
      )
        entry = "Review required";
      if (
        role === "paymentConfig" &&
        typeof key === "string" &&
        PAYMENT_CONFIG_URL_FIELDS.has(key)
      ) {
        Object.defineProperty(result, `${key.slice(0, -3)}Configured`, {
          value: typeof entry === "string" && entry.length > 0,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        entry = null;
      }
      Object.defineProperty(result, key, {
        value: walk(entry, depth + 1, childRole),
        enumerable: descriptor.enumerable,
        writable: true,
        configurable: true,
      });
    }
    if (!array && role === "email") result.bodyWithheld = true;
    if (valuesWithheld) result.valuesWithheld = true;
    return result;
  }

  try {
    return walk(data, 0, rootRole(path)) as T;
  } catch {
    throw failure();
  }
}
