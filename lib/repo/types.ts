/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 */
import type { Customer, CreateCustomerInput } from "../customers/customer.schema";
import type {
  Loan,
  LoanWithCustomer,
  LoanDetail,
  CreateLoanInput,
  LoanFrequency,
  LoanStatus,
  LoanTermsInput
} from "../loans/loan.schema";
import type { OpenCreditCycle } from "../loans/openCredit";
import type { Payment, CreatePaymentInput, PaymentMethod } from "../payments/payment.schema";
import type { PushResult } from "../sync/push";
import type { PullResult } from "../sync/pull";
import type { DeletionCounts, TabProblem } from "../sync/pullPlan";
import type { Backup, RestoreBackupResult } from "../backups";
import type { CreateVisitInput, Visit } from "../visits/visit.schema";
import type { Profile, SetProfileInput } from "../profile/profile.schema";
import type { CashClose, CashSummary } from "../cashClose/cashClose.schema";
import type { OwnerPosition } from "../reports/position.schema";

/** Row shape for the Buscar screen: status line + navigation target. */
export interface CustomerSearchResult {
  id: string;
  name: string;
  avatarKey: string | null;
  /** Base64 JPEG (no `data:` prefix), or null when the customer has none. */
  photo: string | null;
  inMora: boolean;
  loanCount: number;
}

/**
 * "atraso" is a Tradicional Plus loan past its due date: late, but never in
 * mora (an unpaid cycle becomes a penalty instead — see lib/loans/tradicionalPlus.ts).
 */
export type CustomerStanding = "al_dia" | "mora" | "atraso";

/**
 * Crédito abierto projection for the Cliente Detalle loan card, in place of
 * a term loan's cuota count — `null` on `CustomerLoanSummary` for a term
 * loan. `capitalPaidRatio` is `1 - balanceCents / principalCents`, already
 * clamped to `[0, 1]` (see `buildCustomerLoanSummary`) so capitalized
 * interest that grows the balance past the original principal never reads
 * as a negative percentage. `interestRateBps` is the per-cycle rate, for
 * the "5% semanal" sub-line (same vocabulary as `LoanDetailScreen`'s
 * open-credit branch). The card's `nextDueDate`/`nextAmountCents` fields
 * above already carry the next cycle's due date and interest in this case.
 */
export interface CustomerOpenCreditSummary {
  /** Per-cycle rate — for "5% semanal" in the sub-line. */
  interestRateBps: number;
  /** Outstanding capital balance — not rendered directly today (the card
   * shows `capitalPaidRatio`), kept for parity with `OpenCreditView`. */
  balanceCents: number;
  /** 1 - balanceCents/principalCents, clamped to [0, 1]. */
  capitalPaidRatio: number;
}

/** One active loan as summarized on the Cliente Detalle screen. */
export interface CustomerLoanSummary {
  loanId: string;
  code: string;
  principalCents: number;
  frequency: LoanFrequency;
  /** Cuota count — meaningless (0) for an open-credit loan; use `openCredit` instead. */
  installmentsPaid: number;
  installmentsTotal: number;
  nextDueDate: Date | null;
  nextAmountCents: number;
  /** Present only for a crédito abierto loan; `null` for a term loan. */
  openCredit: CustomerOpenCreditSummary | null;
}

/** One archived loan in Cliente Detalle's ARCHIVADOS section. */
export interface ArchivedLoanSummary {
  loanId: string;
  code: string;
  principalCents: number;
  frequency: LoanFrequency;
  paymentCount: number;
  collectedCents: number;
  /** The loan's last update — when it was archived, since archived loans can't be edited. */
  archivedAt: Date;
}

/** A recent-history entry ("Pago cuota 3 · RD$2,400"). */
export interface CustomerActivityItem {
  id: string;
  description: string;
  at: Date;
}

/**
 * Everything the Cliente Detalle screen renders. `cedula`/`sinceYear` are
 * null when unknown (the real client has no cédula column yet), and
 * `standing` is "al_dia" in real mode until a mora domain exists.
 */
export interface CustomerDetailView {
  id: string;
  name: string;
  avatarKey: string | null;
  /** Base64 JPEG (no `data:` prefix), or null when the customer has none. */
  photo: string | null;
  phone: string;
  address: string | null;
  cedula: string | null;
  sinceYear: number | null;
  standing: CustomerStanding;
  activeLoans: CustomerLoanSummary[];
  archivedLoans: ArchivedLoanSummary[];
  recentActivity: CustomerActivityItem[];
}

