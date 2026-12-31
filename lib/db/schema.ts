/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 */
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const customers = sqliteTable("customers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  phone: text("phone").notNull(),
  address: text("address"),
  // Dominican cédula, stored normalized (digits only, 11 chars). Display
  // formatting ("XXX-XXXXXXX-X") is the UI's job — see lib/utils/cedula.ts.
  cedula: text("cedula"),
  // Semantic key into a curated set (see lib/customers/avatarKeys.ts /
  // components/avatars.ts) — not a photo, no camera/storage permissions.
  avatarKey: text("avatar_key"),
  // When the Sheet last confirmed holding this row (set by push on success,
  // and by pull for every row it reads). Only rows with this set can be
  // treated as deleted when they go missing from the Sheet — see
  // lib/sync/pullPlan.ts. Null for rows the Sheet never confirmed.
  pushedAt: integer("pushed_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

/**
 * A customer's photo, at most one per customer. Kept out of `customers` so
 * lists and the customer's Sheet row stay light. The key is named `id` (it
 * equals `customers.id`) so the generic sync code can address it like the
 * other synced tables. Deleting the customer deletes its photo.
 */
export const customerPhotos = sqliteTable("customer_photos", {
  id: text("id")
    .primaryKey()
    .references(() => customers.id, { onDelete: "cascade" }),
  // Base64 JPEG with no "data:" prefix — see lib/photos/photo.schema.ts.
  photo: text("photo").notNull(),
  // Same meaning as customers.pushedAt.
  pushedAt: integer("pushed_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const pendingMutations = sqliteTable("pending_mutations", {
  id: text("id").primaryKey(),
  entity: text("entity").notNull(),
  entityId: text("entity_id").notNull(),
  operation: text("operation").notNull(),
  payload: text("payload").notNull(),
  status: text("status").notNull().default("pending"),
  retryCount: integer("retry_count").notNull().default(0),
  lastError: text("last_error"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const syncMeta = sqliteTable("sync_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull()
});

/**
 * One row per install (the lender's own identity), keyed by a fixed
 * singleton id — see `PROFILE_ID` in `lib/profile/profile.schema.ts`.
 */
export const profile = sqliteTable("profile", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  avatarKey: text("avatar_key"),
  businessName: text("business_name"),
  phone: text("phone"),
  // The lender's photo, same format as customer_photos.photo.
  photo: text("photo"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const loans = sqliteTable("loans", {
  id: text("id").primaryKey(),
  customerId: text("customer_id")
    .notNull()
    .references(() => customers.id),
  principalCents: integer("principal_cents").notNull(),
  interestRateBps: integer("interest_rate_bps").notNull(),
  termCount: integer("term_count").notNull(),
  frequency: text("frequency").notNull(),
  startDate: integer("start_date", { mode: "timestamp" }).notNull(),
  status: text("status").notNull().default("active"),
  notes: text("notes"),
  // Days past due before mora (late fee) starts accruing. Nullable rather
  // than backfilled so existing loans need no data migration — null is
  // treated as the 7-day default at read time (see
  // `lib/loans/loan.schema.ts`'s `DEFAULT_GRACE_DAYS`).
  graceDays: integer("grace_days"),
  // Whether mora (late fee) applies to this loan at all. Nullable rather
  // than backfilled so existing loans need no data migration — null is
  // treated as "enabled" at read time (see `lib/loans/mora.ts`'s
  // `isMoraEnabled`). Only `false` disables mora.
  moraEnabled: integer("mora_enabled", { mode: "boolean" }),
  // The loan's own mora rate, in basis points (1000 = 10%). Nullable —
  // null is treated as `DEFAULT_MORA_RATE_BPS` at read time (see
  // `lib/loans/mora.ts`'s `effectiveMoraRateBps`).
  moraRateBps: integer("mora_rate_bps"),
  // Whether a daily loan's schedule skips Sundays (no cuota ever falls due
  // on a Sunday). Nullable rather than backfilled so existing loans need no
  // data migration — null is treated as "off" at read time (see
  // `lib/loans/loanViews.ts`'s `installmentDueDate`). Meaningless for
  // non-daily frequencies.
  skipSundays: integer("skip_sundays", { mode: "boolean" }),
  // "term" | "open_credit" (crédito abierto). Nullable rather than
  // backfilled so existing loans need no data migration — null is treated
  // as "term" at read time (see `lib/loans/loan.schema.ts`'s
  // `effectiveLoanType`), mirroring the moraEnabled/skipSundays pattern.
  // Open-credit loans run interest-only cycles on an outstanding capital
  // balance instead of a fixed cuota schedule — see `lib/loans/openCredit.ts`.
  loanType: text("loan_type"),
  // Tradicional Plus's fixed penalty, in cents. Null for every other loan
  // type. Penalties paid are counted from `payments` rows flagged
  // `tipo: "penalidad"`, not stored here — see `lib/loans/tradicionalPlus.ts`.
  penaltyCents: integer("penalty_cents"),
  // When the Sheet last confirmed holding this row (set by push on success,
  // and by pull for every row it reads). Only rows with this set can be
  // treated as deleted when they go missing from the Sheet — see
  // lib/sync/pullPlan.ts. Null for rows the Sheet never confirmed.
  pushedAt: integer("pushed_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const payments = sqliteTable("payments", {
  id: text("id").primaryKey(),
  loanId: text("loan_id")
    .notNull()
    .references(() => loans.id),
  amountCents: integer("amount_cents").notNull(),
  paidAt: integer("paid_at", { mode: "timestamp" }).notNull(),
  method: text("method"),
  // Free text only; never read for the payment's kind (that's `tipo`).
  notes: text("notes"),
  // The payment's kind: "cuota" | "mora" | "penalidad". No CHECK
  // constraint (adding one would rebuild the table); the app validates it.
  // Rows from before this column were backfilled from the legacy `notes`
  // flags — see `lib/payments/paymentNotes.ts` `legacyPaymentKind`.
  tipo: text("tipo").notNull().default("cuota"),
  // "capital" for a crédito abierto abono the lender sent straight to
  // capital; null (every other row, and every row from before this column)
  // covers interest first — see `lib/loans/openCredit.ts`. Separate from
  // `tipo` because older app versions reject a Pagos tab with an unknown Tipo.
  appliedTo: text("applied_to").$type<"capital">(),
  // When the Sheet last confirmed holding this row (set by push on success,
  // and by pull for every row it reads). Only rows with this set can be
  // treated as deleted when they go missing from the Sheet — see
  // lib/sync/pullPlan.ts. Null for rows the Sheet never confirmed.
  pushedAt: integer("pushed_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const visits = sqliteTable("visits", {
  id: text("id").primaryKey(),
  customerId: text("customer_id")
    .notNull()
    .references(() => customers.id),
  loanId: text("loan_id").references(() => loans.id),
  outcome: text("outcome").notNull(),
  promiseDate: integer("promise_date", { mode: "timestamp" }),
  promiseAmountCents: integer("promise_amount_cents"),
  note: text("note"),
  // When the Sheet last confirmed holding this row (set by push on success,
  // and by pull for every row it reads). Only rows with this set can be
  // treated as deleted when they go missing from the Sheet — see
  // lib/sync/pullPlan.ts. Null for rows the Sheet never confirmed.
  pushedAt: integer("pushed_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

/**
 * A caja (cash-on-hand) close: an immutable ledger row recording the
 * reconciled total for a period. `periodStart` is the previous close's
 * `closedAt`, or null for the very first close (period begins at the
 * beginning of time). Append-only — no edit flow, like payments/visits.
 */
export const cashCloses = sqliteTable("cash_closes", {
  id: text("id").primaryKey(),
  amountCents: integer("amount_cents").notNull(),
  periodStart: integer("period_start", { mode: "timestamp" }),
  closedAt: integer("closed_at", { mode: "timestamp" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});
