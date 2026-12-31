/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 *
 * A single factory (rather than independent ones) so customers, loans,
 * payments, and mora share one set of in-memory structures — the detail
 * views cross-reference exactly like the real drizzle tables do, and a
 * collect() is immediately visible on the next getDetailView().
 */
import * as Crypto from "expo-crypto";
import { withErrorHandlingAndValidation } from "../../utils/withErrorHandlingAndValidation";
import {
  createCustomerSchema,
  updateCustomerSchema,
  type Customer
} from "../../customers/customer.schema";
import {
  createLoanSchema,
  updateLoanSchema,
  loanTermsFields,
  effectiveLoanType,
  ARCHIVED_LOAN_STATUS,
  isArchivedLoan,
  type Loan,
  type LoanWithCustomer,
  type LoanDetail
} from "../../loans/loan.schema";
import {
  openCreditState,
  openCreditReceiptBreakdown,
  openCreditGraceDays
} from "../../loans/openCredit";
import { createPaymentSchema, type Payment } from "../../payments/payment.schema";
import { setProfileSchema, type Profile } from "../../profile/profile.schema";
import {
  buildArchivedLoanSummary,
  buildCustomerLoanSummary,
  buildLoanDetailView,
  buildPaymentHistoryView,
  buildPaymentReceipt,
  openCreditActivityLabel,
  loanCode,
  loanEndDate,
  buildReceiptNumberIndex,
  canonicalReceiptNumbers,
  cobroReceiptLines,
  isLoanPaidOff
} from "../../loans/loanViews";
import {
  coverageByPaymentId,
  currentCuotaRemainingCents,
  scheduleCents
} from "../../loans/cuotaCoverage";
import { tradicionalPlusReceipt, tradicionalPlusState } from "../../loans/tradicionalPlus";
import { isMoraPayment, isPenaltyPayment } from "../../payments/paymentNotes";
import { cuotaCents, totalRepayCents } from "../../loans/loanMath";
import { formatCurrency } from "../../utils/money";
import { formatShortDate } from "../../utils/dates";
import { createVisitSchema, type Visit } from "../../visits/visit.schema";
import { visitDescription } from "../../visits/visitDescription";
import {
  customerFixtures,
  customerMetaFixtures,
  loanFixtures,
  moraFixtures,
  paymentFixtures,
  visitFixtures
} from "./fixtures";
import { routeDayFixture } from "./routeFixtures";
import { composePosition } from "../../reports/composePosition";
import { normalizeText } from "../../utils/text";
import { createMockSyncRepo } from "./syncRepo.mock";
import type { CashClose } from "../../cashClose/cashClose.schema";
import type { CustomerActivityItem, LoanDetailView, OpenCreditView, Repos } from "../types";

/**
 * Customer photos for the mock repos (customer id → base64 JPEG), kept at
 * module level so the mock views can read them.
 */
export const mockPhotos = new Map<string, string>();

/** Mirrors lib/customers/customerPhotoWrites.ts: undefined keeps, null removes. */
function setMockPhoto(customerId: string, photo: string | null | undefined): void {
  if (photo === undefined) return;
  if (photo === null) mockPhotos.delete(customerId);
  else mockPhotos.set(customerId, photo);
}

