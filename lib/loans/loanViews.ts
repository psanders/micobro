/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 *
 * Pure builders shared by the mock and real repos: given a loan, its
 * payments, and (optionally) accrued mora, derive the schedule and the
 * detail/summary views the collection screens render. Mora and penalty
 * rows (`tipo` "mora" / "penalidad") never count toward principal. The
 * cuota is interest-inclusive (flat add-on, see `./loanMath`) and the
 * balance is against the full principal-plus-interest repay amount, not
 * bare principal.
 */
import { methodLabels } from "../payments/labels";
import { formatShortDate } from "../utils/dates";
import { formatCurrency } from "../utils/money";
import {
  coverageByPaymentId,
  coverageLabel,
  coverageLines,
  currentCuotaRemainingCents,
  mergeCoverages,
  scheduleCents
} from "./cuotaCoverage";
import type { CuotaCoverage } from "./cuotaCoverage";
import { cuotaCents, lastCuotaCents, totalInterestCents, totalRepayCents } from "./loanMath";
import { effectiveLoanType, isArchivedLoan } from "./loan.schema";
import type { Loan, LoanFrequency } from "./loan.schema";
import type { Customer } from "../customers/customer.schema";
import type { Payment } from "../payments/payment.schema";
import { openCreditReceiptBreakdown, openCreditState } from "./openCredit";
import { addFrequencyInterval } from "./frequency";
import { isMoraPayment, isPenaltyPayment, isPrincipalPayment } from "../payments/paymentNotes";
import {
  penaltyLabel,
  tradicionalPlusDueDates,
  tradicionalPlusReceipt,
  tradicionalPlusState,
  tradicionalPlusView
} from "./tradicionalPlus";
// Re-exported so existing imports from loanViews keep working.
export { addFrequencyInterval } from "./frequency";
import type { OpenCreditCycle, OpenCreditState } from "./openCredit";
import type {
  ArchivedLoanSummary,
  CustomerLoanSummary,
  DueTodayLine,
  LoanDetailView,
  LoanScheduleItem,
  PaymentHistoryEntry,
  PaymentHistoryView,
  PaymentReceipt,
  ReceiptLine
} from "../repo/types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** "loan-3" → "L-00003"; UUIDs hash to a stable 5-digit code. */
export function loanCode(id: string): string {
  const digits = id.replace(/\D/g, "").slice(-5);
  if (digits) return `L-${digits.padStart(5, "0")}`;
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 100000;
  return `L-${String(hash).padStart(5, "0")}`;
}

/**
 * "Cuota 1/42" — the current installment against the loan's total cuota
 * count, shared by the digital receipt (`ReceiptView`) and the printed
 * thermal receipt (`lib/printer.ts`), which both render whatever label
 * `CollectPaymentScreen` puts in the receipt line — see issue #64.
 */
export function cuotaLabel(currentInstallmentNumber: number, installmentsTotal: number): string {
  return `Cuota ${currentInstallmentNumber}/${installmentsTotal}`;
}

/**
 * True when a monthly loan's chosen "primer pago" date lands on a
 * day-of-month (29–31) that doesn't exist in the *preceding* month — the
 * scenario in issue #112, where `startDate` (derived by going back one
 * interval) gets silently clamped and the first cuota ends up 1–3 days
 * earlier than the date the lender picked. `date.getDate()` is compared
 * against the preceding month's actual length (`new Date(y, m, 0)` is the
 * last day of the month before `m`).
 *
 * A real fix needs a persisted anchor day, independent of `startDate`
 * (tracked in #112) — this only flags the picks it affects so the lender
 * isn't surprised, rather than changing any date math.
 */
export function monthlyAnchorAtRisk(date: Date): boolean {
  const daysInPrecedingMonth = new Date(date.getFullYear(), date.getMonth(), 0).getDate();
  return date.getDate() > daysInPrecedingMonth;
}

/**
 * `date` shifted forward by `count` non-Sunday calendar days: Sundays are
 * walked over (never counted, never returned) so the result always lands
 * on a Monday–Saturday. Used for daily loans with `skipSundays` on, where
 * a naive `addFrequencyInterval` could land a cuota on a Sunday.
 */