export interface CustomerRepo {
  list(): Promise<Customer[]>;
  get(id: string): Promise<Customer | null>;
  /** `input.photo`, when given, is saved with the customer. */
  create(input: CreateCustomerInput): Promise<Customer>;
  /** `input.photo`: undefined keeps the photo, a string replaces it, null removes it. */
  update(id: string, input: CreateCustomerInput): Promise<Customer>;
  /** The customer's photo (base64 JPEG), or null when it has none. */
  getPhoto(id: string): Promise<string | null>;
  /** Name/phone substring match, case-insensitive. Empty query = all customers. */
  search(query: string): Promise<CustomerSearchResult[]>;
  getDetail(id: string): Promise<CustomerDetailView | null>;
}

/**
 * Open-credit projection for the 06c/07c screens; `null` for a term loan.
 * Mirrors `OpenCreditState` (see `lib/loans/openCredit.ts`) but adds the
 * loan's own rate/frequency, which the screens need to render "5% semanal"
 * and the after-payment interest preview without a second loan fetch.
 */
export interface OpenCreditView {
  /** Total owed toward the balance — capital + intereses sumados ("Para saldar"). */
  balanceCents: number;
  /** Capital pendiente — never above what was lent. */
  principalBalanceCents: number;
  /** Intereses sumados: capitalized interest not yet paid off. */
  capitalizedInterestCents: number;
  /** Current cycle's unpaid interest + intereses sumados ("Para ponerse al día"). */
  catchUpCents: number;
  /** Grace days this loan gives after each due date (0 = none). */
  graceDays: number;
  /** Last day the next interest can be paid before it's added to the balance. */
  nextGraceEndDate: Date;
  /** Current-cycle interest — "Interés del próximo pago" in the UI. */
  interestDueCents: number;
  /** Próx. pago. */
  nextDueDate: Date;
  /** Per-cycle rate — for "5% semanal" and the after-capital preview. */
  interestRateBps: number;
  /** For the freq label and preview math. */
  frequency: LoanFrequency;
  /** Whether "Solo abono" can be collected now (see `openCreditState`). */
  canPayCapital: boolean;
  isClosed: boolean;
  /** Historial de ciclos. */
  cycles: OpenCreditCycle[];
}

export type CuotaStatus = "paid" | "overdue" | "upcoming";

/** One row of the Plan de pagos. Labels are computed in the UI. */
export interface LoanScheduleItem {
  number: number;
  dueDate: Date;
  /** Includes the accrued mora on the first overdue cuota. */
  amountCents: number;
  status: CuotaStatus;
}

/** One line of the "Total a pagar hoy" breakdown. */
export interface DueTodayLine {
  kind: "installment" | "mora" | "penalty";
  installmentNumber?: number;
  dueDate?: Date;
  moraDays?: number;
  /** Owed Tradicional Plus penalties on a "penalty" line. */
  penaltyCount?: number;
  amountCents: number;
}

/**
 * Where a Tradicional Plus loan stands — see `lib/loans/tradicionalPlus.ts`.
 * Penalties never count toward the balance; each one paid moved the
 * remaining schedule one cycle later.
 */
export interface TradicionalPlusView {
  penaltyCents: number;
  graceDays: number;
  /** Penalties paid so far — "Corrida N veces". */
  timesMoved: number;
  /** Cycles past their grace with nothing paid. */
  owedPenalties: number;
  owedCents: number;
  nextCuotaCents: number;
  /** The next cuota to pay (1-based), or null once paid off. */
  nextCuotaNumber: number | null;
  /** The next cuota's due date after every move so far, or null once paid off. */
  nextDueDate: Date | null;
  /** A cuota alone: nothing owed and the cuota is due (today or past). */
  canCollectCuota: boolean;
  /** Owed penalties, or the next cycle is due (today or within grace). */
  canCollectPenalty: boolean;
  /** Most penalties one cobro can take: every owed one, else one. */
  maxPenaltyCount: number;
}

/**
 * Everything the Préstamo Detalle screen renders. Mora comes back zero in
 * real mode until a mora domain exists; the mock stages the design's
 * overdue exemplar.
 */
