# pull-two-way-sync

## Purpose

The other half of the sync loop alongside push: pulls the lender's Google
Sheet back down into local SQLite, for `customers` and `loans` (the two
entities with an edit flow — `payments`/`visits` are append-only by product
design). The Sheet is a supported, first-class editing surface, not a
one-way backup: a lender who corrects a typo directly in the spreadsheet
expects that correction to reach the app. Conflict resolution is
remote-wins-with-guard — the Sheet wins on a conflicting field, except a
field with an unpushed local mutation, which stays local-authoritative until
it successfully pushes.

## Requirements

### Requirement: Pull runs chained after a successful manual sync

The app SHALL pull remote Sheet rows for `customers` and `loans` immediately
after a manual "Sincronizar ahora" (or "Cerrar día y sincronizar") push
completes, applying them via upsert-by-id to local SQLite. If the push
itself fails (e.g. no connectivity), no pull is attempted.

#### Scenario: Manual sync round-trips push then pull

- **WHEN** the lender taps "Sincronizar ahora" while online and the push completes
- **THEN** a pull of `customers` and `loans` runs immediately afterward, as part of the same action

#### Scenario: Failed push skips pull

- **WHEN** the lender taps "Sincronizar ahora" with no connectivity
- **THEN** the push fails and no pull is attempted

### Requirement: Guarded automatic pull on app open

The app SHALL attempt an automatic sync (push then pull) when opened, but
only when the device reports connectivity AND at least 15 minutes have
elapsed since the last successful sync. This automatic sync SHALL run
without blocking the UI (no spinner or modal) and SHALL fail silently — no
error surfaced to the lender — if it cannot complete.

#### Scenario: Reopening within the debounce window is a no-op

- **WHEN** the app is opened less than 15 minutes after the last successful sync
- **THEN** no automatic sync is attempted

#### Scenario: Reopening while offline is a no-op

- **WHEN** the app is opened with no connectivity
- **THEN** no automatic sync attempt is made

#### Scenario: Reopening online after the debounce window syncs silently

- **WHEN** the app is opened with connectivity and at least 15 minutes have passed since the last successful sync
- **THEN** an automatic push-then-pull runs in the background with no visible loading indicator

### Requirement: Remote values win over local, except unpushed local edits

For `customers` and `loans`, WHEN a pulled row's id matches a local row with differing field values, the app SHALL overwrite the local record with the pulled (remote) values — UNLESS that entity id has a `pending_mutations` row with status `pending` or `failed`, in which case the local record SHALL be left untouched by that pull pass.

#### Scenario: A direct Sheet edit reaches the app

- **WHEN** a lender corrects a customer's phone number directly in the Google Sheet and the app next pulls
- **THEN** the local customer record reflects the corrected phone number

#### Scenario: An unpushed local edit is protected from being clobbered

- **WHEN** a customer has an edit queued locally that has not yet successfully pushed (`status` `pending` or `failed`)
- **THEN** a pull that runs before that mutation pushes does not overwrite the local edit with the (still-old) remote value

### Requirement: New remote rows are inserted locally

The app SHALL insert a row present in the pulled Sheet range but absent from local SQLite (matched by id) into local SQLite as a new record.

#### Scenario: A row typed directly into the Sheet appears in the app

- **WHEN** a lender adds a new row directly to the `Clientes` tab and the app pulls
- **THEN** a corresponding customer record appears locally

### Requirement: Locally-present rows missing remotely are not deleted

A local row with no corresponding id in the pulled Sheet range SHALL NOT be
deleted or otherwise modified by a pull. Deletion is never inferred from
remote absence.

#### Scenario: A row removed from the Sheet does not delete it locally

- **WHEN** a lender deletes a row directly in the Sheet and the app pulls
- **THEN** the corresponding local record remains unchanged

### Requirement: Malformed pulled rows are skipped, not fatal

The app SHALL skip and log (not abort the pull of) any pulled row that fails to parse into its typed record — e.g. an unparseable timestamp, or a required field left empty.

#### Scenario: One bad row among many does not fail the whole pull

- **WHEN** a pulled range contains one row with an empty required field and nine well-formed rows
- **THEN** the nine well-formed rows are applied, the malformed row is skipped, and no error is surfaced to the lender

### Requirement: Local edits reach the Sheet as corrections, not duplicate rows