export function addNonSundayDays(date: Date, count: number): Date {
  let result = new Date(date);
  let remaining = count;
  while (remaining > 0) {
    result = new Date(result.getTime() + DAY_MS);
    if (result.getDay() !== 0) {
      remaining -= 1;
    }
  }
  return result;
}

export function installmentDueDate(loan: Loan, number: number): Date {
  if (loan.frequency === "daily" && loan.skipSundays) {
    return addNonSundayDays(new Date(loan.startDate), number);
  }
  return addFrequencyInterval(new Date(loan.startDate), loan.frequency, number);
}

/**
 * The loan's end date — the last scheduled cuota's due date, same as
 * `buildLoanDetailView`'s `endDate`. `null` for a crédito abierto loan,
 * which has no fixed term (empty schedule) — shared by `buildPaymentReceipt`
 * and `collectPayment`/the mock repo's `collect`, both of which need it
 * without building the whole schedule. A Tradicional Plus loan's end date
 * moves with every penalty, so it needs the loan's `payments`.
 */
/**
 * Whether the loan's payments cover it: a closed crédito abierto, or a term
 * loan (Tradicional or Plus) with no balance left. Mora and penalties don't
 * pay the balance, so they never count. The same rule Préstamo Detalle uses
 * to offer archiving without "Crear préstamo corregido"; decides `paid` vs
 * `cancelled` when a loan is archived.
 */
export function isLoanPaidOff(loan: Loan, payments: Payment[], today = new Date()): boolean {
  if (effectiveLoanType(loan) === "open_credit") {
    return openCreditState(loan, payments, today).isClosed;
  }
  const view = buildLoanDetailView({
    loan,
    customerName: "",
    business: null,
    payments,
    moraCents: 0,
    moraDays: 0,
    today
  });
  return view.balanceCents === 0;
}

export function loanEndDate(loan: Loan, payments: Payment[] = []): Date | null {
  const type = effectiveLoanType(loan);
  if (type === "open_credit" || loan.termCount <= 0) return null;
  if (type === "term_plus") return tradicionalPlusState(loan, payments).endDate;
  return installmentDueDate(loan, loan.termCount);
}

/**
 * Healthy per-frequency default for the first payment date, used by the
 * new-loan form: daily → mañana, weekly → en 1 semana, biweekly → en 1
 * quincena, monthly → en 1 mes. This is exactly `installmentDueDate(loan, 1)`
 * for a loan whose `startDate` is `from` — i.e. the disbursement-day
 * default the lender gets when they don't override it.
 */
export function defaultFirstPaymentDate(frequency: LoanFrequency, from: Date = new Date()): Date {
  return addFrequencyInterval(from, frequency, 1);
}

/**
 * `defaultFirstPaymentDate`, except for a skip-Sundays daily loan, where the
 * floor itself must be a non-Sunday day so it agrees with
 * `installmentDueDate(loan, 1)` (which walks the schedule the same way).
 * Used by the new-loan form as both the "primer pago" calendar's minimum
 * selectable date and the value it resets to on a frequency change.
 */
export function healthyFirstPaymentFloor(
  frequency: LoanFrequency,
  skipSundays: boolean,
  from: Date = new Date()
): Date {
  return frequency === "daily" && skipSundays
    ? addNonSundayDays(from, 1)
    : defaultFirstPaymentDate(frequency, from);
}

export function principalPaidCents(payments: Payment[]): number {
  return payments.filter(isPrincipalPayment).reduce((sum, p) => sum + p.amountCents, 0);
}

export interface LoanViewInput {
  loan: Loan;
  customerName: string;
  business: string | null;
  payments: Payment[];
  moraCents?: number;
  moraDays?: number;
  today?: Date;
}

