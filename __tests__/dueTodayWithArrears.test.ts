/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 *
 * Spec: loan-detail "Total a pagar hoy" and route-view "Amount" — a client
 * with late cuotas also owes the cuota that falls due today.
 */
import { buildLoanDetailView } from "../lib/loans/loanViews";
import { composeRouteDay } from "../lib/route/composeRouteDay";
import type { Customer } from "../lib/customers/customer.schema";
import type { Loan } from "../lib/loans/loan.schema";
import type { Payment } from "../lib/payments/payment.schema";

/** RD$10,000 at 10% in 10 weekly cuotas of RD$1,100, due Dec 18, Dec 25, Jan 1, Jan 8… */
const START = new Date(2026, 11, 11, 10);
const loan: Loan = {
  id: "l1",
  customerId: "c1",
  principalCents: 1000000,
  interestRateBps: 1000,
  termCount: 10,
  frequency: "weekly",
  startDate: START,
  status: "active",
  notes: null,
  graceDays: 0,
  moraEnabled: false,
  moraRateBps: null,
  skipSundays: null,
  loanType: null,
  penaltyCents: null,
  createdAt: START,
  updatedAt: START
};
const customer: Customer = {
  id: "c1",
  name: "Ana",
  phone: "8091234567",
  address: null,
  cedula: null,
  avatarKey: null,
  createdAt: START,
  updatedAt: START
};
const pay = (pesos: number, paidAt: Date): Payment => ({
  id: `p-${paidAt.getTime()}`,
  loanId: "l1",
  amountCents: pesos * 100,
  paidAt,
  method: "cash",
  notes: null,
  tipo: "cuota",
  createdAt: paidAt
});
const DEC_20 = new Date(2026, 11, 20, 9);

// [case, today, payments, cuotas owed now, pesos]
const CASES: [string, Date, Payment[], number[], number][] = [
  ["two late and one due today", new Date(2027, 0, 1, 9), [], [1, 2, 3], 3300],
  ["the same, before the loan's time of day", new Date(2027, 0, 1, 0, 1), [], [1, 2, 3], 3300],
  ["the same, late at night", new Date(2027, 0, 1, 23, 59), [], [1, 2, 3], 3300],
  ["the day before that cuota is due", new Date(2026, 11, 31, 9), [], [1, 2], 2200],
  ["the day after", new Date(2027, 0, 2, 9), [], [1, 2, 3], 3300],
  ["one late and one due today", new Date(2027, 0, 1, 9), [pay(1100, DEC_20)], [2, 3], 2200],
  ["up to date, one due today", new Date(2027, 0, 1, 9), [pay(2200, DEC_20)], [3], 1100]
];

it.each(CASES)("asks for every cuota owed: %s", (_case, today, payments, cuotas, pesos) => {
  const view = buildLoanDetailView({ loan, customerName: "Ana", business: null, payments, today });
  const day = composeRouteDay({ customers: [customer], loans: [loan], payments, today });

  expect(view.dueTodayLines.map((l) => l.kind === "installment" && l.installmentNumber)).toEqual(
    cuotas
  );
  expect(view.dueTodayCents).toBe(pesos * 100);
  expect(day.visits[0]!.amountCents).toBe(pesos * 100);
  expect(day.goalCents).toBe(pesos * 100);
});

it("keeps mora as its own line after the cuotas, counted from the oldest", () => {
  const view = buildLoanDetailView({
    loan: { ...loan, moraEnabled: true },
    customerName: "Ana",
    business: null,
    payments: [],
    moraCents: 5000,
    moraDays: 14,
    today: new Date(2027, 0, 1, 9)
  });

  expect(view.dueTodayLines.map((l) => l.kind)).toEqual([
    "installment",
    "installment",
    "installment",
    "mora"
  ]);
  expect(view.dueTodayCents).toBe(335000);
  // Due today is not late: the plan de pagos still shows it as upcoming.
  expect(view.schedule[2]!.status).toBe("upcoming");
});

describe("a cuota paid in part", () => {
  const owed = (today: Date, payments: Payment[], over: Partial<Loan> = {}) => {
    const l = { ...loan, ...over };
    const view = buildLoanDetailView({
      loan: l,
      customerName: "Ana",
      business: null,
      payments,
      today
    });
    const day = composeRouteDay({ customers: [customer], loans: [l], payments, today });
    return { view, lines: view.dueTodayLines.map((x) => x.amountCents / 100), day };
  };

  it("asks only for what's left of it, like the collect screen", () => {
    const { lines, day } = owed(new Date(2026, 11, 20, 9), [pay(500, new Date(2026, 11, 18, 10))]);

    expect(lines).toEqual([600]);
    expect(day.visits[0]!.amountCents).toBe(60000);
    expect(day.goalCents).toBe(60000);
  });

  it("takes it off the oldest cuota only, next to later ones", () => {
    const { lines, day } = owed(new Date(2027, 0, 1, 9), [pay(1600, DEC_20)]);

    expect(lines).toEqual([600, 1100]);
    expect(day.visits[0]!.amountCents).toBe(170000);
  });

  it("applies to a cuota paid ahead in part, and to the rounded last one", () => {
    expect(owed(new Date(2026, 11, 14, 9), [pay(300, new Date(2026, 11, 13, 9))]).lines).toEqual([
      800
    ]);
    // Three cuotas for RD$11,000 don't divide evenly; RD$10,000 is paid.
    const last = owed(new Date(2027, 1, 1, 9), [pay(10000, DEC_20)], { termCount: 3 });
    expect(last.lines).toEqual([1000]);
    expect(last.view.dueTodayCents).toBe(last.view.balanceCents);
  });

  it("leaves the plan de pagos with full cuotas", () => {
    const { view } = owed(new Date(2026, 11, 20, 9), [pay(500, new Date(2026, 11, 18, 10))]);

    expect(view.schedule[0]).toMatchObject({ amountCents: 110000, status: "overdue" });
  });
});
