# route-view

## Purpose

The Mi Ruta screen — the full list of today's collection visits
with status filters and per-visit state treatments.

## Requirements

### Requirement: Route day header

The Ruta screen SHALL show a header titled "Mi ruta" with the date and
total visit count (e.g. "Lunes, 11 mayo · 20 cobros") from the route repo.

#### Scenario: Header from mock data

- **WHEN** Ruta loads on the mock client
- **THEN** the header subtitle shows the day and its visit count

### Requirement: Status filter chips

The Ruta screen SHALL show filter chips with live counts — Todas,
Pendientes, Atrasadas, Vencidos, Hechas — and selecting a chip SHALL filter
the visit list to matching visits (Todas shows everything).

A visit is **vencido** when it is not `done`, its loan has an end date, and
today (start of day) is after the start of that end date's day. The end date
SHALL be the loan's end date as computed for the receipt's "Vencimiento" row
(from the loan and the payments recorded before today), never recomputed
independently. Open-credit loans have no end date and SHALL never be
vencido. A loan whose end date is today is not vencido.

- **Vencidos** SHALL list exactly the vencido visits.
- **Atrasadas** SHALL list visits with an overdue status that are not
  vencido, however many days late they are.
- A vencido visit's detail line SHALL read "Venció hace N días" ("Venció
  hace 1 día" when N is 1), where N is the number of whole days from the
  loan's end date to today.

#### Scenario: Filter by overdue

- **WHEN** the user taps "Atrasadas"
- **THEN** only overdue visits whose loan has not passed its end date are
  listed and the chip renders selected

#### Scenario: Loan past its end date is vencido

- **WHEN** a loan's last cuota was due 3 days ago and is still unpaid
- **THEN** its visit appears under "Vencidos", not "Atrasadas", and its
  detail line reads "Venció hace 3 días"

#### Scenario: Late mid-term loan stays atrasada

- **WHEN** a loan's oldest unpaid cuota is 20 days late but its end date
  is still in the future
- **THEN** its visit appears under "Atrasadas", not "Vencidos"

#### Scenario: Open credit is never vencido

- **WHEN** an open-credit loan has unpaid interest
- **THEN** its visit never appears under "Vencidos"

#### Scenario: Collected today stays done

- **WHEN** a loan past its end date has a payment recorded today
- **THEN** its visit appears under "Hechas" only

### Requirement: Visit list with states

The Ruta screen SHALL list every visit with avatar, name, business line,
amount (plus "+ mora" marker when applicable), and a state-dependent detail
line: overdue shows days late, done shows "Cobrado" with the time and a
green treatment, promise shows the promise note, pending shows the address.
Tapping a visit SHALL open that customer's detail. An empty day SHALL show
an empty state instead of a blank list.

The real client SHALL derive today's visits from due/overdue loan
installments rather than always returning an empty day:

- **Inclusion**: an active loan gets one visit when its earliest unpaid
  installment — evaluated before any payment made today — is due today or
  is overdue (unpaid past its due date). A customer with more than one
  qualifying active loan gets one visit per loan.
- **Amount**: the visit's amount is the loan's "Total a pagar hoy" figure
  (the cuota due today, plus any prior overdue cuotas and accrued mora) as
  produced by the existing loan-schedule/mora builders — never
  recomputed independently. Once collected today (`done`), it is instead
  the amount of the loan's last cobro today, every row of that cobro
  included (mora + cuota).
- **Ordering**: visits SHALL be ordered by the earliest unpaid due date
  ascending, so the most-overdue visit is first and today's-due visits
  follow the overdue ones.
- **Status**: a visit is `done` when any payment has been recorded against
  its loan today (its detail line shows the latest such payment's time);
  otherwise it is `overdue` (past due date) or `pending` (due today).
- **Crédito abierto behind on interest**: a crédito abierto loan with
  intereses sumados (a missed cycle's interest added to the balance) is
  overdue from the oldest missed cycle's due date until they are paid off,
  so it is visited every day in between, not only when its next cycle
  falls due. Its amount is "Para ponerse al día" (the current cycle's
  unpaid interest plus the intereses sumados). It is never past its end
  date (Vencidos), since crédito abierto has none.

#### Scenario: Crédito abierto behind on interest

- **WHEN** a crédito abierto loan's cycle interest of RD$500 went unpaid
  past its due date 3 days ago and was added to the balance, and the next
  cycle's RD$525 falls due in 4 days
- **THEN** Ruta lists the customer under Atrasadas, 3 days late, with
  RD$1,025, and the loan is not under "Próximas visitas"

#### Scenario: Done visit treatment

- **WHEN** a visit has status done
- **THEN** its row renders the green background/check treatment with "Cobrado" and the collection time

#### Scenario: Done visit shows the last cobro

- **WHEN** a loan with RD$500 of interest due today is collected twice, RD$500
  and later RD$2,000
- **THEN** its row under Hechas shows RD$2,000, `goalCents` counts RD$500 and
  `collectedCents` counts RD$2,500

#### Scenario: Real day composed from due/overdue installments

- **WHEN** Ruta loads on the real client and an active loan's earliest
  unpaid installment is due today or overdue
- **THEN** that loan's customer appears as one visit, ordered by how
  overdue it is, with its amount from the loan's "Total a pagar hoy"

#### Scenario: Empty real day

- **WHEN** Ruta loads on the real client and no active loan has an
  installment due today or overdue
- **THEN** an empty state is shown and the screen renders without error

### Requirement: Route day aggregates

The route day SHALL report `goalCents` (the sum of every visit's expected
amount, even once the visit is `done` for a different one), `collectedCents` (the sum of today's actual payments against the
loans on the route — not the expected amount, so short/partial payments
are reflected honestly), `clientCount` (the number of distinct customers
across the day's visits), and `pendingCount` (the number of visits not yet
`done`). Home's "Meta de hoy" card and Cuadre's summary SHALL read these
same fields.

#### Scenario: Aggregates from a mixed day

- **WHEN** the real client's route has one overdue visit and one
  today's-due visit, and only the today's-due one has been collected
- **THEN** `goalCents` is the sum of both expected amounts, `collectedCents`
  is only the collected payment's amount, `clientCount` is 2, and
  `pendingCount` is 1

### Requirement: Off-schedule collections on the route

The real client SHALL add one `done` visit for every active loan whose next
payment — evaluated before any payment made today — is due after today, but
that has one or more payments recorded today. Its amount SHALL be that of
the loan's last cobro today, and its detail line SHALL show that cobro's
time. It SHALL count toward `clientCount` like any other visit, add the sum
of the loan's payments today to both `goalCents` and `collectedCents`, never
toward `pendingCount`, and SHALL sort after every due or overdue visit.

#### Scenario: Crédito abierto interest paid early

- **WHEN** a crédito abierto loan's cycle interest of RD$500 falls due in
  two days and the lender collects it today
- **THEN** Ruta lists the customer under Hechas with RD$500 and the
  collection time, and both `goalCents` and `collectedCents` include RD$500

#### Scenario: Not due and not collected

- **WHEN** an active loan's next payment is due after today and nothing was
  collected on it today
- **THEN** the loan has no visit on today's route

### Requirement: Ruta reloads on focus

The Ruta screen SHALL reload today's route every time it gains focus.

#### Scenario: Returning to the tab

- **WHEN** the lender collects a payment elsewhere and returns to Ruta
- **THEN** the chip counts and rows reflect the cobro without restarting
  the app
