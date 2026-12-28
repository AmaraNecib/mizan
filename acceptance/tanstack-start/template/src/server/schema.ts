import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("emailVerified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
});

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: text("userId").notNull().references(() => user.id),
  expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
});

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("accountId").notNull(),
  providerId: text("providerId").notNull(),
  userId: text("userId").notNull().references(() => user.id),
  accessToken: text("accessToken"),
  refreshToken: text("refreshToken"),
  idToken: text("idToken"),
  accessTokenExpiresAt: integer("accessTokenExpiresAt", { mode: "timestamp_ms" }),
  refreshTokenExpiresAt: integer("refreshTokenExpiresAt", { mode: "timestamp_ms" }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
});

export const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }),
});

export const partitionMembership = sqliteTable("host_partition_membership", {
  principalId: text("principal_id").notNull().references(() => user.id),
  partitionId: text("partition_id").notNull(),
  role: text("role", { enum: ["member", "administrator"] }).notNull(),
}, (table) => [primaryKey({ columns: [table.principalId, table.partitionId] })]);

export const policyRevision = sqliteTable("partition_policy_revision", {
  partitionId: text("partition_id").primaryKey(),
  revision: integer("revision").notNull(),
});

export const authorizationFact = sqliteTable("authorization_fact", {
  partitionId: text("partition_id").notNull(),
  subjectPrincipalId: text("subject_principal_id").notNull(),
  permissionKey: text("permission_key").notNull(),
  effect: text("effect", { enum: ["grant", "deny"] }).notNull(),
}, (table) => [primaryKey({ columns: [table.partitionId, table.subjectPrincipalId, table.permissionKey, table.effect] })]);

export const projectRecord = sqliteTable("protected_resource", {
  resourceId: text("resource_id").primaryKey(),
  partitionId: text("partition_id").notNull(),
  ownerPrincipalId: text("owner_principal_id").notNull(),
  value: text("value").notNull(),
  version: integer("version").notNull(),
});

export const schema = { user, session, account, verification, partitionMembership, policyRevision, authorizationFact, projectRecord };