export interface LoanDetailView {
  id: string;
  code: string;
  customerId: string;
  customerName: string;
  business: string | null;
  frequency: LoanFrequency;
  termCount: number;
  startDate: Date;
  endDate: Date | null;
  /** Principal only — the amount disbursed, before interest. */
  principalCents: number;
  /** Flat add-on interest over the life of the loan (see `lib/loans/loanMath.ts`). */
  totalInterestCents: number;
  /** Principal + totalInterestCents — the full amount the loan will collect ("Total a pagar"). */
  totalRepayCents: number;
  balanceCents: number;
  paidCents: number;
  installmentsPaid: number;
  installmentsTotal: number;
  nextDueDate: Date | null;
  moraCents: number;
  moraDays: number;
  dueTodayCents: number;
  dueTodayLines: DueTodayLine[];
  schedule: LoanScheduleItem[];
  status: LoanStatus;
  /** Payments recorded against this loan — any payment locks Editar préstamo. */
  paymentCount: number;
  /** Everything those payments collected, mora included — what stays in Cuadre if it's archived. */
  collectedCents: number;
  /** Set only for an archived loan (see `ARCHIVED_LOAN_STATUS`). */
  archivedAt: Date | null;
  /** Populated instead of the term fields above's meaningful use when this is a crédito abierto loan; `null` for a term loan. */
  openCredit: OpenCreditView | null;
  /** Set for a Tradicional Plus loan (the term fields above already carry its moved schedule); `null` otherwise. */
  tradicionalPlus: TradicionalPlusView | null;
}

/** One row of the Histórico de Pagos list. */
export interface PaymentHistoryEntry {
  id: string;
  date: Date;
  label: string;
  subLabel: string;
  amountCents: number;
}

/** Everything the Histórico de Pagos screen renders for one loan. */
export interface PaymentHistoryView {
  totalCollectedCents: number;
  installmentsPaid: number;
  installmentsTotal: number;
  moraPaidCents: number;
  lastPaymentAt: Date | null;
  entries: PaymentHistoryEntry[];
}

export interface LoanRepo {
  list(): Promise<LoanWithCustomer[]>;
  listByCustomer(customerId: string): Promise<Loan[]>;
  get(id: string): Promise<LoanDetail | null>;
  create(input: CreateLoanInput): Promise<Loan>;
  getDetailView(id: string): Promise<LoanDetailView | null>;
  getPaymentHistory(id: string): Promise<PaymentHistoryView | null>;
  /** Editar préstamo — rejected once the loan has payments. */
  update(id: string, terms: LoanTermsInput): Promise<Loan>;
  archive(id: string): Promise<Loan>;
  restore(id: string): Promise<Loan>;
}

/** What the Registrar cobro screen needs to build its options. */
export interface CollectContext {
  loanId: string;
  loanCode: string;
  customerId: string;
  customerName: string;
  customerAvatarKey: string | null;
  /** Base64 JPEG (no `data:` prefix), or null when the customer has none. */
  customerPhoto: string | null;
  business: string | null;
  /**
   * What "Cobrar cuota" charges: for plain Tradicional, what's left of the
   * current cuota after principal already carried into it; for Tradicional
   * Plus, the full cuota; capped at the remaining balance.
   */
  cuotaCents: number;
  /** Each cuota's amount (the last absorbs rounding); [] for crédito abierto. */
  scheduleCents: number[];
  /** Principal paid so far (mora and penalties excluded); 0 for crédito abierto. */
  principalPaidCents: number;
  currentInstallmentNumber: number;
  /** Total cuotas on the loan's schedule — 0 for crédito abierto (no fixed term). */
  installmentsTotal: number;
  moraCents: number;
  moraDays: number;
  remainingInstallments: number;
  remainingBalanceCents: number;
  /** Set instead when this is a crédito abierto loan; `null` for a term loan. */
  openCredit: OpenCreditView | null;
  /** Set for a Tradicional Plus loan; `null` otherwise. */
  tradicionalPlus: TradicionalPlusView | null;
}

export interface ReceiptLine {
  label: string;
  amountCents: number;
}

