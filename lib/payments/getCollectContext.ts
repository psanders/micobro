/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 */
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import { withErrorHandlingAndValidation } from "../utils/withErrorHandlingAndValidation";
import { customers, loans, payments } from "../db/schema";
import { buildLoanDetailView, loanCode } from "../loans/loanViews";
import { currentCuotaRemainingCents, scheduleCents } from "../loans/cuotaCoverage";
import { cuotaCents } from "../loans/loanMath";
import { computeLoanMora, loanMoraPolicy } from "../loans/mora";
import { effectiveLoanType } from "../loans/loan.schema";
import { openCreditState, openCreditGraceDays } from "../loans/openCredit";
import { readCustomerPhotos } from "../customers/readCustomerPhotos";
import type { Customer } from "../customers/customer.schema";
import type { Loan } from "../loans/loan.schema";
import type { Payment } from "./payment.schema";
import type { CollectContext, OpenCreditView } from "../repo/types";
import type { Database } from "../db/client";

export interface GetCollectContextDeps {
  db: Database;
}

const getCollectContextSchema = z.object({
  loanId: z.string().min(1, "El préstamo es obligatorio")
});

export type GetCollectContextInput = z.infer<typeof getCollectContextSchema>;

/**
 * What the Registrar cobro screen needs, over the real tables. Mora comes
 * from `computeLoanMora`; the cuota never exceeds the remaining balance
 * (mirrors mikro's `cuotaDue` guard).
 */
export function createGetCollectContext({ db }: GetCollectContextDeps) {
  const fn = async ({ loanId }: GetCollectContextInput): Promise<CollectContext | null> => {
    const loanRows = await db.select().from(loans).where(eq(loans.id, loanId));
    const loan = loanRows[0] as Loan | undefined;
    if (!loan) return null;

    const customerRows = await db.select().from(customers).where(eq(customers.id, loan.customerId));
    const customer = customerRows[0] as Customer | undefined;

    const loanPayments = (await db
      .select()
      .from(payments)
      .where(eq(payments.loanId, loanId))) as Payment[];

    const customerName = customer?.name ?? "Cliente";
    const customerPhoto = customer
      ? ((await readCustomerPhotos(db, [customer.id])).get(customer.id) ?? null)
      : null;

    if (effectiveLoanType(loan) === "open_credit") {
      const state = openCreditState(loan, loanPayments, new Date());
      const openCredit: OpenCreditView = {
        balanceCents: state.balanceCents,
        principalBalanceCents: state.principalBalanceCents,
        capitalizedInterestCents: state.capitalizedInterestCents,
        catchUpCents: state.catchUpCents,
        graceDays: openCreditGraceDays(loan),
        nextGraceEndDate: state.nextGraceEndDate,
        interestDueCents: state.interestDueCents,
        nextDueDate: state.nextDueDate,
        interestRateBps: loan.interestRateBps,
        frequency: loan.frequency,
        canPayCapital: state.canPayCapital,
        isClosed: state.isClosed,
        cycles: state.cycles
      };
      return {
        loanId: loan.id,
        loanCode: loanCode(loan.id),
        customerId: loan.customerId,
        customerName,
        customerAvatarKey: null,
        customerPhoto,
        business: null,
        // "Solo interés" is the default amount for an open-credit cobro.
        cuotaCents: state.interestDueCents,
        scheduleCents: [],
        principalPaidCents: 0,
        // Meaningless for open credit — no fixed installment schedule.
        currentInstallmentNumber: 0,
        installmentsTotal: 0,
        moraCents: 0,
        moraDays: 0,
        remainingInstallments: 0,
        remainingBalanceCents: state.balanceCents,
        openCredit,
        tradicionalPlus: null
      };
    }

    const { moraCents, moraDays } = computeLoanMora(
      loan,
      loanPayments,
      new Date(),
      loanMoraPolicy(loan)
    );

    const view = buildLoanDetailView({
      loan,
      customerName,
      business: null,
      payments: loanPayments,
      moraCents,
      moraDays
    });

    const cuota = cuotaCents(loan.principalCents, loan.interestRateBps, loan.termCount);
    const schedule = scheduleCents(loan);
    return {
      loanId: loan.id,
      loanCode: loanCode(loan.id),
      customerId: loan.customerId,
      customerName: view.customerName,
      customerAvatarKey: null,
      customerPhoto,
      business: null,
      // Plain Tradicional charges what's left of the current cuota, so a
      // round-up shows once (issue #204). Tradicional Plus keeps the full
      // cuota: collectPayment requires exactly `nextCuotaCents` there.
      cuotaCents: view.tradicionalPlus
        ? Math.min(cuota, view.balanceCents)
        : currentCuotaRemainingCents(schedule, view.paidCents, view.balanceCents),
      scheduleCents: schedule,
      principalPaidCents: view.paidCents,
      currentInstallmentNumber: Math.min(view.installmentsPaid + 1, view.installmentsTotal),
      installmentsTotal: view.installmentsTotal,
      moraCents,
      moraDays,
      remainingInstallments: view.installmentsTotal - view.installmentsPaid,
      remainingBalanceCents: view.balanceCents,
      openCredit: null,
      // Tradicional Plus: the screen offers only "Cobrar cuota" / "Cobrar
      // penalidad" from this (see resolveTradicionalPlusPayOptions).
      tradicionalPlus: view.tradicionalPlus
    };
  };

  return withErrorHandlingAndValidation(fn, getCollectContextSchema);
}
