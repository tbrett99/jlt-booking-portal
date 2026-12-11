import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  managementHqDatasets,
  staffCallOperations,
  staffCalls,
  users,
} from "../drizzle/schema";
import {
  STAFF_CALENDAR_SETTINGS_NAMESPACE as NAMESPACE,
  STAFF_CALENDAR_SETTINGS_MAX_BYTES as MAX_BYTES,
  staffCalendarMode,
  staffCalendarSaveInput,
  staffCalendarRotateLinkInput,
  staffCalendarShareLinkInput,
  staffCalendarSaveDiscoveryInput,
  type StaffCalendarConfigurationSnapshot,
  type StaffCalendarDiscoveryScope,
  type StaffCalendarSettingsDto,
  type StaffCalendarMode,
  type StaffCalendarShareLinkResult,
} from "../shared/staff-calendar-settings";
import { staffCallAppointmentCatalogue } from "../shared/staff-call-appointment-types";
import { getDb } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import {
  runWithStaffCalendarConfiguration,
  staffCalendarPurposeKey,
} from "./staff-calendar-runtime";
import type { StaffCallActor, StaffCallDb } from "./staff-calls-service";
import type {
  StaffCallsProvider,
  StaffCallTarget,
} from "./staff-calls-provider";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Db = Pick<Database, "select" | "insert" | "update" | "execute">;
const id = z.number().int().positive().safe();
const event = z
  .object({ eventTypeId: id, durationMinutes: id.max(480) })
  .strict();
const hostFields = z
  .object({
    apiKey: z.string().regex(/^cal_[A-Za-z0-9_-]{8,252}$/),
    expectedCalUserId: id,
    oneToOne: event.optional(),
    appointmentTypes: staffCallAppointmentCatalogue.optional(),
    development: event.extend({ durationMinutes: z.literal(30) }).optional(),
    accountability: event.extend({ durationMinutes: z.literal(15) }).optional(),
    orbitSupport: event.extend({ durationMinutes: z.literal(30) }).optional(),
    selfServiceEnabled: z.boolean().optional(),
    group: event
      .extend({
        capacity: id.min(2).max(100),
        seatedWritesEnabled: z.boolean().optional(),
      })
      .optional(),
  })
  .strict();
const hasOneToOne = (host: {
  oneToOne?: unknown;
  appointmentTypes?: unknown;
}) => host.oneToOne !== undefined || host.appointmentTypes !== undefined;
const hostSchema = hostFields.refine(
  hasOneToOne,
  "A call profile is required."
);
type Host = z.infer<typeof hostSchema>;
const encryptedHostSchema = hostFields
  .omit({ apiKey: true })
  .extend({
    encryptedApiKey: z.string().min(1).max(1024),
  })
  .strict()
  .refine(hasOneToOne, "A call profile is required.");
const discoverySchema = staffCalendarSaveDiscoveryInput.omit({
  expectedRevision: true,
});
const storedSchema = z
  .object({
    format: z.literal(1),
    hosts: z
      .record(
        z.string().regex(/^[1-9]\d*$/),
        z
          .object({
            mode: staffCalendarMode,
            linkVersion: id.max(2_147_483_646),
            configuration: encryptedHostSchema.optional(),
          })
          .strict()
      )
      .refine(v => Object.keys(v).length <= 100),
    discovery: discoverySchema.optional(),
  })
  .strict();
type Stored = z.infer<typeof storedSchema>;
type Loaded = {
  revision: number;
  state: Stored;
  hosts: Record<string, Host>;
  snapshot: StaffCalendarConfigurationSnapshot;
};
const defaultDiscovery = (): StaffCalendarDiscoveryScope => ({
  eventTypeIds: [],
  eventSlugs: ["jlt-discovery"],
});
function fail(
  code:
    | "BAD_REQUEST"
    | "FORBIDDEN"
    | "CONFLICT"
    | "PRECONDITION_FAILED"
    | "NOT_FOUND"
    | "INTERNAL_SERVER_ERROR",
  message: string
): never {
  throw new TRPCError({ code, message });
}
const invalid = (): never =>
  fail(
    "PRECONDITION_FAILED",
    "Staff calendar settings are invalid or cannot be read safely."
  );