export function buildLoanDetailView({
  loan,
  customerName,
  business,
  payments,
  moraCents = 0,
  moraDays = 0,
  today = new Date()
}: LoanViewInput): LoanDetailView {
  // Tradicional Plus: penalties move the due dates and replace mora.
  const plus =
    effectiveLoanType(loan) === "term_plus" ? tradicionalPlusState(loan, payments, today) : null;
  const plusDueDates = plus ? tradicionalPlusDueDates(loan, payments) : null;
  if (plus) {
    moraCents = 0;
    moraDays = 0;
  }
  const cuota = cuotaCents(loan.principalCents, loan.interestRateBps, loan.termCount);
  const lastCuota = lastCuotaCents(loan.principalCents, loan.interestRateBps, loan.termCount);
  const repayCents = totalRepayCents(loan.principalCents, loan.interestRateBps);
  const paidCents = principalPaidCents(payments);
  const startOfToday = new Date(today);
  startOfToday.setHours(0, 0, 0, 0);

  const schedule: LoanScheduleItem[] = [];
  /** Each cuota's bare amount, without the mora `schedule` adds to a late one. */
  const cuotas: number[] = [];
  let cumulative = 0;
  let moraAttached = false;
  for (let number = 1; number <= loan.termCount; number++) {
    // The last cuota absorbs the rounding remainder (see `lastCuotaCents`).
    const amountCents = number === loan.termCount ? lastCuota : cuota;
    cuotas.push(amountCents);
    cumulative += amountCents;
    const dueDate = plusDueDates ? plusDueDates[number - 1]! : installmentDueDate(loan, number);
    const status: LoanScheduleItem["status"] =
      paidCents >= cumulative ? "paid" : dueDate < startOfToday ? "overdue" : "upcoming";
    const withMora = status === "overdue" && !moraAttached && moraCents > 0;
    if (withMora) moraAttached = true;
    schedule.push({
      number,
      dueDate,
      amountCents: withMora ? amountCents + moraCents : amountCents,
      status
    });
  }

  const firstUnpaid = schedule.find((item) => item.status !== "paid") ?? null;
  // What's owed now: every late cuota plus the one falling due today, which
  // isn't late yet but is owed all the same.
  const startOfTomorrow = new Date(startOfToday);
  startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);
  const owedNow = schedule.filter(
    (item) => item.status !== "paid" && item.dueDate < startOfTomorrow
  );

  const dueTodayLines: DueTodayLine[] = [];
  // Owed penalties come before any cuota, so they're the whole amount due.
  if (plus && plus.owedPenalties > 0) {
    dueTodayLines.push({
      kind: "penalty",
      penaltyCount: plus.owedPenalties,
      amountCents: plus.owedCents
    });
  }
  // A cuota paid in part asks only for the rest, the same figure the collect
  // screen offers. Tradicional Plus always collects the full cuota.
  const cuotaLine = (item: LoanScheduleItem): DueTodayLine => ({
    kind: "installment",
    installmentNumber: item.number,
    dueDate: item.dueDate,
    amountCents:
      item.number === firstUnpaid?.number && !plus
        ? currentCuotaRemainingCents(cuotas, paidCents, Math.max(0, repayCents - paidCents))
        : cuotas[item.number - 1]!
  });
  for (const item of dueTodayLines.length > 0 ? [] : owedNow) {
    dueTodayLines.push(cuotaLine(item));
  }
  if (moraCents > 0) {
    dueTodayLines.push({ kind: "mora", moraDays, amountCents: moraCents });
  }
  // Tradicional Plus: a cuota is due only on or after its date, so before it
  // nothing is owed today ("Nada pendiente hoy"). Other types keep showing
  // the next cuota.
  const plusNotDue = plus !== null && !plus.canCollectCuota && plus.owedPenalties === 0;
  if (dueTodayLines.length === 0 && firstUnpaid && !plusNotDue) {
    dueTodayLines.push(cuotaLine(firstUnpaid));
  }

  return {
    id: loan.id,
    code: loanCode(loan.id),
    customerId: loan.customerId,
    customerName,
    business,
    frequency: loan.frequency,
    termCount: loan.termCount,
    startDate: loan.startDate,
    endDate: schedule.length > 0 ? schedule[schedule.length - 1]!.dueDate : null,
    principalCents: loan.principalCents,
    totalInterestCents: totalInterestCents(loan.principalCents, loan.interestRateBps),
    totalRepayCents: repayCents,
    balanceCents: Math.max(0, repayCents - paidCents),
    paidCents,
    installmentsPaid: schedule.filter((item) => item.status === "paid").length,
    installmentsTotal: loan.termCount,
    nextDueDate: firstUnpaid?.dueDate ?? null,
    moraCents,
    moraDays,
    dueTodayCents: dueTodayLines.reduce((sum, line) => sum + line.amountCents, 0),
    dueTodayLines,
    schedule,
    status: loan.status,
    paymentCount: payments.length,
    collectedCents: payments.reduce((sum, payment) => sum + payment.amountCents, 0),
    archivedAt: isArchivedLoan(loan) ? loan.updatedAt : null,
    // Callers building an open-credit view override this after the fact
    // (buildLoanDetailView's cuota/schedule math is term-only) — see
    // getLoanDetailView.ts / repo/mock/index.ts's viewOf.
    openCredit: null,
    tradicionalPlus: plus ? tradicionalPlusView(plus) : null
  };
}

