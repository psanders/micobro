/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 *
 * Issue #242: a client who has paid the interest they owe can pay down
 * capital at any time until the next due date, and all of it goes to capital.
 *
 * RD$10,000 at 5% monthly, disbursed Oct 31. Interest due Nov 30 and Dec 31
 * is paid unless a test says otherwise; the next one falls due Jan 31.
 */
jest.mock("expo-crypto", () => {
  let counter = 0;
  return { randomUUID: () => `uuid-${++counter}` };
});

import { createCollectPayment } from "../lib/payments/collectPayment";
import {
  nextInterestAfterCents,
  resolveOpenCreditPayOptions
} from "../lib/payments/openCreditPayOptions";
import { openCreditPaymentSplit, openCreditState } from "../lib/loans/openCredit";
import { openCreditActivityLabel } from "../lib/loans/loanViews";
import { customers, loans, payments as paymentsTable } from "../lib/db/schema";
import type { Database } from "../lib/db/client";
import type { Loan } from "../lib/loans/loan.schema";
import type { Payment } from "../lib/payments/payment.schema";

const at = (day: string, hour = 10) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00`);
const START = new Date("2026-10-31T00:00:00");
const pesos = (n: number) => n * 100;

const makeLoan = (graceDays = 0): Loan => ({
  id: "loan-1",
  customerId: "customer-1",
  principalCents: pesos(10000),
  interestRateBps: 500,
  termCount: 0,
  frequency: "monthly",
  startDate: START,
  status: "active",
  notes: null,
  graceDays,
  moraEnabled: null,
  moraRateBps: null,
  skipSundays: null,
  loanType: "open_credit",
  penaltyCents: null,
  createdAt: START,
  updatedAt: START
});

let seq = 0;
const row = (amount: number, paidAt: Date, appliedTo: "capital" | null): Payment => ({
  id: `p${++seq}`,
  loanId: "loan-1",
  amountCents: pesos(amount),
  paidAt,
  method: "cash",
  notes: null,
  tipo: "cuota",
  appliedTo,
  createdAt: paidAt
});
const cuota = (amount: number, day: string, hour = 10) => row(amount, at(day, hour), null);
const abono = (amount: number, day: string, hour = 11) => row(amount, at(day, hour), "capital");

const nov = cuota(500, "2026-11-30");
const dec = cuota(500, "2026-12-31");
const current = [nov, dec];

/** [capital, intereses sumados, next interest, its due date] */
function figures(payments: Payment[], today: string, graceDays = 0) {
  const s = openCreditState(makeLoan(graceDays), payments, at(today, 12));
  const due = `${s.nextDueDate.getMonth() + 1}/${s.nextDueDate.getDate()}`;
  return [
    s.principalBalanceCents / 100,
    s.capitalizedInterestCents / 100,
    s.interestDueCents / 100,
    due
  ];
}

describe("an abono between due dates", () => {
  it("goes entirely to capital and lowers the next interest", () => {
    const a = abono(2000, "2027-01-10");
    expect(figures([...current, a], "2027-01-10")).toEqual([8000, 0, 400, "1/31"]);
    expect(openCreditPaymentSplit(makeLoan(), [...current, a], a.id)).toEqual({
      amountCents: pesos(2000),
      interestCents: 0,
      capitalizedCents: 0,
      principalCents: pesos(2000)
    });
  });

  it("can be repeated in the same cycle", () => {
    const rows = [...current, abono(2000, "2027-01-10"), abono(1000, "2027-01-20")];
    expect(figures(rows, "2027-01-20")).toEqual([7000, 0, 350, "1/31"]);
  });

  it("doesn't count as the cycle's interest: unpaid, it is added to the balance", () => {
    const rows = [...current, abono(2000, "2027-01-10")];
    expect(figures(rows, "2027-01-31")).toEqual([8000, 0, 400, "1/31"]);
    expect(figures(rows, "2027-02-01")).toEqual([8000, 400, 420, "2/28"]);
  });

  it("works the same day, after paying the interest due", () => {
    expect(figures([...current, abono(2000, "2026-12-31")], "2027-01-05")).toEqual([
      8000,
      0,
      400,
      "1/31"
    ]);
  });

  it("closes the loan for the capital alone", () => {
    const state = openCreditState(
      makeLoan(),
      [...current, abono(10000, "2027-01-30")],
      at("2027-01-30", 12)
    );
    expect(state).toMatchObject({ isClosed: true, balanceCents: 0, interestDueCents: 0 });
  });

  it("rounds the new interest to whole pesos", () => {
    expect(figures([...current, abono(1250, "2027-01-10")], "2027-01-10")[2]).toBe(438);
  });
});

describe("interest already paid is never recomputed", () => {
  it.each([
    // [interest paid early, abono, capital, next interest, due]
    [500, 2000, 8000, 400, "2/28"],
    [200, 2000, 8000, 200, "1/31"],
    [300, 5000, 5000, 250, "2/28"]
  ])("RD$%d early, then an abono of RD$%d", (early, amount, capital, next, due) => {
    const a = abono(amount, "2027-01-10");
    const rows = [...current, cuota(early, "2027-01-05"), a];
    expect(figures(rows, "2027-01-10")).toEqual([capital, 0, next, due]);
    expect(openCreditPaymentSplit(makeLoan(), rows, a.id)?.principalCents).toBe(pesos(amount));
  });

  it("nor inside the grace days, once that cycle's interest is paid", () => {
    const rows = [...current, cuota(500, "2027-01-31"), abono(2000, "2027-02-02")];
    expect(figures(rows, "2027-02-02", 5)).toEqual([8000, 0, 400, "2/28"]);
  });
});

describe("interest owed still comes first", () => {
  it("an abono on or after an unpaid due date covers the interest first", () => {
    const a = abono(2000, "2027-02-02");
    expect(openCreditPaymentSplit(makeLoan(5), [...current, a], a.id)).toMatchObject({
      interestCents: pesos(500),
      principalCents: pesos(1500)
    });
  });

  it("an abono clears intereses sumados before capital (Dec 31 row deleted in the Sheet)", () => {
    expect(figures([nov, abono(2000, "2027-01-10")], "2027-01-10")).toEqual([8500, 0, 425, "1/31"]);
  });

  it("a payment without the mark replays as before", () => {
    expect(figures([...current, cuota(2000, "2027-01-10")], "2027-01-10")).toEqual([
      8500,
      0,
      425,
      "2/28"
    ]);
  });
});

describe("when Solo abono is offered", () => {
  const options = (rows: Payment[], today: string, graceDays = 0) => {
    const view = resolveOpenCreditPayOptions(
      openCreditState(makeLoan(graceDays), rows, at(today, 12))
    );
    return [view.capitalEnabled, view.interestEnabled, view.defaultOption];
  };

  it.each([
    ["the day after paying", current, "2027-01-01", 0, [true, true, null]],
    ["the day before the due date", current, "2027-01-30", 0, [true, true, null]],
    [
      "after an abono",
      [...current, abono(2000, "2027-01-10")],
      "2027-01-15",
      0,
      [true, true, null]
    ],
    ["on the due date, unpaid", current, "2027-01-31", 0, [false, true, "interest"]],
    ["inside grace, unpaid", current, "2027-02-02", 5, [false, true, "interest"]],
    ["past the old grace window", current, "2027-01-06", 5, [true, true, null]],
    ["just paid on the due date", current, "2026-12-31", 0, [true, false, "capital"]],
    ["behind", [nov], "2027-01-10", 0, [false, true, "catch_up"]]
  ] as const)("%s", (_name, rows, today, grace, expected) => {
    expect(options([...rows], today, grace)).toEqual(expected);
  });
});

describe("the preview matches the engine", () => {
  it.each([
    ["nothing prepaid", current],
    ["part of the interest prepaid", [...current, cuota(200, "2027-01-05")]],
    ["the interest prepaid", [...current, cuota(500, "2027-01-05")]]
  ])("%s", (_name, rows) => {
    const before = openCreditState(makeLoan(), rows, at("2027-01-10"));
    for (const amount of [1, 1250, 2000, 7000, 10000]) {
      const after = openCreditState(
        makeLoan(),
        [...rows, abono(amount, "2027-01-10")],
        at("2027-01-10", 12)
      );
      expect(nextInterestAfterCents(before, 500, "capital", pesos(amount))).toBe(
        after.interestDueCents
      );
    }
  });
});

it("random histories with abonos stay consistent", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let run = 0; run < 500; run++) {
    const loan = makeLoan(Math.floor(random() * 6));
    const rows = Array.from({ length: 8 }, () => {
      const day = new Date(START.getTime() + Math.floor(random() * 200) * 86400000 + 36000000);
      return row(1 + Math.floor(random() * 900), day, random() < 0.5 ? "capital" : null);
    });
    const state = openCreditState(loan, rows, new Date("2027-06-01T12:00:00"));
    expect(state.principalBalanceCents + state.capitalizedInterestCents).toBe(state.balanceCents);
    expect(state.principalBalanceCents).toBeLessThanOrEqual(loan.principalCents);
    for (const c of state.cycles) {
      expect(c.interestPaidCents + c.capitalPaidCents).toBe(c.paidCents);
      expect(c.interestPaidCents).toBeLessThanOrEqual(c.interestDueCents);
    }
  }
});

describe("collecting Solo abono", () => {
  function setup(rows: Payment[], loan: Loan = makeLoan()) {
    const inserted: Record<string, unknown>[] = [];
    const from = (table: unknown) => {
      const found =
        table === loans
          ? [loan]
          : table === customers
            ? [{ id: "customer-1", name: "Luis Pérez" }]
            : table === paymentsTable
              ? rows
              : [];
      return Object.assign(Promise.resolve(found), { where: async () => found });
    };
    const db = {
      select: () => ({ from }),
      insert: () => ({ values: async (r: Record<string, unknown>) => void inserted.push(r) })
    } as unknown as Database;
    const collect = (amount: number) =>
      createCollectPayment({ db })({
        loanId: "loan-1",
        amountCents: pesos(amount),
        method: "cash",
        moraCents: 0,
        lines: [],
        capitalOnly: true
      });
    return { collect, stored: () => inserted.filter((r) => "amountCents" in r) };
  }

  beforeEach(() => jest.useFakeTimers({ now: at("2027-01-10") }));
  afterEach(() => jest.useRealTimers());

  it("stores one marked row and a receipt that is all capital", async () => {
    const { collect, stored } = setup(current);
    const receipt = await collect(2000);

    expect(stored()).toEqual([
      expect.objectContaining({ amountCents: pesos(2000), tipo: "cuota", appliedTo: "capital" })
    ]);
    expect(receipt.lines).toEqual([{ label: "Abono a capital", amountCents: pesos(2000) }]);
    expect(receipt.balanceAfter[0]?.amountCents).toBe(pesos(8000));
    expect(receipt.balanceAfter[2]?.amountCents).toBe(pesos(400));
  });

  it("refuses more than the balance", async () => {
    const { collect, stored } = setup(current);
    await expect(collect(12000)).rejects.toThrow("El abono no puede pasar de");
    expect(stored()).toEqual([]);
  });

  it("refuses once the interest falls due, even if the screen was opened before", async () => {
    jest.setSystemTime(at("2027-01-31"));
    const { collect, stored } = setup(current);
    await expect(collect(2000)).rejects.toThrow("Primero debe pagar el interés del ciclo.");
    expect(stored()).toEqual([]);
  });

  it("refuses any other loan type", async () => {
    const { collect } = setup([], { ...makeLoan(), loanType: "term", termCount: 10 });
    await expect(collect(2000)).rejects.toThrow("Solo un crédito abierto");
  });
});

it("reads as an abono in the customer's activity", () => {
  const { cycles } = openCreditState(makeLoan(), current, at("2027-01-10"));
  expect(openCreditActivityLabel(cycles, abono(2000, "2027-01-10"))).toMatch(/^Abono · /);
  expect(openCreditActivityLabel(cycles, dec)).toMatch(/^Pago ciclo 2 · /);
});
