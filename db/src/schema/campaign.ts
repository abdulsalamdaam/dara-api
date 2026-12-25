import { boolean, integer, jsonb, numeric, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

/** Legal documents, consents, promotions, refunds and points — 0110_campaign_legal_points.sql. */

const ts = (name: string) => timestamp(name, { withTimezone: true });

export type LegalContext = "signup" | "purchase" | "promo" | "points";

export const legalDocumentsTable = pgTable("legal_documents", {
  key: text("key").primaryKey(),
  titleAr: text("title_ar").notNull(),
  titleEn: text("title_en").notNull(),
  consentAt: text("consent_at").array().$type<LegalContext[]>().notNull().default([]),
  sort: integer("sort").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
});

export const legalVersionsTable = pgTable("legal_document_versions", {
  id: serial("id").primaryKey(),
  documentKey: text("document_key").notNull(),
  version: integer("version").notNull(),
  status: text("status").$type<"draft" | "published">().notNull().default("draft"),
  titleAr: text("title_ar").notNull(),
  titleEn: text("title_en").notNull(),
  bodyAr: text("body_ar").notNull(),
  bodyEn: text("body_en").notNull(),
  changeNote: text("change_note"),
  isMaterial: boolean("is_material").notNull().default(true),
  effectiveAt: ts("effective_at"),
  publishedAt: ts("published_at"),
  publishedBy: integer("published_by"),
  createdBy: integer("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
});

export const legalConsentsTable = pgTable("legal_consents", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  versionId: integer("version_id").notNull(),
  documentKey: text("document_key").notNull(),
  version: integer("version").notNull(),
  source: text("source").notNull(),
  paymentId: integer("payment_id"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  acceptedAt: ts("accepted_at").notNull().defaultNow(),
});

export const promotionsTable = pgTable("promotions", {
  id: serial("id").primaryKey(),
  key: text("key").notNull(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  summaryAr: text("summary_ar").notNull().default(""),
  summaryEn: text("summary_en").notNull().default(""),
  bonusMonths: integer("bonus_months").notNull(),
  plans: text("plans").array().notNull().default([]),
  cycles: text("cycles").array().notNull().default(["yearly"]),
  newCustomersOnly: boolean("new_customers_only").notNull().default(true),
  isActive: boolean("is_active").notNull().default(false),
  startsAt: ts("starts_at"),
  endsAt: ts("ends_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
});

export const promotionRedemptionsTable = pgTable("promotion_redemptions", {
  paymentId: integer("payment_id").primaryKey(),
  userId: integer("user_id").notNull(),
  promotionId: integer("promotion_id").notNull(),
  bonusMonths: integer("bonus_months").notNull(),
  newCustomersOnly: boolean("new_customers_only").notNull().default(true),
  status: text("status").$type<"pending" | "granted" | "not_granted" | "revoked">().notNull().default("pending"),
  grantedAt: ts("granted_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const refundRequestsTable = pgTable("refund_requests", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  paymentId: integer("payment_id").notNull(),
  kind: text("kind").$type<"subscription" | "points">().notNull(),
  reason: text("reason").notNull(),
  status: text("status").$type<"requested" | "approved" | "refunded" | "rejected">().notNull().default("requested"),
  paidAmount: numeric("paid_amount", { precision: 12, scale: 2 }).notNull(),
  refundAmount: numeric("refund_amount", { precision: 12, scale: 2 }).notNull(),
  decidedBy: integer("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  refundedAt: ts("refunded_at"),
  refundReference: text("refund_reference"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const pointServicesTable = pgTable("point_services", {
  key: text("key").primaryKey(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  descriptionAr: text("description_ar").notNull().default(""),
  descriptionEn: text("description_en").notNull().default(""),
  cost: integer("cost").notNull(),
  isActive: boolean("is_active").notNull().default(false),
  sort: integer("sort").notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
});

export const pointPacksTable = pgTable("point_packs", {
  id: serial("id").primaryKey(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  points: integer("points").notNull(),
  priceSar: numeric("price_sar", { precision: 12, scale: 2 }).notNull(),
  isActive: boolean("is_active").notNull().default(false),
  sort: integer("sort").notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
});

export const pointLotsTable = pgTable("point_lots", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  paymentId: integer("payment_id"),
  points: integer("points").notNull(),
  remaining: integer("remaining").notNull(),
  expiresAt: ts("expires_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type PointLedgerKind = "purchase" | "grant" | "consume" | "release" | "expire" | "refund" | "adjust";

export const pointLedgerTable = pgTable("point_ledger", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  kind: text("kind").$type<PointLedgerKind>().notNull(),
  delta: integer("delta").notNull(),
  balanceAfter: integer("balance_after").notNull(),
  serviceKey: text("service_key"),
  paymentId: integer("payment_id"),
  ref: text("ref"),
  note: text("note"),
  actorId: integer("actor_id"),
  lots: jsonb("lots").$type<Array<{ lotId: number; points: number }>>(),
  settledAt: ts("settled_at"),
  reversesId: integer("reverses_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
});
