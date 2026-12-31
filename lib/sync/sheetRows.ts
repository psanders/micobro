/**
 * Copyright (C) 2026 by Pedro Sanders. MIT License.
 *
 * Parses pulled Sheet rows back into local records — the inverse of the row
 * mappers in push.ts, column for column. A parser returns only the columns
 * the Sheet holds (never `pushedAt`, never a customer's `avatarKey`), so an
 * update from the Sheet can't erase local-only fields.
 *
 * Rows the owner typed by hand are expected: an empty id means "new row, the
 * app assigns the id", and empty Creado/Actualizado cells are left null for
 * the planner to fill (see pullPlan.ts). Anything else that can't be read is
 * a parse error carrying a Spanish reason, which makes the whole tab broken
 * for that sync.
 */
import { normalizeCedula } from "../utils/cedula";
import {
  FREQUENCY_CODES,
  LOAN_STATUS_CODES,
  LOAN_TYPE_CODES,
  PAYMENT_METHOD_CODES,
  VISIT_OUTCOME_CODES,
  fromSheetCode
} from "./sheetValues";
import { isPaymentKind } from "../payments/paymentNotes";
import type { PaymentKind } from "../payments/payment.schema";
import type { customers, loans, payments, visits } from "../db/schema";
import type { PulledEntity } from "./syncedTables";

type WithOptionalTimestamps<T> = Omit<T, "createdAt" | "updatedAt"> & {
  createdAt: Date | null;
} & (T extends { updatedAt: Date } ? { updatedAt: Date | null } : unknown);

export type SheetCustomer = WithOptionalTimestamps<
  Omit<typeof customers.$inferSelect, "pushedAt" | "avatarKey">
>;
export type SheetLoan = WithOptionalTimestamps<Omit<typeof loans.$inferSelect, "pushedAt">>;
/**
 * `tipo` is the Tipo cell (H) as read: a valid kind, or null when empty. The
 * planner settles a null against Notas' legacy flag (see pullPlan.ts).
 */
export type SheetPayment = WithOptionalTimestamps<
  Omit<typeof payments.$inferSelect, "pushedAt" | "tipo">
> & { tipo: PaymentKind | null };
export type SheetVisit = WithOptionalTimestamps<Omit<typeof visits.$inferSelect, "pushedAt">>;
/**
 * A `Fotos` row. `photo` is the Foto cell as fetched, or null when it wasn't
 * fetched this sync (see photoPull.ts); the planner checks it against
 * photoSchema. Nombre is never read back.
 */
export interface SheetPhoto {
  id: string;
  photo: string | null;
  updatedAt: Date | null;
}

export interface SheetRecords {
  customer: SheetCustomer;
  loan: SheetLoan;
  payment: SheetPayment;
  visit: SheetVisit;
  customerPhoto: SheetPhoto;
}

export type ParsedRow<T> = { ok: true; record: T } | { ok: false; reason: string };

class RowError extends Error {}

function cell(row: string[], index: number): string {
  return (row[index] ?? "").trim();
}

function required(value: string, label: string): string {
  if (!value) throw new RowError(`falta ${label}`);
  return value;
}

function date(value: string, label: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new RowError(`${label} no es una fecha válida`);
  return parsed;
}

function requiredDate(value: string, label: string): Date {
  const parsed = date(required(value, label), label);
  return parsed as Date;
}

function integer(value: string, label: string): number | null {
  if (!value) return null;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new RowError(`${label} no es un número entero`);
  return n;
}

function requiredInteger(value: string, label: string): number {
  return integer(required(value, label), label) as number;
}

function bool(value: string, label: string): boolean | null {
  if (!value) return null;
  const lower = value.toLowerCase();
  if (lower === "true" || lower === "verdadero") return true;
  if (lower === "false" || lower === "falso") return false;
  throw new RowError(`${label} debe ser TRUE o FALSE`);
}

// An enum cell: its Spanish code or the English value (see sheetValues.ts).
function oneOf<T extends string>(value: string, codes: Record<T, string>, label: string): T {
  const internal = fromSheetCode(codes, value);
  if (internal === null) {
    throw new RowError(`"${value}" no es un valor válido para ${label}`);
  }
  return internal;
}

function optional(value: string): string | null {
  return value || null;
}

// Clientes!A:G — ID, Nombre, Cédula, Teléfono, Dirección, Creado, Actualizado.
function customerFromRow(row: string[]): SheetCustomer {
  return {
    id: cell(row, 0),
    name: required(cell(row, 1), "el nombre"),
    cedula: normalizeCedula(cell(row, 2)) || null,
    phone: required(cell(row, 3), "el teléfono"),
    address: optional(cell(row, 4)),
    createdAt: date(cell(row, 5), "Creado"),
    updatedAt: date(cell(row, 6), "Actualizado")
  };
}

