import {
  bigint,
  boolean,
  index,
  int,
  mysqlTable,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/mysql-core";

export const passkeyCredentials = mysqlTable(
  "portal_passkey_credentials",
  {
    idHash: varchar("idHash", { length: 64 }).primaryKey(),
    id: varchar("id", { length: 1024 }).notNull(),
    userId: int("userId").notNull(),
    userHandle: varchar("userHandle", { length: 43 }).notNull(),
    publicKey: text("publicKey").notNull(),
    counter: bigint("counter", { mode: "number", unsigned: true }).notNull(),
    revision: int("revision").default(0).notNull(),
    transports: varchar("transports", { length: 255 }).notNull(),
    deviceType: varchar("deviceType", { length: 16 })
      .$type<"singleDevice" | "multiDevice">()
      .notNull(),
    backedUp: boolean("backedUp").notNull(),
    label: varchar("label", { length: 80 }).notNull(),
    createdAt: timestamp("createdAt", { fsp: 3 }).notNull(),
    lastUsedAt: timestamp("lastUsedAt", { fsp: 3 }),
    revokedAt: timestamp("revokedAt", { fsp: 3 }),
  },
  t => [index("portal_passkey_credential_user_idx").on(t.userId, t.revokedAt)]
);

export const passkeyChallenges = mysqlTable(
  "portal_passkey_challenges",
  {
    tokenHash: varchar("tokenHash", { length: 64 }).primaryKey(),
    kind: varchar("kind", { length: 16 })
      .$type<"registration" | "authentication">()
      .notNull(),
    userId: int("userId"),
    challenge: varchar("challenge", { length: 128 }).notNull(),
    bindingHash: varchar("bindingHash", { length: 64 }).notNull(),
    userHandle: varchar("userHandle", { length: 43 }),
    passwordHashDigest: varchar("passwordHashDigest", { length: 64 }),
    factorVersion: int("factorVersion"),
    label: varchar("label", { length: 80 }),
    createdAt: timestamp("createdAt", { fsp: 3 }).notNull(),
    expiresAt: timestamp("expiresAt", { fsp: 3 }).notNull(),
    consumedAt: timestamp("consumedAt", { fsp: 3 }),
    completedAt: timestamp("completedAt", { fsp: 3 }),
  },
  t => [
    index("portal_passkey_challenge_user_idx").on(t.userId, t.createdAt),
    index("portal_passkey_challenge_expiry_idx").on(t.expiresAt),
  ]
);

export const passkeyRateLimits = mysqlTable(
  "portal_passkey_rate_limits",
  {
    keyHash: varchar("keyHash", { length: 64 }).primaryKey(),
    count: int("count").default(0).notNull(),
    windowStartedAt: timestamp("windowStartedAt", { fsp: 3 }).notNull(),
    expiresAt: timestamp("expiresAt", { fsp: 3 }).notNull(),
  },
  t => [index("portal_passkey_rate_expiry_idx").on(t.expiresAt)]
);