export function createMockRepos(): Repos {
  const customers: Customer[] = customerFixtures.map((c) => ({ ...c }));
  const loans: Loan[] = loanFixtures.map((l) => ({ ...l }));
  const payments: Payment[] = paymentFixtures.map((p) => ({ ...p }));
  const visitLog: Visit[] = visitFixtures.map((v) => ({ ...v }));
  const cashCloses: CashClose[] = [];
  const mora = new Map(Object.entries(moraFixtures).map(([id, m]) => [id, { ...m }]));

  function cashSummary() {
    const lastClose = cashCloses[cashCloses.length - 1];
    const periodStart = lastClose?.closedAt ?? null;
    const relevant = periodStart
      ? payments.filter((p) => p.paidAt.getTime() > periodStart.getTime())
      : payments;
    return { totalCents: relevant.reduce((sum, p) => sum + p.amountCents, 0), periodStart };
  }
  let profileState: Profile | null = {
    name: "Carlos",
    avatarKey: "male4",
    businessName: null,
    phone: null,
    photo: null
  };

  const metaOf = (customerId: string) => customerMetaFixtures[customerId] ?? null;
  const moraOf = (loanId: string) => mora.get(loanId) ?? { moraCents: 0, moraDays: 0 };
  const customerInMora = (customerId: string) =>
    loans.some((l) => l.customerId === customerId && moraOf(l.id).moraCents > 0);

  const viewOf = (loan: Loan): LoanDetailView => {
    const customer = customers.find((c) => c.id === loan.customerId);
    const customerName = customer?.name ?? "Cliente";
    const business = metaOf(loan.customerId)?.business ?? null;
    const loanPayments = payments.filter((p) => p.loanId === loan.id);

    if (effectiveLoanType(loan) === "open_credit") {
      const ocState = openCreditState(loan, loanPayments, new Date());
      const base = buildLoanDetailView({
        loan,
        customerName,
        business,
        payments: loanPayments,
        moraCents: 0,
        moraDays: 0
      });
      const openCredit: OpenCreditView = {
        balanceCents: ocState.balanceCents,
        principalBalanceCents: ocState.principalBalanceCents,
        capitalizedInterestCents: ocState.capitalizedInterestCents,
        catchUpCents: ocState.catchUpCents,
        graceDays: openCreditGraceDays(loan),
        nextGraceEndDate: ocState.nextGraceEndDate,
        interestDueCents: ocState.interestDueCents,
        nextDueDate: ocState.nextDueDate,
        interestRateBps: loan.interestRateBps,
        frequency: loan.frequency,
        canPayCapital: ocState.canPayCapital,
        isClosed: ocState.isClosed,
        cycles: ocState.cycles
      };
      return {
        ...base,
        balanceCents: ocState.balanceCents,
        nextDueDate: ocState.nextDueDate,
        moraCents: 0,
        moraDays: 0,
        openCredit
      };
    }

    const state = moraOf(loan.id);
    return {
      ...buildLoanDetailView({
        loan,
        customerName,
        business,
        payments: loanPayments,
        moraCents: state.moraCents,
        moraDays: state.moraDays
      }),
      openCredit: null
    };
  };

  const createCustomer = withErrorHandlingAndValidation(async (params): Promise<Customer> => {
    const now = new Date();
    const customer: Customer = {
      id: Crypto.randomUUID(),
      name: params.name,
      phone: params.phone,
      address: params.address ?? null,
      cedula: params.cedula ?? null,
      avatarKey: params.avatarKey ?? null,
      createdAt: now,
      updatedAt: now
    };
    customers.push(customer);
    setMockPhoto(customer.id, params.photo ?? undefined);
    return customer;
  }, createCustomerSchema);

  const updateCustomer = withErrorHandlingAndValidation(async (params): Promise<Customer> => {
    const idx = customers.findIndex((c) => c.id === params.id);
    if (idx === -1) throw new Error(`Customer not found: ${params.id}`);
    const updated: Customer = {
      ...customers[idx],
      name: params.name,
      phone: params.phone,
      address: params.address ?? null,
      cedula: params.cedula ?? null,
      avatarKey: params.avatarKey ?? null,
      updatedAt: new Date()
    };
    customers[idx] = updated;
    setMockPhoto(updated.id, params.photo);
    return updated;
  }, updateCustomerSchema);

  const createLoan = withErrorHandlingAndValidation(async (params): Promise<Loan> => {
    const now = new Date();
    const loan: Loan = {
      id: Crypto.randomUUID(),
      customerId: params.customerId,
      ...loanTermsFields(params),
      startDate: params.startDate ?? now,
      status: "active",
      createdAt: now,
      updatedAt: now
    };
    loans.push(loan);
    return loan;
  }, createLoanSchema);

  // Mirrors lib/loans/updateLoan.ts / archiveLoan.ts / restoreLoan.ts over
  // the in-memory arrays (no pending_mutations to enqueue here).
  const findMockLoan = (id: string) => {
    const idx = loans.findIndex((l) => l.id === id);
    if (idx === -1) throw new Error("No encontramos este préstamo.");
    return idx;
  };

  const updateLoan = withErrorHandlingAndValidation(async (params): Promise<Loan> => {
    const idx = findMockLoan(params.id);
    const current = loans[idx]!;
    if (current.status !== "active") throw new Error("Solo se pueden editar préstamos activos.");
    if (payments.some((p) => p.loanId === params.id)) {
      throw new Error("Este préstamo ya tiene pagos y no se puede editar. Puedes archivarlo.");
    }
    const loan: Loan = {
      ...current,
      ...loanTermsFields(params),
      startDate: params.startDate ?? current.startDate,
      updatedAt: new Date()
    };
    loans[idx] = loan;
    return loan;
  }, updateLoanSchema);

  const setMockLoanStatus = (id: string, from: "active" | "archived") => {
    const idx = findMockLoan(id);
    const current = loans[idx]!;
    const isArchived = isArchivedLoan(current);
    if (from === "active" && isArchived) throw new Error("Este préstamo ya está archivado.");
    if (from === "archived" && !isArchived) throw new Error("Este préstamo no está archivado.");
    const loan: Loan = {
      ...current,
      status:
        from === "archived"
          ? "active"
          : isLoanPaidOff(
                current,
                payments.filter((p) => p.loanId === id)
              )
            ? "paid"
            : ARCHIVED_LOAN_STATUS,
      updatedAt: new Date()
    };
    loans[idx] = loan;
    return loan;
  };

  const createPayment = withErrorHandlingAndValidation(async (params): Promise<Payment> => {
    const now = new Date();
    const payment: Payment = {
      id: Crypto.randomUUID(),
      loanId: params.loanId,
      amountCents: params.amount,
      paidAt: params.paidAt ?? now,
      method: params.method ?? null,
      notes: params.notes ?? null,
      tipo: params.tipo ?? "cuota",
      createdAt: now
    };
    payments.push(payment);
    return payment;
  }, createPaymentSchema);

  const createVisit = withErrorHandlingAndValidation(async (params): Promise<Visit> => {
    const now = new Date();
    const visit: Visit = {
      id: Crypto.randomUUID(),
      customerId: params.customerId,
      loanId: params.loanId ?? null,
      outcome: params.outcome,
      promiseDate: params.promiseDate ?? null,
      promiseAmountCents: params.promiseAmount ?? null,
      note: params.note ?? null,
      createdAt: now
    };
    visitLog.push(visit);
    return visit;
  }, createVisitSchema);

  const setProfile = withErrorHandlingAndValidation(async (params): Promise<Profile> => {
    profileState = {
      name: params.name,
      avatarKey: params.avatarKey ?? null,
      businessName: params.businessName ?? null,
      phone: params.phone ?? null,
      photo: params.photo === undefined ? (profileState?.photo ?? null) : params.photo
    };
    return profileState;
  }, setProfileSchema);

  return {
    customers: {
      list: async () => customers,
      get: async (id) => customers.find((c) => c.id === id) ?? null,
      create: createCustomer,
      update: (id, input) => updateCustomer({ id, ...input }),
      getPhoto: async (id) => mockPhotos.get(id) ?? null,
      search: async (query) => {
        const needle = normalizeText(query.trim());
        const matches = needle
          ? customers.filter(
              (c) => normalizeText(c.name).includes(needle) || c.phone.includes(needle)
            )
          : customers;
        return matches.map((c) => ({
          id: c.id,
          name: c.name,
          avatarKey: metaOf(c.id)?.avatarKey ?? c.avatarKey,
          photo: mockPhotos.get(c.id) ?? null,
          inMora: customerInMora(c.id),
          loanCount: loans.filter((l) => l.customerId === c.id && l.status === "active").length
        }));
      },
      getDetail: async (id) => {
        const customer = customers.find((c) => c.id === id);
        if (!customer) return null;
        const meta = metaOf(id);

        const customerLoans = loans.filter((l) => l.customerId === id);
        const activeLoans = customerLoans
          .filter((l) => l.status === "active")
          .map((l) => {
            const isOpenCredit = effectiveLoanType(l) === "open_credit";
            const ocState = isOpenCredit
              ? openCreditState(
                  l,
                  payments.filter((p) => p.loanId === l.id),
                  new Date()
                )
              : undefined;
            return buildCustomerLoanSummary(viewOf(l), l, ocState);
          });

        const activity: CustomerActivityItem[] = [];
        for (const loan of customerLoans) {
          const loanPayments = payments
            .filter((p) => p.loanId === loan.id)
            .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());

          if (effectiveLoanType(loan) === "open_credit") {
            // Open credit never records mora rows (see lib/loans/openCredit.ts),
            // so every payment reads "Pago ciclo N" — the cycle it falls in.
            const ocState = openCreditState(loan, loanPayments, new Date());
            for (const payment of loanPayments) {
              activity.push({
                id: payment.id,
                description: openCreditActivityLabel(ocState.cycles, payment),
                at: payment.paidAt
              });
            }
            continue;
          }

          let cuotaNumber = 0;
          for (const payment of loanPayments) {
            const isMora = isMoraPayment(payment);
            const isPenalty = isPenaltyPayment(payment);
            if (!isMora && !isPenalty) cuotaNumber += 1;
            activity.push({
              id: payment.id,
              description: isMora
                ? `Pago de mora · ${formatCurrency(payment.amountCents)}`
                : isPenalty
                  ? `Pago de penalidad · ${formatCurrency(payment.amountCents)}`
                  : `Pago cuota ${cuotaNumber} · ${formatCurrency(payment.amountCents)}`,
              at: payment.paidAt
            });
          }
        }
        for (const visit of visitLog.filter((v) => v.customerId === id)) {
          activity.push({
            id: visit.id,
            description: visitDescription(visit),
            at: visit.createdAt
          });
        }
        activity.sort((a, b) => b.at.getTime() - a.at.getTime());

        return {
          id: customer.id,
          name: customer.name,
          avatarKey: meta?.avatarKey ?? customer.avatarKey,
          photo: mockPhotos.get(id) ?? null,
          phone: customer.phone,
          address: customer.address,
          cedula: meta?.cedula ?? customer.cedula,
          sinceYear: customer.createdAt.getFullYear(),
          standing: customerInMora(id)
            ? "mora"
            : activeLoans.length > 0 &&
                customerLoans.some(
                  (l) =>
                    l.status === "active" &&
                    viewOf(l).tradicionalPlus !== null &&
                    viewOf(l).schedule.some((item) => item.status === "overdue")
                )
              ? "atraso"
              : "al_dia",
          activeLoans,
          archivedLoans: customerLoans
            .filter((l) => isArchivedLoan(l))
            .map((l) =>
              buildArchivedLoanSummary(
                l,
                payments.filter((p) => p.loanId === l.id)
              )
            ),
          recentActivity: activity.slice(0, 5)
        };
      }
    },
    loans: {
      list: async (): Promise<LoanWithCustomer[]> =>
        loans.map((loan) => ({
          ...loan,
          customerName: customers.find((c) => c.id === loan.customerId)?.name ?? "Cliente"
        })),
      listByCustomer: async (customerId) => loans.filter((loan) => loan.customerId === customerId),
      get: async (id): Promise<LoanDetail | null> => {
        const loan = loans.find((l) => l.id === id);
        if (!loan) return null;
        const loanPayments = payments.filter((payment) => payment.loanId === id);
        const paidCents = loanPayments.reduce((sum, payment) => sum + payment.amountCents, 0);
        const balanceCents = Math.max(
          0,
          totalRepayCents(loan.principalCents, loan.interestRateBps) - paidCents
        );
        return { ...loan, payments: loanPayments, balanceCents };
      },
      create: createLoan,
      getDetailView: async (id) => {
        const loan = loans.find((l) => l.id === id);
        return loan ? viewOf(loan) : null;
      },
      getPaymentHistory: async (id) => {
        const loan = loans.find((l) => l.id === id);
        return loan ? buildPaymentHistoryView(loan, payments) : null;
      },
      update: (id, terms) => updateLoan({ id, ...terms }),
      archive: async (id) => setMockLoanStatus(id, "active"),
      restore: async (id) => setMockLoanStatus(id, "archived")
    },
    payments: {
      listByLoan: async (loanId) => payments.filter((payment) => payment.loanId === loanId),
      listSinceLastClose: async () => {
        const { periodStart } = cashSummary();
        if (!periodStart) return payments;
        return payments.filter((p) => p.paidAt.getTime() > periodStart.getTime());
      },
      create: createPayment,
      getCollectContext: async (loanId) => {
        const loan = loans.find((l) => l.id === loanId);
        if (!loan) return null;
        const view = viewOf(loan);

        if (view.openCredit) {
          return {
            loanId: loan.id,
            loanCode: loanCode(loan.id),
            customerId: loan.customerId,
            customerName: view.customerName,
            customerAvatarKey: metaOf(loan.customerId)?.avatarKey ?? null,
            customerPhoto: mockPhotos.get(loan.customerId) ?? null,
            business: view.business,
            cuotaCents: view.openCredit.interestDueCents,
            scheduleCents: [],
            principalPaidCents: 0,
            currentInstallmentNumber: 0,
            installmentsTotal: 0,
            moraCents: 0,
            moraDays: 0,
            remainingInstallments: 0,
            remainingBalanceCents: view.balanceCents,
            openCredit: view.openCredit,
            tradicionalPlus: null
          };
        }

        const state = moraOf(loanId);
        const cuota = cuotaCents(loan.principalCents, loan.interestRateBps, loan.termCount);
        const schedule = scheduleCents(loan);
        return {
          loanId: loan.id,
          loanCode: loanCode(loan.id),
          customerId: loan.customerId,
          customerName: view.customerName,
          customerAvatarKey: metaOf(loan.customerId)?.avatarKey ?? null,
          customerPhoto: mockPhotos.get(loan.customerId) ?? null,
          business: view.business,
          // Same formula as lib/payments/getCollectContext.ts.
          cuotaCents: view.tradicionalPlus
            ? Math.min(cuota, view.balanceCents)
            : currentCuotaRemainingCents(schedule, view.paidCents, view.balanceCents),
          scheduleCents: schedule,
          principalPaidCents: view.paidCents,
          currentInstallmentNumber: Math.min(view.installmentsPaid + 1, view.installmentsTotal),
          installmentsTotal: view.installmentsTotal,
          // Tradicional Plus never charges mora (the view already zeroes it).
          moraCents: view.tradicionalPlus ? 0 : state.moraCents,
          moraDays: view.tradicionalPlus ? 0 : state.moraDays,
          remainingInstallments: view.installmentsTotal - view.installmentsPaid,
          remainingBalanceCents: view.balanceCents,
          openCredit: null,
          tradicionalPlus: view.tradicionalPlus
        };
      },
      collect: async (input) => {
        const loan = loans.find((l) => l.id === input.loanId);
        const customer = loan ? customers.find((c) => c.id === loan.customerId) : undefined;
        const paidAt = new Date();
        const isPlus = loan ? effectiveLoanType(loan) === "term_plus" : false;
        const plusState =
          loan && isPlus
            ? tradicionalPlusState(
                loan,
                payments.filter((p) => p.loanId === loan.id),
                paidAt
              )
            : null;

        const created: Payment[] = [];
        const write = (amountCents: number, tipo: Payment["tipo"]) => {
          const row: Payment = {
            id: Crypto.randomUUID(),
            loanId: input.loanId,
            amountCents,
            paidAt,
            method: input.method,
            notes: null,
            tipo,
            appliedTo: input.capitalOnly ? "capital" : null,
            createdAt: paidAt
          };
          payments.push(row);
          created.push(row);
        };
        if (plusState) {
          // Same rows as lib/payments/collectPayment.ts: one per penalty, then the cuota.
          for (let i = 0; i < (input.penaltyCount ?? 0); i++) {
            write(plusState.penaltyCents, "penalidad");
          }
          if (input.penaltyCount === undefined || input.withCuota) {
            write(plusState.nextCuotaCents, "cuota");
          }
        } else {
          const moraCents = Math.min(input.moraCents, input.amountCents);
          const installmentCents = input.amountCents - moraCents;
          if (moraCents > 0) {
            write(moraCents, "mora");
            const state = moraOf(input.loanId);
            const remaining = Math.max(0, state.moraCents - moraCents);
            mora.set(input.loanId, {
              moraCents: remaining,
              moraDays: remaining > 0 ? state.moraDays : 0
            });
          }
          if (installmentCents > 0) write(installmentCents, "cuota");
        }
        const paymentId = created[created.length - 1]?.id ?? "";
        const loanRows = payments.filter((p) => p.loanId === input.loanId);
        const receiptNumber =
          canonicalReceiptNumbers(loanRows, buildReceiptNumberIndex(payments)).get(paymentId) ?? "";

        // Same engine-derived breakdown as lib/payments/collectPayment.ts.
        const openCredit =
          loan && effectiveLoanType(loan) === "open_credit"
            ? openCreditReceiptBreakdown(loan, payments, paymentId, formatShortDate)
            : null;
        const plus =
          loan && effectiveLoanType(loan) === "term_plus"
            ? tradicionalPlusReceipt(loan, loanRows, created, formatShortDate)
            : null;
        const termLines =
          loan && !openCredit
            ? cobroReceiptLines(
                loan,
                created,
                coverageByPaymentId(loan, loanRows),
                plus?.penaltyLine ?? null
              )
            : null;

        return {
          paymentId,
          receiptNumber,
          paidAt,
          totalCents: input.amountCents,
          method: input.method,
          customerName: customer?.name ?? "Cliente",
          lines: openCredit?.lines ?? termLines ?? input.lines,
          // `null`, not paidAt — see the note in lib/payments/collectPayment.ts.
          loanStartDate: loan?.startDate ?? null,
          loanEndDate: loan
            ? loanEndDate(
                loan,
                payments.filter((p) => p.loanId === loan.id)
              )
            : null,
          isOpenCredit: openCredit !== null,
          balanceAfter: openCredit?.balanceAfter ?? []
        };
      },
      getReceipt: async (paymentId) => {
        const target = payments.find((p) => p.id === paymentId);
        if (!target) return null;
        const loan = loans.find((l) => l.id === target.loanId);
        if (!loan) return null;
        const customer = customers.find((c) => c.id === loan.customerId);
        if (!customer) return null;
        return buildPaymentReceipt(paymentId, loan, customer, payments);
      }
    },
    sync: createMockSyncRepo(),
    profile: {
      get: async () => profileState,
      set: setProfile
    },
    route: {
      // The fixture carries no photos; overlay the ones set through customers.
      getToday: async () => ({
        ...routeDayFixture,
        visits: routeDayFixture.visits.map((v) => ({
          ...v,
          photo: mockPhotos.get(v.customerId) ?? null
        })),
        upcomingCustomers: routeDayFixture.upcomingCustomers.map((u) => ({
          ...u,
          photo: mockPhotos.get(u.customerId) ?? null
        }))
      })
    },
    reports: {
      getPosition: async () => composePosition({ loans, payments })
    },
    account: {
      // Same PIN gate as the real repo; empties the in-memory dataset so the
      // demo build behaves like a fresh install afterwards.
      eraseDeviceData: async (pin) => {
        // Loaded lazily: both are native modules, and importing them at the
        // top would break every test that builds the mock repos.
        const { verifyPin, clearPin } = await import("../../security/pin");
        const { default: AsyncStorage } = await import("@react-native-async-storage/async-storage");
        if (!(await verifyPin(pin))) return false;
        for (const list of [customers, loans, payments, visitLog, cashCloses]) list.splice(0);
        mora.clear();
        mockPhotos.clear();
        profileState = null;
        await AsyncStorage.clear();
        await clearPin();
        return true;
      }
    },
    visits: {
      record: createVisit
    },
    feedback: {
      submit: async () => ({ ok: true })
    },
    cashClose: {
      getSummary: async () => cashSummary(),
      close: async (verifiedCents) => {
        const summary = cashSummary();
        if (summary.totalCents === 0) {
          throw new Error("No hay nada que cerrar: el total es RD$0.");
        }
        if (verifiedCents !== summary.totalCents) {
          throw new Error("El total verificado no coincide con el total del sistema.");
        }
        const now = new Date();
        const close: CashClose = {
          id: Crypto.randomUUID(),
          amountCents: summary.totalCents,
          periodStart: summary.periodStart,
          closedAt: now,
          createdAt: now
        };
        cashCloses.push(close);
        return close;
      }
    }
  };
}