export interface CollectInput {
  loanId: string;
  amountCents: number;
  method: PaymentMethod;
  /** Mora-first split, as previewed on screen. */
  moraCents: number;
  lines: ReceiptLine[];
  /**
   * Tradicional Plus only: how many penalties this cobro pays. With N owed
   * (N >= 1): 1..N. With none owed: exactly 1, only when the cuota is due.
   * Omitted for a cuota alone. `collectPayment` re-checks it against the
   * loan's own state.
   */
  penaltyCount?: number;
  /**
   * Tradicional Plus only ("Penalidades + cuota"): adds the next cuota to the
   * same cobro. Requires `penaltyCount` === N >= 1. `amountCents` must be
   * `penaltyCount * penaltyCents + nextCuotaCents`.
   */
  withCuota?: boolean;
  /**
   * Crédito abierto only ("Solo abono"): the whole amount goes to capital,
   * not to the running cycle's interest. `collectPayment` re-checks that the
   * client owes no interest.
   */
  capitalOnly?: boolean;
}

export interface PaymentReceipt {
  paymentId: string;
  receiptNumber: string;
  paidAt: Date;
  totalCents: number;
  method: PaymentMethod;
  customerName: string;
  lines: ReceiptLine[];
  /** The loan's start date — "Fecha Inicio"/"Inicio" (term) or "Fecha
   * Inicia"/"Inicia" (crédito abierto) on the two receipt surfaces. `null`
   * when the loan row couldn't be resolved, so the row is dropped rather than
   * filled with a substituted date — see the `collect-payment` spec. */
  loanStartDate: Date | null;
  /** The loan's end date (last scheduled cuota's due date). `null` for a
   * crédito abierto loan, which has no fixed term — rendered as
   * "Crédito abierto" instead of a date. */
  loanEndDate: Date | null;
  /** Whether this is a crédito abierto loan — picks the start-date label
   * and the "Crédito abierto" end-date wording on both receipt surfaces. */
  isOpenCredit: boolean;
  /** "Después de este pago" rows — crédito abierto only (capital pendiente,
   * intereses sumados, próximo interés); empty for a term loan. */
  balanceAfter: ReceiptLine[];
}

export interface PaymentRepo {
  listByLoan(loanId: string): Promise<Payment[]>;
  create(input: CreatePaymentInput): Promise<Payment>;
  getCollectContext(loanId: string): Promise<CollectContext | null>;
  /** Records the cobro (mora and cuota as separate rows) and returns the receipt. */
  collect(input: CollectInput): Promise<PaymentReceipt>;
  /** Every payment (any loan, any method) since the last caja close — feeds Cuadre General. */
  listSinceLastClose(): Promise<Payment[]>;
  /** Reconstructs the receipt for a past payment, for Histórico de Pagos' "Ver recibo". */
  getReceipt(paymentId: string): Promise<PaymentReceipt | null>;
}

export interface CashCloseRepo {
  /** The system-computed total (any payment method) since the last close. */
  getSummary(): Promise<CashSummary>;
  /** Rejects unless `verifiedCents` matches the current summary's total. */
  close(verifiedCents: number): Promise<CashClose>;
}

export interface SyncStatus {
  connected: boolean;
  sheetId: string | null;
  lastPushedAt: Date | null;
  lastPulledAt: Date | null;
  pendingCount: number;
  /** Mutations that exhausted their retry cap — need the lender's attention. */
  stuckCount: number;
  /** Sheet deletions waiting for the owner's Aplicar / Restaurar; null when none. */
  heldDeletions: DeletionCounts | null;
  /** Rows the last pull couldn't read — their tabs were skipped until fixed. */
  syncProblems: TabProblem[];
  /**
   * This phone just moved an existing Pagos tab to the Tipo layout: tell the
   * lender to update Micobro on every other phone that shares the Sheet.
   */
  tipoNoticePending: boolean;
}

export interface SyncRepo {
  getStatus(): Promise<SyncStatus>;
  /** Runs the native Google sign-in and returns the resulting status. */
  connect(): Promise<SyncStatus>;
  disconnect(): Promise<void>;
  /** Push only — used by the silent on-mutation/on-reconnect auto-triggers. */
  pushNow(): Promise<PushResult>;
  /** Backup, push, then pull, as one unit — the manual "Sincronizar" action and the guarded app-open auto-sync both call this. */
  syncNow(): Promise<{ push: PushResult; pull: PullResult }>;
  /** The owner's answer to held Sheet deletions: apply them, or put the rows back in the Sheet. */
  resolveHeldDeletions(
    choice: "apply" | "restore"
  ): Promise<{ push: PushResult; pull: PullResult }>;
  /** Pre-sync backups on the device, newest first. */
  listBackups(): Promise<Backup[]>;
  /** Replaces local data with a backup's; needs the PIN. */
  restoreBackup(name: string, pin: string): Promise<RestoreBackupResult>;
  /** The lender tapped "Entendido" on the Tipo notice. */
  acknowledgeTipoNotice(): Promise<void>;
}