const conflict = (): never =>
  fail("CONFLICT", "Staff calendar settings changed. Reload and retry.");
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    fail("BAD_REQUEST", "Choose valid staff calendar settings.");
  return result.data;
}
function registry(raw: string | undefined): Record<string, Host> {
  if (!raw) return {};
  try {
    if (Buffer.byteLength(raw) > MAX_BYTES) return invalid();
    const result = z
      .record(z.string().regex(/^[1-9]\d*$/), hostSchema)
      .safeParse(JSON.parse(raw));
    if (!result.success) return invalid();
    validateRegistry(result.data);
    return result.data;
  } catch {
    return invalid();
  }
}
function validateRegistry(hosts: Record<string, Host>) {
  if (
    Object.keys(hosts).length > 100 ||
    Buffer.byteLength(JSON.stringify(hosts)) > MAX_BYTES
  )
    invalid();
  const accounts = new Set<number>(),
    keys = new Set<string>(),
    events = new Set<number>();
  for (const [hostId, host] of Object.entries(hosts)) {
    if (
      !Number.isSafeInteger(Number(hostId)) ||
      Number(hostId) < 1 ||
      String(Number(hostId)) !== hostId
    )
      invalid();
    if (accounts.has(host.expectedCalUserId) || keys.has(host.apiKey))
      invalid();
    accounts.add(host.expectedCalUserId);
    keys.add(host.apiKey);
    for (const profile of [
      host.oneToOne,
      host.development,
      host.accountability,
      host.orbitSupport,
      host.group,
      ...(host.appointmentTypes ?? []),
    ]) {
      if (!profile) continue;
      if (events.has(profile.eventTypeId)) invalid();
      events.add(profile.eventTypeId);
    }
  }
}
function validateDiscoveryIsolation(
  hosts: Record<string, Host>,
  discovery: StaffCalendarDiscoveryScope | undefined
) {
  const discoveryIds = new Set(discovery?.eventTypeIds ?? []);
  for (const host of Object.values(hosts)) {
    for (const profile of [
      host.oneToOne,
      host.development,
      host.accountability,
      host.orbitSupport,
      host.group,
      ...(host.appointmentTypes ?? []),
    ]) {
      if (profile && discoveryIds.has(profile.eventTypeId))
        fail(
          "CONFLICT",
          "Discovery and staff calendars must use different event types."
        );
    }
  }
}
function encrypt(hostId: number, apiKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    staffCalendarPurposeKey("encryption"),
    iv
  );
  cipher.setAAD(Buffer.from(`${NAMESPACE}:${hostId}`));
  const encrypted = Buffer.concat([
    cipher.update(apiKey, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}
function decrypt(hostId: number, encoded: string): string {
  // Keep secret errors and authentication failures content-free.
  const key = staffCalendarPurposeKey("encryption");
  try {
    const parts = encoded.split(".");
    if (
      parts.length !== 4 ||
      parts[0] !== "v1" ||
      parts.slice(1).some(v => !/^[A-Za-z0-9_-]+$/.test(v))
    )
      return invalid();
    const [iv, tag, ciphertext] = parts
      .slice(1)
      .map(v => Buffer.from(v, "base64url"));
    if (iv.length !== 12 || tag.length !== 16) return invalid();
    const cipher = createDecipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(`${NAMESPACE}:${hostId}`));
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString(
      "utf8"
    );
  } catch {
    return invalid();
  }
}
function resultRows(result: unknown): Record<string, unknown>[] {
  if (!Array.isArray(result)) return invalid();
  const rows = Array.isArray(result[0]) ? result[0] : result;
  return rows as Record<string, unknown>[];
}
function affected(result: unknown): number {
  const head = Array.isArray(result) ? result[0] : result;
  return Number((head as { affectedRows?: number })?.affectedRows ?? 0);
}
async function read(
  db: Db,
  environment: string | undefined,
  locked = false
): Promise<Loaded> {
  const rows = resultRows(
    await db.execute(sql`SELECT datasetId, mode, ownerUserId, stateVersion,
    OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,
    CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ${MAX_BYTES} THEN state ELSE NULL END AS state
    FROM management_hq_datasets WHERE datasetId = ${NAMESPACE} LIMIT 1 ${locked ? sql`FOR UPDATE` : sql``}`)
  );
  let state: Stored = { format: 1, hosts: {} },
    revision = 0;
  if (rows.length) {
    const row = rows[0];
    revision = Number(row.stateVersion);
    if (
      row.datasetId !== NAMESPACE ||
      row.mode !== "live" ||
      Number(row.ownerUserId) !== 0 ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      revision > 2_147_483_646 ||
      !Number.isSafeInteger(Number(row.stateBytes)) ||
      Number(row.stateBytes) < 1 ||
      Number(row.stateBytes) > MAX_BYTES ||
      row.state == null
    )
      invalid();
    try {
      const result = storedSchema.safeParse(
        typeof row.state === "string" ? JSON.parse(row.state) : row.state
      );
      if (!result.success) return invalid();
      state = result.data;
      if (Buffer.byteLength(JSON.stringify(state)) > MAX_BYTES)
        return invalid();
    } catch {
      return invalid();
    }
  }
  const hosts = registry(environment);
  for (const [hostId, entry] of Object.entries(state.hosts)) {
    if (!Number.isSafeInteger(Number(hostId))) invalid();
    if (entry.configuration) {
      const { encryptedApiKey, ...profile } = entry.configuration;
      const host = hostSchema.safeParse({
        ...profile,
        apiKey: decrypt(Number(hostId), encryptedApiKey),
      });
      if (!host.success) return invalid();
      hosts[hostId] = host.data;
    } else if (!hosts[hostId]) invalid();
  }
  validateRegistry(hosts);
  validateDiscoveryIsolation(hosts, state.discovery);
  const modes: Record<number, StaffCalendarMode> = {},
    linkVersions: Record<number, number> = {};
  for (const [hostId, host] of Object.entries(hosts)) {
    modes[Number(hostId)] =
      state.hosts[hostId]?.mode ??
      (host.selfServiceEnabled === true ? "public" : "staff_only");
    linkVersions[Number(hostId)] = state.hosts[hostId]?.linkVersion ?? 1;
    // link_only must be visible to the legacy host selector; runtime restricts exposure.
    hosts[hostId] = {
      ...host,
      selfServiceEnabled: modes[Number(hostId)] !== "staff_only",
    };
  }
  validateRegistry(hosts);
  return {
    revision,
    state,
    hosts,
    snapshot: {
      raw: Object.keys(hosts).length ? JSON.stringify(hosts) : undefined,
      revision,
      modes,
      linkVersions,
    },
  };
}
/** Reuses the exact staff-call manage guard, with stronger human/fresh-account checks. */
async function human(
  db: Db,
  userId: number,
  superAdmin = false
): Promise<StaffCallActor> {
  if (!Number.isSafeInteger(userId) || userId < 1)
    fail("FORBIDDEN", "An active human authorised account is required.");
  const { requireStaffCallActor } = await import("./staff-calls-service");
  const actor = await requireStaffCallActor(db as StaffCallDb, userId, {
    manage: true,
  });
  const [fresh] = await db
    .select({
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      portalStatus: users.portalStatus,
      mustChangePassword: users.mustChangePassword,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (
    !fresh ||
    !fresh.isActive ||
    fresh.portalStatus !== "active" ||
    fresh.mustChangePassword ||
    fresh.role !== actor.role ||
    isReadOnlyPortalAccount(fresh) ||
    (superAdmin && fresh.role !== "super_admin")
  )
    fail(
      "FORBIDDEN",
      superAdmin
        ? "Active human super administrator access is required."
        : "An active human authorised account is required."
    );
  return actor;
}
async function noLiveCalls(db: Db, hostUserId: number, now: Date) {
  const calls = await db
    .select({ id: staffCalls.id })
    .from(staffCalls)
    .where(
      and(
        eq(staffCalls.hostUserId, hostUserId),
        or(
          inArray(staffCalls.status, ["pending", "needs_recovery"]),
          and(eq(staffCalls.status, "booked"), gt(staffCalls.endAt, now))
        )
      )
    )
    .limit(1);
  const operations = await db
    .select({ id: staffCallOperations.id })
    .from(staffCallOperations)
    .innerJoin(staffCalls, eq(staffCalls.id, staffCallOperations.callId))
    .where(
      and(
        eq(staffCalls.hostUserId, hostUserId),
        inArray(staffCallOperations.state, ["pending", "needs_recovery"])
      )
    )
    .limit(1);
  if (calls.length || operations.length)
    fail(
      "CONFLICT",
      "Existing live or unresolved calls must be completed before changing calendar profile identities."
    );
}
function profileIdentity(host: Host | undefined): string {
  if (!host) return "";
  // Presentation and order are not provider identity. Retained calls keep their own labels.
  const profiles: [string, number, number][] = (
    host.appointmentTypes ?? []
  ).map(profile => [profile.key, profile.eventTypeId, profile.durationMinutes]);
  const legacyProfiles: [string, Host["oneToOne"]][] = [
    ["support", host.oneToOne],
    ["development", host.development],
    ["accountability", host.accountability],
    ["orbit_support", host.orbitSupport],
  ];
  for (const [key, profile] of legacyProfiles) {
    if (profile)
      profiles.push([key, profile.eventTypeId, profile.durationMinutes]);
  }
  profiles.sort(
    (a, b) => a[0].localeCompare(b[0]) || a[1] - b[1] || a[2] - b[2]
  );
  return JSON.stringify([
    host.expectedCalUserId,
    host.appointmentTypes === undefined ? "legacy" : "catalogue",
    profiles,
    host.group
      ? [
          host.group.eventTypeId,
          host.group.durationMinutes,
          host.group.capacity,
          host.group.seatedWritesEnabled ?? false,
        ]
      : null,
  ]);
}
const pathFor = (hostId: number) => `/my-calls?hostId=${hostId}&book=1`;
function binding() {
  return {
    raw: process.env.JLT_STAFF_CAL_HOSTS_JSON,
    database: process.env.DATABASE_URL,
    secret: process.env.JWT_SECRET,
  };
}
function unchanged(expected: ReturnType<typeof binding>) {
  const current = binding();
  if (
    current.raw !== expected.raw ||
    current.database !== expected.database ||
    current.secret !== expected.secret
  )
    conflict();
}
export interface StaffCalendarSettingsDependencies {
  getDb?: () => Promise<Database | null>;
  now?: () => Date;
  /** Server-only read-only verifier seam. Never pass through caller input. */
  provider?: Pick<StaffCallsProvider, "checkConnection">;
}
export function createStaffCalendarSettingsService(
  deps: StaffCalendarSettingsDependencies = {}
) {
  const database = async () => {
    const db = await (deps.getDb ?? getDb)();
    if (!db)
      fail("INTERNAL_SERVER_ERROR", "Staff calendar storage is unavailable.");
    return db;
  };
  async function dto(
    db: Db,
    actorId: number,
    loaded: Loaded
  ): Promise<StaffCalendarSettingsDto> {
    const ids = Object.keys(loaded.hosts).map(Number);
    const candidates = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        or(
          ids.length ? inArray(users.id, ids) : undefined,
          and(
            eq(users.isActive, true),
            eq(users.portalStatus, "active"),
            sql`(${users.role} IN ('admin','super_admin') OR EXISTS (SELECT 1 FROM staff_role_assignments scs_role WHERE scs_role.userId = ${users.id} AND scs_role.staffRole = 'agent_engagement' AND scs_role.isActive = true))`
          )
        )
      )
      .limit(201);
    if (candidates.length > 200)
      fail("PRECONDITION_FAILED", "Too many staff calendars to list safely.");
    const names = new Map(
      candidates.map(candidate => [
        candidate.id,
        candidate.name ?? "Staff member",
      ])
    );
    const eligible: number[] = [];
    for (const candidate of candidates) {
      try {
        await human(db, candidate.id);
        eligible.push(candidate.id);
      } catch (error) {
        if (!(error instanceof TRPCError) || error.code !== "FORBIDDEN")
          throw error;
      }
    }
    // Configured but no-longer-eligible hosts remain visible to superadmin for repair, never bookable by authorization.
    const all = Array.from(new Set([...ids, ...eligible])).sort(
      (a, b) => a - b
    );
    return {
      actorId,
      revision: loaded.revision,
      discovery: loaded.state.discovery ?? defaultDiscovery(),
      hosts: all.map(hostUserId => {
        const host = loaded.hosts[String(hostUserId)],
          mode = loaded.snapshot.modes[hostUserId] ?? "staff_only";
        return {
          hostUserId,
          name: names.get(hostUserId) ?? "Staff member",
          mode,
          source: loaded.state.hosts[String(hostUserId)]?.configuration
            ? ("portal" as const)
            : ("environment" as const),
          configured: !!host,
          hasApiKey: !!host?.apiKey,
          expectedCalUserId: host?.expectedCalUserId ?? null,
          ...(host?.appointmentTypes
            ? { appointmentTypes: host.appointmentTypes }
            : {}),
          oneToOneEventTypeId: host?.oneToOne?.eventTypeId ?? null,
          oneToOneDurationMinutes: host?.oneToOne?.durationMinutes ?? 15,
          developmentEventTypeId: host?.development?.eventTypeId ?? null,
          accountabilityEventTypeId: host?.accountability?.eventTypeId ?? null,
          orbitSupportEventTypeId: host?.orbitSupport?.eventTypeId ?? null,
          bookingPath: host && mode === "public" ? pathFor(hostUserId) : null,
        };
      }),
    };
  }
  async function persist(db: Db, loaded: Loaded, state: Stored) {
    const checked = storedSchema.safeParse(state);
    if (
      !checked.success ||
      Buffer.byteLength(JSON.stringify(state)) > MAX_BYTES
    )
      invalid();
    const revision = loaded.revision + 1;
    if (revision > 2_147_483_646) invalid();
    const stateJson = JSON.stringify(state);
    const result =
      loaded.revision === 0
        ? await db.execute(
            sql`INSERT IGNORE INTO management_hq_datasets (datasetId, mode, ownerUserId, stateVersion, state, updatedAt) VALUES (${NAMESPACE}, 'live', 0, ${revision}, ${stateJson}, UTC_TIMESTAMP(3))`
          )
        : await db
            .update(managementHqDatasets)
            .set({
              stateVersion: revision,
              state,
              updatedAt: (deps.now ?? (() => new Date()))(),
            })
            .where(
              and(
                eq(managementHqDatasets.datasetId, NAMESPACE),
                eq(managementHqDatasets.mode, "live"),
                eq(managementHqDatasets.ownerUserId, 0),
                eq(managementHqDatasets.stateVersion, loaded.revision)
              )
            );
    if (affected(result) !== 1) conflict();
  }
  async function mutation(
    actorId: number,
    expectedRevision: number,
    hostUserId: number | undefined,
    requireSuper: boolean,
    change: (
      loaded: Loaded,
      db: Db,
      guard: () => Promise<void>
    ) => Promise<Stored>
  ) {
    const db = await database(),
      environment = binding();
    const authorize = async (target: Db) => {
      const actor = await human(target, actorId, requireSuper);
      if (hostUserId !== undefined) {
        if (!requireSuper && !actor.isAdmin && actor.id !== hostUserId)
          fail("FORBIDDEN", "Only your own calendar link is available.");
        await human(target, hostUserId);
      }
      unchanged(environment);
    };
    await authorize(db);
    await db.transaction(
      async tx => {
        await authorize(tx);
        const loaded = await read(tx, environment.raw, true);
        if (loaded.revision !== expectedRevision) conflict();
        const guard = () => authorize(tx);
        const state = await change(loaded, tx, guard);
        await guard();
        await persist(tx, loaded, state);
        await guard();
      },
      { isolationLevel: "serializable" }
    );
    await authorize(db);
    // Re-read complete state after commit; callers always get the latest safe revision.
    const loaded = await read(db, environment.raw);
    const result = await dto(db, actorId, loaded);
    await authorize(db);
    return result;
  }
  return {
    async list(actorId: number): Promise<StaffCalendarSettingsDto> {
      const db = await database(),
        environment = binding();
      await human(db, actorId, true);
      const result = await db.transaction(async tx => {
        await human(tx, actorId, true);
        const loaded = await read(tx, environment.raw);
        const result = await dto(tx, actorId, loaded);
        await human(tx, actorId, true);
        unchanged(environment);
        return result;
      });
      await human(db, actorId, true);
      unchanged(environment);
      return result;
    },
    async save(
      actorId: number,
      raw: unknown
    ): Promise<StaffCalendarSettingsDto> {
      const input = parse(staffCalendarSaveInput, raw);
      return mutation(
        actorId,
        input.expectedRevision,
        input.hostUserId,
        true,
        async (loaded, db, guard) => {
          const old = loaded.hosts[String(input.hostUserId)];
          const apiKey = input.apiKey ?? old?.apiKey;
          if (!apiKey)
            fail("BAD_REQUEST", "An API key is required for a new calendar.");
          const host: Host = {
            ...(old ?? {}),
            apiKey,
            expectedCalUserId: input.expectedCalUserId,
            selfServiceEnabled: input.mode !== "staff_only",
          };
          if (input.appointmentTypes !== undefined) {
            host.appointmentTypes = input.appointmentTypes;
            // An explicit catalogue replaces every old one-to-one mapping, never group.
            delete host.oneToOne;
            delete host.development;
            delete host.accountability;
            delete host.orbitSupport;
          } else {
            if (old?.appointmentTypes)
              fail(
                "BAD_REQUEST",
                "Submit the existing appointment catalogue when editing this calendar."
              );
            host.oneToOne = {
              eventTypeId: input.oneToOneEventTypeId!,
              durationMinutes: 15,
            };
            const optional = [
              ["developmentEventTypeId", "development"],
              ["accountabilityEventTypeId", "accountability"],
              ["orbitSupportEventTypeId", "orbitSupport"],
            ] as const;
            for (const [field, profile] of optional) {
              if (input[field] === null) delete host[profile];
              else if (input[field] !== undefined) {
                if (profile === "accountability")
                  host.accountability = {
                    eventTypeId: input[field]!,
                    durationMinutes: 15,
                  };
                else
                  host[profile] = {
                    eventTypeId: input[field]!,
                    durationMinutes: 30,
                  };
              }
            }
          }
          validateRegistry({ ...loaded.hosts, [input.hostUserId]: host });
          validateDiscoveryIsolation(
            { ...loaded.hosts, [input.hostUserId]: host },
            loaded.state.discovery
          );
          if (profileIdentity(old) !== profileIdentity(host))
            await noLiveCalls(
              db,
              input.hostUserId,
              (deps.now ?? (() => new Date()))()
            );
          const snapshot: StaffCalendarConfigurationSnapshot = {
            ...loaded.snapshot,
            raw: JSON.stringify({ ...loaded.hosts, [input.hostUserId]: host }),
            modes: { ...loaded.snapshot.modes, [input.hostUserId]: input.mode },
            linkVersions: {
              ...loaded.snapshot.linkVersions,
              [input.hostUserId]:
                loaded.snapshot.linkVersions[input.hostUserId] ?? 1,
            },
          };
          const provider =
            deps.provider ??
            new (await import("./staff-calls-provider")).StaffCallsProvider({
              resolveParticipant: async () => null,
            });
          const targets: StaffCallTarget[] = host.appointmentTypes
            ? host.appointmentTypes.map(profile => ({
                hostUserId: input.hostUserId,
                kind: "oneToOne" as const,
                appointmentType: profile.key,
              }))
            : [];
          if (!host.appointmentTypes) {
            if (host.oneToOne)
              targets.push({
                hostUserId: input.hostUserId,
                kind: "oneToOne",
                appointmentType: "support",
              });
            if (host.development)
              targets.push({
                hostUserId: input.hostUserId,
                kind: "oneToOne",
                appointmentType: "development",
              });
            if (host.accountability)
              targets.push({
                hostUserId: input.hostUserId,
                kind: "oneToOne",
                appointmentType: "accountability",
              });
            if (host.orbitSupport)
              targets.push({
                hostUserId: input.hostUserId,
                kind: "oneToOne",
                appointmentType: "orbit_support",
              });
          }
          if (host.group)
            targets.push({ hostUserId: input.hostUserId, kind: "group" });
          await runWithStaffCalendarConfiguration(snapshot, async () => {
            for (const target of targets) {
              await guard();
              const diagnostic = await provider.checkConnection(target, guard);
              if (!diagnostic.connected || diagnostic.code !== "READY")
                fail(
                  "PRECONDITION_FAILED",
                  "The calendar account and every configured profile must pass read-only connection verification."
                );
            }
          });
          await guard();
          if (profileIdentity(old) !== profileIdentity(host))
            await noLiveCalls(
              db,
              input.hostUserId,
              (deps.now ?? (() => new Date()))()
            );
          const { apiKey: _secret, ...configuration } = host;
          return {
            ...loaded.state,
            hosts: {
              ...loaded.state.hosts,
              [input.hostUserId]: {
                mode: input.mode,
                linkVersion:
                  loaded.snapshot.linkVersions[input.hostUserId] ?? 1,
                configuration: {
                  ...configuration,
                  encryptedApiKey: encrypt(input.hostUserId, apiKey),
                },
              },
            },
          };
        }
      );
    },
    async rotateLink(
      actorId: number,
      raw: unknown
    ): Promise<StaffCalendarSettingsDto> {
      const input = parse(staffCalendarRotateLinkInput, raw);
      return mutation(
        actorId,
        input.expectedRevision,
        input.hostUserId,
        true,
        async loaded => {
          if (!loaded.hosts[String(input.hostUserId)])
            fail("NOT_FOUND", "Staff calendar is not configured.");
          staffCalendarPurposeKey("booking-link");
          const current = loaded.state.hosts[String(input.hostUserId)];
          const linkVersion =
            (loaded.snapshot.linkVersions[input.hostUserId] ?? 1) + 1;
          return {
            ...loaded.state,
            hosts: {
              ...loaded.state.hosts,
              [input.hostUserId]: {
                ...current,
                mode: loaded.snapshot.modes[input.hostUserId],
                linkVersion,
              },
            },
          };
        }
      );
    },
    async shareLink(
      actorId: number,
      raw: unknown
    ): Promise<StaffCalendarShareLinkResult> {
      const input = parse(staffCalendarShareLinkInput, raw);
      const db = await database(),
        environment = binding();
      const guard = async (target: Db) => {
        const actor = await human(target, actorId);
        if (!actor.isAdmin && actor.id !== input.hostUserId)
          fail("FORBIDDEN", "Only your own calendar link is available.");
        await human(target, input.hostUserId);
        unchanged(environment);
      };
      await guard(db);
      const result = await db.transaction(async tx => {
        await guard(tx);
        const loaded = await read(tx, environment.raw);
        if (!loaded.hosts[String(input.hostUserId)])
          fail("NOT_FOUND", "Staff calendar is not configured.");
        const mode = loaded.snapshot.modes[input.hostUserId];
        if (mode === "staff_only")
          fail(
            "PRECONDITION_FAILED",
            "This calendar does not allow self-service booking."
          );
        let bookingPath = pathFor(input.hostUserId);
        if (mode === "link_only") {
          const token = createHmac(
            "sha256",
            staffCalendarPurposeKey("booking-link")
          )
            .update(
              `${input.hostUserId}:${loaded.snapshot.linkVersions[input.hostUserId] ?? 1}`
            )
            .digest("base64url");
          bookingPath += `&token=${token}`;
        }
        await guard(tx);
        return {
          actorId,
          hostUserId: input.hostUserId,
          bookingPath,
          revision: loaded.revision,
          mode,
        };
      });
      await guard(db);
      return result;
    },
    async saveDiscovery(
      actorId: number,
      raw: unknown
    ): Promise<StaffCalendarSettingsDto> {
      const input = parse(staffCalendarSaveDiscoveryInput, raw);
      return mutation(
        actorId,
        input.expectedRevision,
        undefined,
        true,
        async loaded => {
          const discovery = {
            eventTypeIds: input.eventTypeIds,
            eventSlugs: input.eventSlugs,
          };
          validateDiscoveryIsolation(loaded.hosts, discovery);
          return { ...loaded.state, discovery };
        }
      );
    },
  };
}
export const staffCalendarSettingsService =
  createStaffCalendarSettingsService();
/** Internal fresh loader, not an RPC: snapshots contain cleartext keys solely for provider use. */
export async function loadStaffCalendarConfiguration(): Promise<StaffCalendarConfigurationSnapshot> {
  const environment = binding();
  if (!environment.database) {
    const hosts = registry(environment.raw);
    const modes: Record<number, StaffCalendarMode> = {},
      linkVersions: Record<number, number> = {};
    for (const [hostId, host] of Object.entries(hosts)) {
      modes[Number(hostId)] =
        host.selfServiceEnabled === true ? "public" : "staff_only";
      linkVersions[Number(hostId)] = 1;
    }
    return { raw: environment.raw, revision: 0, modes, linkVersions };
  }
  const db = await getDb();
  if (!db)
    fail("INTERNAL_SERVER_ERROR", "Staff calendar storage is unavailable.");
  const loaded = await read(db, environment.raw);
  unchanged(environment);
  return loaded.snapshot;
}
export async function getDiscoveryCalendarScope(): Promise<StaffCalendarDiscoveryScope> {
  if (!process.env.DATABASE_URL) return defaultDiscovery();
  const environment = binding(),
    db = await getDb();
  if (!db)
    fail("INTERNAL_SERVER_ERROR", "Staff calendar storage is unavailable.");
  const loaded = await read(db, environment.raw);
  unchanged(environment);
  const discovery = loaded.state.discovery ?? defaultDiscovery();
  return {
    eventTypeIds: [...discovery.eventTypeIds],
    eventSlugs: [...discovery.eventSlugs],
  };
}