/** A cobro's rows share one loan and one `paidAt` instant. */
function cobroKey(payment: Payment): string {
  return `${payment.loanId}|${payment.paidAt.getTime()}`;
}

/**
 * Receipt number for every payment row, assigned by creation order across
 * the whole `payments` table. A cobro containing a penalty row takes ONE
 * number for all its rows; every other row takes its own, as it always has
 * (so a mora + cuota cobro still uses two and reprints the lower one, and no
 * released receipt changes number). `collectPayment` mints the live number
 * with this same function, so the live receipt always equals the reprint.
 */
export function buildReceiptNumberIndex(allPayments: Payment[]): Map<string, string> {
  const byCreatedAt = [...allPayments].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );
  const penaltyCobros = new Set(byCreatedAt.filter(isPenaltyPayment).map(cobroKey));
  const numberOfCobro = new Map<string, string>();
  const index = new Map<string, string>();
  let next = 0;
  for (const payment of byCreatedAt) {
    const key = cobroKey(payment);
    const shared = penaltyCobros.has(key) ? numberOfCobro.get(key) : undefined;
    if (shared) {
      index.set(payment.id, shared);
      continue;
    }
    next += 1;
    const number = `R-${String(next).padStart(5, "0")}`;
    if (penaltyCobros.has(key)) numberOfCobro.set(key, number);
    index.set(payment.id, number);
  }
  return index;
}

/**
 * One cobro (`collectPayment.ts`) can write up to two payment rows — a mora
 * row and an installment row — sharing one `loanId` and one `paidAt`
 * instant. Both should read as the same receipt: this returns the
 * canonical (lower, i.e. earliest-written) receipt number for every row in
 * `loanPayments`, keyed by payment id, using the per-row numbers from
 * `buildReceiptNumberIndex`.
 */
export function canonicalReceiptNumbers(
  loanPayments: Payment[],
  receiptNumberIndex: Map<string, string>
): Map<string, string> {
  const byTimestamp = new Map<number, Payment[]>();
  for (const payment of loanPayments) {
    const key = payment.paidAt.getTime();
    const group = byTimestamp.get(key) ?? [];
    group.push(payment);
    byTimestamp.set(key, group);
  }
  const canonical = new Map<string, string>();
  for (const group of byTimestamp.values()) {
    const numbers = group.map((p) => receiptNumberIndex.get(p.id) ?? "");
    const lowest = numbers.reduce((a, b) => (a <= b ? a : b));
    for (const payment of group) canonical.set(payment.id, lowest);
  }
  return canonical;
}

/**
 * Histórico de Pagos for one loan. `allPayments` is the whole payments
 * table (not just this loan's) because receipt numbers are assigned by
 * creation order across every loan (see `buildReceiptNumberIndex`). Each
 * principal row is titled by the cuotas it covered (`coverageLabel`, issue
 * #204), so "Cuotas pagadas" matches the loan detail.
 */
