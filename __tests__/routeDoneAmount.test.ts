/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 *
 * Spec: route-view — a done visit shows the amount of the customer's last
 * cobro today, not what was due nor the day's sum. The day's totals keep
 * counting what was expected and everything collected.
 */
import { composeRouteDay } from "../lib/route/composeRouteDay";
import type { Customer } from "../lib/customers/customer.schema";
import type { Loan } from "../lib/loans/loan.schema";
import type { Payment, PaymentKind } from "../lib/payments/payment.schema";

const at = (hour: number) => new Date(2027, 0, 15, hour);
const START = new Date(2027, 0, 8);

const customer: Customer = {
  id: "c1",
  name: "Ana",
  phone: "8091234567",
  address: "Calle 1",
  cedula: null,
  avatarKey: null,
  createdAt: START,
  updatedAt: START
};
/** RD$10,000 at 10% in 10 weekly cuotas of RD$1,100; cuota 1 is due Jan 15. */
const term: Loan = {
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
/** RD$10,000 at 5% monthly: RD$500 of interest a month after `startDate`. */
const openCredit = (startDate: Date): Loan => ({
  ...term,
  interestRateBps: 500,
  termCount: 0,
  frequency: "monthly",
  loanType: "open_credit",
  startDate
});
const dueToday = openCredit(new Date(2026, 11, 15));
const notDueToday = openCredit(new Date(2027, 0, 5));

const pay = (pesos: number, hour: number, tipo: PaymentKind = "cuota"): Payment => ({
  id: `p-${hour}-${tipo}`,
  loanId: "l1",
  amountCents: pesos * 100,
  paidAt: at(hour),
  method: "cash",
  notes: null,
  tipo,
  createdAt: at(hour)
});

it.each([
  // [case, loan, payments, shown, goal, collected]
  ["the exact cuota", term, [pay(1100, 10)], 1100, 1100, 1100],
  ["less than the cuota", term, [pay(600, 10)], 600, 1100, 600],
  ["two cuotas", term, [pay(2200, 10)], 2200, 1100, 2200],
  ["interest due, then an abono", dueToday, [pay(500, 10), pay(2000, 15)], 2000, 500, 2500],
  ["the same, stored newest first", dueToday, [pay(2000, 15), pay(500, 10)], 2000, 500, 2500],
  ["two cobros on a loan not due", notDueToday, [pay(500, 10), pay(2000, 15)], 2000, 2500, 2500],
  // One cobro writes mora and cuota as two rows with the same paidAt.
  ["mora + cuota in one cobro", term, [pay(100, 10, "mora"), pay(1100, 10)], 1200, 1100, 1200]
] as const)("shows the last cobro: %s", (_case, loan, payments, shown, goal, collected) => {
  const day = composeRouteDay({
    customers: [customer],
    loans: [loan],
    payments: [...payments],
    today: at(18)
  });

  expect(day.visits).toHaveLength(1);
  expect(day.visits[0]).toMatchObject({ status: "done", amountCents: shown * 100 });
  expect(day.goalCents).toBe(goal * 100);
  expect(day.collectedCents).toBe(collected * 100);
});