// Préstamos!A:Q — same order as loanRowValues in push.ts.
function loanFromRow(row: string[]): SheetLoan {
  const loanType = cell(row, 13);
  return {
    id: cell(row, 0),
    customerId: required(cell(row, 1), "el cliente"),
    principalCents: requiredInteger(cell(row, 2), "el capital"),
    interestRateBps: requiredInteger(cell(row, 3), "el interés"),
    termCount: requiredInteger(cell(row, 4), "las cuotas"),
    frequency: oneOf(required(cell(row, 5), "la frecuencia"), FREQUENCY_CODES, "la frecuencia"),
    startDate: requiredDate(cell(row, 6), "el inicio"),
    status: oneOf(cell(row, 7) || "active", LOAN_STATUS_CODES, "el estado"),
    notes: optional(cell(row, 8)),
    graceDays: integer(cell(row, 9), "El período de gracia"),
    moraEnabled: bool(cell(row, 10), "Mora activa"),
    moraRateBps: integer(cell(row, 11), "La mora"),
    skipSundays: bool(cell(row, 12), "Salta domingos"),
    loanType: loanType ? oneOf(loanType, LOAN_TYPE_CODES, "el tipo") : null,
    createdAt: date(cell(row, 14), "Creado"),
    updatedAt: date(cell(row, 15), "Actualizado"),
    penaltyCents: integer(cell(row, 16), "La penalidad")
  };
}

// Pagos!A:I — same order as paymentRowValues in push.ts.
function paymentFromRow(row: string[]): SheetPayment {
  const method = cell(row, 4);
  const tipo = cell(row, 7);
  if (tipo && !isPaymentKind(tipo)) {
    throw new RowError("El tipo debe ser cuota, mora o penalidad.");
  }
  const appliedTo = cell(row, 8).toLowerCase();
  if (appliedTo && appliedTo !== "capital") {
    throw new RowError('"Aplicado a" debe decir capital o quedar vacío');
  }
  return {
    id: cell(row, 0),
    loanId: required(cell(row, 1), "el préstamo"),
    amountCents: requiredInteger(cell(row, 2), "el monto"),
    paidAt: requiredDate(cell(row, 3), "la fecha de pago"),
    method: method ? oneOf(method, PAYMENT_METHOD_CODES, "el método") : null,
    notes: optional(cell(row, 5)),
    createdAt: date(cell(row, 6), "Creado"),
    tipo: tipo ? (tipo as PaymentKind) : null,
    appliedTo: appliedTo ? "capital" : null
  };
}

// Visitas!A:H — same order as visitRowValues in push.ts.
function visitFromRow(row: string[]): SheetVisit {
  return {
    id: cell(row, 0),
    customerId: required(cell(row, 1), "el cliente"),
    loanId: optional(cell(row, 2)),
    outcome: oneOf(required(cell(row, 3), "el resultado"), VISIT_OUTCOME_CODES, "el resultado"),
    promiseDate: date(cell(row, 4), "La fecha promesa"),
    promiseAmountCents: integer(cell(row, 5), "El monto promesa"),
    note: optional(cell(row, 6)),
    createdAt: date(cell(row, 7), "Creado")
  };
}

// Fotos!A:D — ID, Nombre, Foto, Actualizado. The ID (the customer's) is
// required: unlike other tabs, an empty one can't mean "new row".
function photoFromRow(row: string[]): SheetPhoto {
  return {
    id: required(cell(row, 0), "el ID"),
    photo: optional(cell(row, 2)),
    updatedAt: date(cell(row, 3), "Actualizado")
  };
}

const PARSERS: { [E in PulledEntity]: (row: string[]) => SheetRecords[E] } = {
  customer: customerFromRow,
  loan: loanFromRow,
  payment: paymentFromRow,
  visit: visitFromRow,
  customerPhoto: photoFromRow
};

export function parseSheetRow<E extends PulledEntity>(
  entity: E,
  row: string[]
): ParsedRow<SheetRecords[E]> {
  try {
    return { ok: true, record: PARSERS[entity](row) };
  } catch (err) {
    if (err instanceof RowError) return { ok: false, reason: err.message };
    throw err;
  }
}

/** A row with every cell empty — skipped, never an error (Sheets often returns trailing blanks). */
export function isBlankRow(row: string[]): boolean {
  return row.every((value) => !value || !value.trim());
}