export function buildPaymentHistoryView(loan: Loan, allPayments: Payment[]): PaymentHistoryView {
  const receiptNumberIndex = buildReceiptNumberIndex(allPayments);

  const loanPayments = allPayments.filter((p) => p.loanId === loan.id);
  const receiptNumberOf = canonicalReceiptNumbers(loanPayments, receiptNumberIndex);
  const coverage = coverageByPaymentId(loan, loanPayments);
  const schedule = scheduleCents(loan);
  const chronological = [...loanPayments].sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());

  let moraPaidCents = 0;
  let installmentsPaid = 0;
  const entries: PaymentHistoryEntry[] = [];
  for (const payment of chronological) {
    const method = methodLabels[payment.method ?? "cash"];
    const receipt = `Recibo #${receiptNumberOf.get(payment.id)}`;
    if (isPenaltyPayment(payment)) {
      entries.push({
        id: payment.id,
        date: payment.paidAt,
        label: penaltyLabel(1),
        subLabel: `Corre el plan una quincena · ${method} · ${receipt}`,
        amountCents: payment.amountCents
      });
      continue;
    }
    if (isMoraPayment(payment)) {
      moraPaidCents += payment.amountCents;
      entries.push({
        id: payment.id,
        date: payment.paidAt,
        label: "Pago de mora",
        subLabel: `${method} · ${receipt}`,
        amountCents: payment.amountCents
      });
      continue;
    }
    const c = coverage.get(payment.id) ?? { segments: [], excessCents: 0 };
    installmentsPaid += c.segments.filter((s) => s.completes).length;
    entries.push({
      id: payment.id,
      date: payment.paidAt,
      label: coverageLabel(c),
      subLabel: `${coveragePaidSummary(c, schedule)} · ${method} · ${receipt}${
        isSingleFullCuota(c, schedule) ? " · sin mora" : ""
      }`,
      amountCents: payment.amountCents
    });
  }
  entries.reverse();

  return {
    totalCollectedCents: loanPayments.reduce((sum, p) => sum + p.amountCents, 0),
    installmentsPaid,
    installmentsTotal: loan.termCount,
    moraPaidCents,
    lastPaymentAt: chronological.length ? chronological[chronological.length - 1]!.paidAt : null,
    entries
  };
}

/** One whole cuota and nothing else: the row keeps today's "Pago completo · … · sin mora". */
function isSingleFullCuota(c: CuotaCoverage, schedule: number[]): boolean {
  const seg = c.segments[0];
  return (
    c.segments.length === 1 &&
    c.excessCents === 0 &&
    seg !== undefined &&
    seg.completes &&
    seg.amountCents === schedule[seg.number - 1]
  );
}

/** The Histórico second line's "what it paid" part (issue #204, "Histórico rows"). */
function coveragePaidSummary(c: CuotaCoverage, schedule: number[]): string {
  const completed = c.segments.filter((s) => s.completes).length;
  const partial = c.segments.find((s) => !s.completes);
  if (completed === 0) return partial ? "Abono parcial" : "Pago adicional";
  if (isSingleFullCuota(c, schedule)) return "Pago completo";
  const cuotas = completed === 1 ? "1 cuota" : `${completed} cuotas`;
  if (c.excessCents > 0) return `${cuotas} + ${formatCurrency(c.excessCents)} adicional`;
  if (partial) return `${cuotas} + ${formatCurrency(partial.amountCents)}`;
  return completed === 1 ? "Completa la cuota" : cuotas;
}

/**
 * A term cobro's receipt lines: the penalty line first (Tradicional Plus),
 * then mora, then the cuotas its principal covered (`coverageLines`: "Cuota
 * N/Total", "Abono a cuota N/Total", "Abono adicional"). Shared by the
 * reprint (`buildPaymentReceipt`) and the live receipt (`collectPayment`),
 * so both print the same lines.
 */