export interface ProfileRepo {
  /** Null only when the lender hasn't completed "Editar perfil" yet. */
  get(): Promise<Profile | null>;
  /** Creates or replaces the single profile row (see `lib/profile/setProfile.ts`). */
  set(input: SetProfileInput): Promise<Profile>;
}

export type RouteVisitStatus = "pending" | "overdue" | "done" | "promise";

/**
 * One stop on today's collection route. Labels ("3 días atraso",
 * "Cobrado · 9:14 AM") are computed in the UI from these structured fields.
 */
export interface RouteVisit {
  id: string;
  customerId: string;
  name: string;
  business: string | null;
  address: string;
  avatarKey: string | null;
  /** Base64 JPEG (no `data:` prefix), or null when the customer has none. */
  photo: string | null;
  /** What to collect; on a done visit, the amount of its last cobro today. */
  amountCents: number;
  hasMora: boolean;
  status: RouteVisitStatus;
  overdueDays?: number;
  /**
   * Whole days from the start of the loan's end date
   * (`loanEndDate(loan, paymentsBeforeToday)`, the receipt's "Vencimiento")
   * to the start of today. Present only when that end date is before today
   * (so always >= 1), whatever the visit's status; absent for open credit
   * (no end date) and when the end date is today or later.
   */
  daysPastEnd?: number;
  paidAt?: Date;
  promiseNote?: string;
  installmentLabel?: string;
}

/**
 * A customer whose next unpaid installment isn't due yet (excluded from
 * `RouteDay.visits`, which only covers today's actionable route). Powers
 * the Hoy screen's "Próximas visitas" card as a fallback when nothing is
 * due today or overdue, so the card isn't just an empty state.
 */
export interface UpcomingCustomer {
  customerId: string;
  name: string;
  avatarKey: string | null;
  /** Base64 JPEG (no `data:` prefix), or null when the customer has none. */
  photo: string | null;
  address: string;
  business: string | null;
  nextDueDate: Date;
  amountCents: number;
}

export interface RouteDay {
  date: Date;
  goalCents: number;
  collectedCents: number;
  clientCount: number;
  pendingCount: number;
  visits: RouteVisit[];
  /** Sorted soonest-due-first; one entry per customer. See `UpcomingCustomer`. */
  upcomingCustomers: UpcomingCustomer[];
}

/**
 * Today's collection route. The real implementation composes it from the
 * customers/loans/payments tables (`lib/route/composeRouteDay.ts`): one
 * visit per active loan with an installment due today or overdue, ordered
 * oldest-due-first; the mock seeds the design dataset.
 */
export interface RouteRepo {
  getToday(): Promise<RouteDay>;
}

export interface VisitRepo {
  record(input: CreateVisitInput): Promise<Visit>;
}

/** What the feedback-recording flow hands off to be filed. */
export interface FeedbackSubmission {
  videoUri: string;
  title: string;
}

/**
 * Files a recorded feedback video. Both the mock and real implementations
 * are a no-op stub until a per-lender GitHub auth approach is chosen — see
 * the `feedback-report` capability's design notes. No shared secret ships
 * in the app.
 */
export interface FeedbackRepo {
  submit(input: FeedbackSubmission): Promise<{ ok: true }>;
}

/** The lender's own position: lent, to collect, late, by type, month outlook. */
export interface ReportsRepo {
  getPosition(): Promise<OwnerPosition>;
}

/**
 * The lender's data on this phone as a whole. `eraseDeviceData` needs the
 * current PIN and resolves false (erasing nothing) when it's wrong.
 */
export interface AccountRepo {
  eraseDeviceData(pin: string): Promise<boolean>;
}

export interface Repos {
  customers: CustomerRepo;
  loans: LoanRepo;
  payments: PaymentRepo;
  sync: SyncRepo;
  profile: ProfileRepo;
  route: RouteRepo;
  visits: VisitRepo;
  feedback: FeedbackRepo;
  cashClose: CashCloseRepo;
  reports: ReportsRepo;
  account: AccountRepo;
}
