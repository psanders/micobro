/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 *
 * The amount on each HISTORIAL DE CICLOS row: an abono made before the
 * cycle's interest is paid must not read as if that interest was collected.
 */
import { openCreditCycleAmountLabel } from "../lib/loans/loanViews";
import { openCreditState } from "../lib/loans/openCredit";
import type { Loan } from "../lib/loans/loan.schema";
import type { Payment } from "../lib/payments/payment.schema";

const START = new Date(2026, 11, 1, 10);
/** RD$10,000 at 5% monthly, interest due on the 1st. */
const loan: Loan = {
  id: "l1",
  customerId: "c1",
  principalCents: 1000000,
  interestRateBps: 500,
  termCount: 0,
  frequency: "monthly",
  startDate: START,
  status: "active",
  notes: null,
  graceDays: 0,
  moraEnabled: null,
  moraRateBps: null,
  skipSundays: null,
  loanType: "open_credit",
  penaltyCents: null,
  createdAt: START,
  updatedAt: START
};
const pay = (pesos: number, month: number, day: number, abono = false): Payment => ({
  id: `p-${month}-${day}-${pesos}`,
  loanId: "l1",
  amountCents: pesos * 100,
  paidAt: new Date(2027, month, day, 10),
  method: "cash",
  notes: null,
  tipo: "cuota",
  appliedTo: abono ? "capital" : null,
  createdAt: new Date(2027, month, day, 10)
});
const labels = (payments: Payment[], month: number, day: number) =>
  openCreditState(loan, payments, new Date(2027, month, day, 12)).cycles.map(
    openCreditCycleAmountLabel
  );

it.each([
  ["nothing paid yet: the interest owed", [], 0, 1, ["Int: RD$500"]],
  ["interest paid", [pay(500, 0, 1)], 0, 1, ["RD$500"]],
  [
    "an abono before the interest is due: only the abono",
    [pay(500, 0, 1), pay(2000, 0, 10, true)],
    0,
    10,
    ["RD$500", "Cap: RD$2,000"]
  ],
  [
    "the same cycle once its interest is paid: everything collected",
    [pay(500, 0, 1), pay(2000, 0, 10, true), pay(400, 1, 1)],
    1,
    1,
    ["RD$500", "RD$2,400"]
  ]
] as [string, Payment[], number, number, string[]][])(
  "%s",
  (_case, payments, month, day, expected) => {
    expect(labels(payments, month, day)).toEqual(expected);
  }
);