The app SHALL write an "update" mutation for a customer or loan whose entity already has a corresponding Sheet row back to that same row in place, not appended as a new row.

#### Scenario: Editing a customer pushes a correction, not a duplicate

- **WHEN** a lender edits an existing customer's address locally and the mutation pushes
- **THEN** the customer's existing Sheet row is updated in place and no duplicate row is created

### Requirement: Sync status distinguishes stuck mutations from pending ones

Sincronización con Google SHALL show, in addition to the count of mutations
pending push, a separate count of mutations that have exhausted their retry
attempts ("Necesita atención").

#### Scenario: Stuck mutations are shown distinctly from pending ones

- **WHEN** at least one mutation has exhausted its retry attempts
- **THEN** Sincronización con Google shows a "Necesita atención: N" count distinct from "Pendientes por respaldar"

### Requirement: The customer cédula is synced through the Clientes tab

The `Clientes` tab SHALL carry each customer's cédula in a "Cédula" column
right after Nombre (column C). Push SHALL write it as `XXX-XXXXXXX-X`, or an
empty cell when the customer has none. Pull SHALL accept it with or without
dashes, store it as digits only, and apply it under the same
remote-wins-with-guard rule as other customer fields, including an empty
cell clearing it.

#### Scenario: A customer's cédula appears in the Sheet

- **WHEN** a lender saves a customer with cédula `00112345678` and the mutation pushes
- **THEN** that customer's `Clientes` row shows `001-1234567-8` in column C,
  with its leading zeros intact

#### Scenario: A customer without a cédula leaves the cell empty

- **WHEN** a customer with no cédula is pushed
- **THEN** that row's Cédula cell is empty

#### Scenario: A cédula corrected in the Sheet reaches the app

- **WHEN** a lender types `402-0000000-1` (or `40200000001`) into a customer's
  Cédula cell in the Sheet and the app pulls
- **THEN** the local customer's cédula is `40200000001`

#### Scenario: A cédula cleared in the Sheet is cleared in the app

- **WHEN** a lender empties a customer's Cédula cell in the Sheet and the app
  pulls, with no unpushed local mutation for that customer
- **THEN** the local customer has no cédula

#### Scenario: A row typed into the Sheet with a cédula is inserted with it

- **WHEN** a lender adds a new `Clientes` row that includes a cédula and the app pulls
- **THEN** the new local customer has that cédula

### Requirement: Customer sync waits for the Cédula layout

The app SHALL NOT write or read `Clientes` rows until it has confirmed that
the tab has "Cédula" in `C1`, either by finding it there or by completing the
one-time column insertion. While that is unconfirmed (e.g. the insertion
failed offline), customer mutations SHALL stay queued with no retry spent,
and pull SHALL skip customers. Other entities SHALL sync normally.

#### Scenario: Offline during the layout move

- **WHEN** the column insertion fails because the device lost connectivity
- **THEN** no customer row is written to or read from the Sheet, queued
  customer mutations are still pending with their retry count unchanged, and
  loans, payments, visits and cash closes still push

#### Scenario: Customer sync resumes after the move succeeds

- **WHEN** a later sync completes the column insertion
- **THEN** the queued customer mutations push into the new layout in the same sync

### Requirement: Existing customers are re-sent once so pull cannot erase their cédula

Before its first pull with the Cédula column, the app SHALL queue one update
mutation for each local customer that has a cédula and no update already
queued, and SHALL never do so again on that device. This fills the Cédula
column for rows already in the Sheet. Until each customer's update pushes,
the unpushed-edit guard protects that customer's local cédula from pull.

#### Scenario: Customers saved before the upgrade get their cédula in the Sheet

- **WHEN** a lender who already synced customers with cédulas upgrades and the
  app next syncs
- **THEN** those customers' existing `Clientes` rows are updated in place with
  their cédula, and no duplicate rows are created

#### Scenario: The first pull after upgrade does not erase cédulas

- **WHEN** the app pulls before the re-sent customer updates have pushed (e.g.
  some of them failed while offline)
- **THEN** customers whose update is still pending or failed keep their local
  cédula

#### Scenario: The re-send happens only once

- **WHEN** the app syncs again after the re-send was queued
- **THEN** no further re-send mutations are queued, even for customers whose
  cédula a later pull cleared