export function cobroReceiptLines(
  loan: Loan,
  cobroPayments: Payment[],
  coverage: Map<string, CuotaCoverage>,
  penaltyLine: ReceiptLine | null
): ReceiptLine[] {
  // Same order `coverageByPaymentId` lays them on the schedule.
  const principalRows = cobroPayments
    .filter(isPrincipalPayment)
    .sort(
      (a, b) =>
        a.paidAt.getTime() - b.paidAt.getTime() ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  const merged = mergeCoverages(
    principalRows.map((p) => coverage.get(p.id)).filter((c): c is CuotaCoverage => c !== undefined)
  );
  return [
    ...(penaltyLine ? [penaltyLine] : []),
    ...cobroPayments
      .filter(isMoraPayment)
      .map((p) => ({ label: "Mora (prioridad)", amountCents: p.amountCents })),
    ...(principalRows.length > 0 ? coverageLines(merged, loan.termCount) : [])
  ];
}

/**
 * Reconstructs the receipt for a past cobro — the same shape
 * `collectPayment.ts` returns right after collecting, rebuilt from the
 * stored rows for the Histórico de Pagos "Ver recibo" screen. `paymentId`
 * may be either sibling row of a combined mora+installment cobro (see
 * `canonicalReceiptNumbers`); both resolve to the same receipt, combining
 * both amounts into separate lines. Returns `null` if `paymentId` doesn't
 * belong to `loan`.
 */
export function buildPaymentReceipt(
  paymentId: string,
  loan: Loan,
  customer: Customer,
  allPayments: Payment[]
): PaymentReceipt | null {
  const target = allPayments.find((p) => p.id === paymentId && p.loanId === loan.id);
  if (!target) return null;

  const loanPayments = allPayments.filter((p) => p.loanId === loan.id);
  const siblings = loanPayments.filter((p) => p.paidAt.getTime() === target.paidAt.getTime());

  const receiptNumberIndex = buildReceiptNumberIndex(allPayments);
  const canonicalNumbers = canonicalReceiptNumbers(loanPayments, receiptNumberIndex);
  const coverage = coverageByPaymentId(loan, loanPayments);

  const openCredit =
    effectiveLoanType(loan) === "open_credit"
      ? openCreditReceiptBreakdown(loan, loanPayments, target.id, formatShortDate)
      : null;

  const plus =
    effectiveLoanType(loan) === "term_plus"
      ? tradicionalPlusReceipt(loan, loanPayments, siblings, formatShortDate)
      : null;

  const lines: ReceiptLine[] = openCredit
    ? openCredit.lines
    : cobroReceiptLines(loan, siblings, coverage, plus?.penaltyLine ?? null);

  return {
    paymentId: target.id,
    receiptNumber: canonicalNumbers.get(target.id) ?? "",
    paidAt: target.paidAt,
    totalCents: siblings.reduce((sum, p) => sum + p.amountCents, 0),
    method: target.method ?? "cash",
    customerName: customer.name,
    lines,
    loanStartDate: loan.startDate,
    loanEndDate: plus ? plus.endDate : loanEndDate(loan),
    isOpenCredit: openCredit !== null,
    balanceAfter: openCredit?.balanceAfter ?? []
  };
}

/**
 * Which cycle (1-based `OpenCreditCycle.index`) a payment falls in, by the
 * same `[start, end]` calendar-day window `openCreditState` matches
 * internally (cycle 1 also owns the disbursement day itself — see
 * `lib/loans/openCredit.ts`). Shared by `getCustomerDetail.ts` and the mock
 * repo's `getDetail` for the "Pago ciclo N" activity label; `cycles` should
 * already be the loan's own `openCreditState(...).cycles`. Falls back to
 * the last cycle for a payment that (in principle) shouldn't land outside
 * every replayed window.
 */
export function cycleIndexForPayment(cycles: OpenCreditCycle[], payment: Payment): number {
  const day = startOfDayMs(payment.paidAt);
  for (const cycle of cycles) {
    const startDay = startOfDayMs(cycle.start);
    const dueDay = startOfDayMs(cycle.end);
    const ownsDay = (cycle.index === 1 ? day >= startDay : day > startDay) && day <= dueDay;
    if (ownsDay) return cycle.index;
  }
  return cycles[cycles.length - 1]?.index ?? 1;
}

/** A crédito abierto payment in the customer's activity: "Abono" or "Pago ciclo N". */
export function openCreditActivityLabel(cycles: OpenCreditCycle[], payment: Payment): string {
  const what =
    payment.appliedTo === "capital"
      ? "Abono"
      : `Pago ciclo ${cycleIndexForPayment(cycles, payment)}`;
  return `${what} · ${formatCurrency(payment.amountCents)}`;
}

function startOfDayMs(date: Date): number {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Ratio of capital repaid, clamped to `[0, 1]`. Callers pass the principal
 * balance (capital only, see `openCreditState`), which never exceeds the
 * principal; the clamp and the zero-principal guard still keep it from
 * ever reading negative or NaN.
 */
function capitalPaidRatio(principalCents: number, balanceCents: number): number {
  if (principalCents <= 0) return 0;
  const raw = 1 - balanceCents / principalCents;
  return Math.min(1, Math.max(0, raw));
}

/**
 * The Cliente Detalle loan-card summary. For a term loan, `installmentsPaid`/
 * `installmentsTotal` drive the "Cuota N de Total" vocabulary as before. For
 * an open-credit loan — signaled by passing its `openCredit` state (from
 * `openCreditState`, see `lib/loans/openCredit.ts`) — the term-only cuota
 * fields are meaningless and left at 0; `nextDueDate`/`nextAmountCents`
 * instead carry the next cycle's due date/interest, and `openCredit` carries
 * the rate and capital-paid ratio the card renders instead of a cuota count.
 */
export function buildCustomerLoanSummary(
  view: LoanDetailView,
  loan: Loan,
  openCredit?: OpenCreditState
): CustomerLoanSummary {
  if (openCredit) {
    return {
      loanId: view.id,
      code: view.code,
      principalCents: loan.principalCents,
      frequency: loan.frequency,
      installmentsPaid: 0,
      installmentsTotal: 0,
      nextDueDate: openCredit.nextDueDate,
      nextAmountCents: openCredit.interestDueCents,
      openCredit: {
        interestRateBps: loan.interestRateBps,
        balanceCents: openCredit.balanceCents,
        // Real capital, not the balance: intereses sumados never make the
        // repaid percentage go backwards.
        capitalPaidRatio: capitalPaidRatio(loan.principalCents, openCredit.principalBalanceCents)
      }
    };
  }

  // A Tradicional Plus loan owing penalties has only a "penalty" line — still something due.
  const nextLine = view.dueTodayLines.find(
    (line) => line.kind === "installment" || line.kind === "penalty"
  );
  // Tradicional Plus with nothing due today: the card still names the next cuota's amount.
  const plusNext = !nextLine && view.tradicionalPlus ? view.tradicionalPlus.nextCuotaCents : 0;
  return {
    loanId: view.id,
    code: view.code,
    principalCents: loan.principalCents,
    frequency: loan.frequency,
    installmentsPaid: view.installmentsPaid,
    installmentsTotal: view.installmentsTotal,
    nextDueDate: view.nextDueDate,
    nextAmountCents: nextLine ? view.dueTodayCents : plusNext,
    openCredit: null
  };
}

/** Cliente Detalle's ARCHIVADOS row: what was lent and what it collected before it was archived. */
export function buildArchivedLoanSummary(loan: Loan, payments: Payment[]): ArchivedLoanSummary {
  return {
    loanId: loan.id,
    code: loanCode(loan.id),
    principalCents: loan.principalCents,
    frequency: loan.frequency,
    paymentCount: payments.length,
    collectedCents: payments.reduce((sum, payment) => sum + payment.amountCents, 0),
    archivedAt: loan.updatedAt
  };
}

/** The amount on a crédito abierto's HISTORIAL DE CICLOS row. */
export function openCreditCycleAmountLabel(cycle: OpenCreditCycle): string {
  if (cycle.status === "pending") {
    // Only what was collected: naming the interest beside the abono read as
    // if it had been paid too, when it's still owed.
    return cycle.capitalPaidCents > 0
      ? `Cap: ${formatCurrency(cycle.capitalPaidCents)}`
      : `Int: ${formatCurrency(cycle.interestDueCents)}`;
  }
  if (cycle.status === "skipped") {
    // Say where the money went: it became intereses sumados, not capital.
    const added = `${formatCurrency(cycle.capitalizedCents)} se sumó al saldo`;
    return cycle.capitalPaidCents > 0
      ? `${added} · Abono ${formatCurrency(cycle.capitalPaidCents)}`
      : added;
  }
  return formatCurrency(cycle.paidCents);
}
