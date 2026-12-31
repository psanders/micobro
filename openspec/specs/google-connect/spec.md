# google-connect

## Purpose

The optional connect-to-Google step: offered once after PIN setup during
onboarding and reachable any time from Settings. Connecting backs the
lender's data up to a Google Sheet they own; skipping keeps the app fully
local. Never a login wall — local SQLite remains the source of truth.

## Requirements

### Requirement: Optional Google connect step after PIN setup

After PIN creation, the app SHALL show the "Conectar con Google" screen
offering an optional cloud backup: headline "Guarda un respaldo en la nube.",
a description stating that connecting is optional and data always lives on
the phone first, a primary "Continuar con Google" action, and a
"Ahora no, tal vez después" skip link. Skipping SHALL complete onboarding and
enter the main app with sync disconnected. The screen header SHALL include a
close (X) control that behaves like skip.

The configuration the screen requires is platform-dependent: Android needs
the Web OAuth client id, and iOS needs the Web OAuth client id **and** an iOS
OAuth client id. The disabled state SHALL trigger on whichever id the current
platform is missing.

#### Scenario: Skipping completes onboarding

- **WHEN** the user taps "Ahora no, tal vez después" (or the header X) during onboarding
- **THEN** onboarding is marked complete and the main tab shell is shown with sync status disconnected

#### Scenario: Connecting on the mock client simulates success

- **WHEN** the app runs with mock repos and the user taps "Continuar con Google"
- **THEN** no real OAuth prompt opens, the mock sync repo reports connected, and onboarding completes into the main app

#### Scenario: Real client without OAuth configuration

- **WHEN** the app runs with real repos and an OAuth client ID required by the current platform is not configured
- **THEN** "Continuar con Google" is disabled with an inline note and skipping still works

#### Scenario: iOS build missing only the iOS client id

- **WHEN** the app runs on iOS with real repos, a configured Web client id, and no iOS client id
- **THEN** "Continuar con Google" is disabled with an inline note rather than opening a sign-in that would fail

### Requirement: Google sign-in uses the same native flow on both platforms

Signing in SHALL use the native Google SDK on both Android and iOS through a
single code path in `lib/sync/googleAuth.ts` — no browser-based
authorization-code flow, and no platform-specific branch in the sign-in,
silent-restore, token-refresh, or sign-out functions. iOS SHALL authorize
against an iOS-type OAuth client registered in the same Google Cloud project
as the existing Web and Android clients, configured as `iosClientId`, with the
matching `com.googleusercontent.apps.*` URL scheme registered in the app's
Info.plist. The granted scope SHALL remain `drive.file` on both platforms.

#### Scenario: Lender connects on iOS

- **WHEN** a lender on iOS taps "Continuar con Google" and completes the account chooser
- **THEN** the app reports connected, holds a `drive.file`-scoped token, and reaches the same state as an Android connect

#### Scenario: Sheet provisioning and push work identically on iOS

- **WHEN** a lender connects for the first time on iOS
- **THEN** the `Micobro/Datos` spreadsheet is provisioned in their Drive and pending mutations push successfully, using the same Sheets and Drive REST calls as Android

#### Scenario: Token refresh survives a restart on iOS

- **WHEN** a connected lender on iOS relaunches the app after its access token has expired
- **THEN** the session is restored silently and sync continues without a new sign-in prompt

### Requirement: Google connect re-entry from Settings

The Conectar con Google screen SHALL be reachable after onboarding from the
settings screen (opened via the Home screen's avatar button) while
disconnected. In that context, connect success and the close/skip actions
SHALL return to the previous screen instead of completing onboarding.

#### Scenario: Re-entry returns on close

- **WHEN** the user opens Conectar from the settings screen and taps the header X or the skip link
- **THEN** the app navigates back to settings without changing sync state

### Requirement: First connect provisions the backup spreadsheet

The app SHALL, on the first successful Google connect for which no spreadsheet id is stored, provision the lender's backup in the lender's own Drive using the granted `drive.file` scope, then persist its id so pushes have a target:

- A folder named **`Micobro`** SHALL hold everything the app writes to the
  lender's Drive; the backup spreadsheet SHALL be created **inside** it (via the
  Drive API, since the Sheets API cannot set a parent folder).
- The spreadsheet SHALL be named **`Datos`** (a fixed name for every lender).
- The spreadsheet SHALL contain one tab per entity tracked in `lib/sync/push.ts`'s
  `ENTITY_RANGES` — currently **Clientes**, **Préstamos**, **Pagos**, **Visitas**,
  **Cierres** — each with a header row whose columns match that entity's row
  mapper and range.
- After provisioning, the app SHALL store the spreadsheet id (`setSheetId`) and
  run the pending-mutations push to backfill data already on the device.

The spreadsheet and folder SHALL be owned by the lender's Google account; the
app never creates them anywhere other than the signed-in lender's own Drive.

#### Scenario: First connect creates folder, sheet, and tabs

- **WHEN** a lender connects Google for the first time and no spreadsheet id is stored
- **THEN** a `Micobro` folder is created in their Drive containing a `Datos`
  spreadsheet with a tab for every entity in `ENTITY_RANGES`, each with its
  header row

#### Scenario: Header columns match the push ranges

- **WHEN** the `Datos` spreadsheet is provisioned
- **THEN** each tab's header row has the same column count and order as its
  matching `push.ts` range

#### Scenario: Provisioning stores the id and backfills

- **WHEN** provisioning completes successfully
- **THEN** the new spreadsheet id is persisted via `setSheetId` and the pending
  local mutations are pushed to the sheet

### Requirement: Provisioning reuses existing Drive artifacts instead of duplicating

Provisioning SHALL be idempotent and never create a second folder or
spreadsheet when one already exists for the lender:

- If a spreadsheet id is already stored, the app SHALL reuse it rather than
  creating a new folder or spreadsheet — but SHALL still ensure every entity
  tab exists on it (see "Every connect backfills any missing entity tabs"
  below), since an already-stored id predates entities that may have shipped
  since.
- If no id is stored but the app previously created the `Micobro` folder and/or
  the `Datos` spreadsheet for this user (which `drive.file` keeps accessible
  across reinstalls), the app SHALL look them up by name, reuse them, and store
  the found spreadsheet id.
- If the folder exists but the `Datos` spreadsheet does not, the app SHALL
  create the spreadsheet inside the existing folder.

#### Scenario: Stored id short-circuits folder/spreadsheet creation

- **WHEN** a spreadsheet id is already stored and the lender connects again
- **THEN** no new folder or spreadsheet is created and the stored id is reused

#### Scenario: Re-find after reinstall

- **WHEN** the lender reconnects with local data cleared (no stored id) but the
  `Micobro` folder and `Datos` spreadsheet they previously created still exist
- **THEN** the app finds and reuses that spreadsheet and stores its id rather
  than creating a duplicate

#### Scenario: Folder without sheet

- **WHEN** the `Micobro` folder exists but contains no `Datos` spreadsheet
- **THEN** the app creates the `Datos` spreadsheet inside the existing folder
  rather than creating a second folder

### Requirement: Every connect backfills any missing entity tabs

Provisioning SHALL ensure every entity in `ENTITY_RANGES` has a corresponding
Sheet tab on every call — including the already-stored-id short-circuit path
— by creating only the tabs that don't yet exist, additively. It SHALL NOT
delete or otherwise modify any existing tab, whether or not the app
recognizes it, to avoid any risk of destroying a lender's real synced data.
The one exception is the one-time `Clientes` column insertion described in
"An existing Clientes tab is moved to the Cédula layout once".

#### Scenario: A tab added after a lender's first connect gets backfilled

- **WHEN** a lender connected and was provisioned before some entity (and its
  tab) existed, and later reconnects (or triggers any connect) after that
  entity shipped
- **THEN** the missing tab is created on their existing spreadsheet, with its
  header row, and no other tab is altered or removed

#### Scenario: An already-complete spreadsheet is left untouched

- **WHEN** a lender's spreadsheet already has every tab `ENTITY_RANGES` expects
  and its `Clientes` tab already has "Cédula" in `C1`
- **THEN** provisioning creates nothing and issues no tab-altering request

#### Scenario: Tab backfill never deletes a sheet

- **WHEN** provisioning runs against a spreadsheet that has extra tabs the app
  doesn't recognize (e.g. a default "Sheet1" left over from creation, or a
  lender's own manually-added tab)
- **THEN** those tabs are left exactly as they were — no `deleteSheet` request
  is ever issued by provisioning

### Requirement: Provisioning failure keeps the app local-first

Provisioning failures SHALL NOT block the lender or touch local data. Connecting
remains optional and non-blocking.

#### Scenario: Provisioning error is recoverable

- **WHEN** provisioning fails (e.g. a Drive/Sheets API error or lost network)
- **THEN** the app surfaces the error, leaves local SQLite untouched, and a
  later connect attempt can retry provisioning

### Requirement: Connection errors are shown in friendly Spanish

Any error surfaced from the Google Drive connection path — native sign-in
failure or cancellation, an expired/revoked token, a Sheets/Drive API
rejection, or lost network — SHALL be translated to a Spanish, lender-facing
message before display, never the raw technical error (an English exception
message, an HTTP status code, or a raw API response body). This applies both
on the Conectar con Google screen and to the manual "Sincronizar ahora" flow.

#### Scenario: Network failure during connect or sync

- **WHEN** the device has no connectivity while connecting or syncing
- **THEN** a friendly Spanish message about the connection is shown, not a raw
  network error

#### Scenario: Google sign-in fails or is cancelled

- **WHEN** the native Google sign-in fails (e.g. outdated Play Services) or the
  lender cancels it
- **THEN** a friendly Spanish message describing what happened is shown

#### Scenario: Sheets/Drive API rejects the request

- **WHEN** a Sheets or Drive API call fails (expired token, missing
  spreadsheet, rate limiting, or a server error)
- **THEN** a friendly Spanish message is shown instead of the raw HTTP status
  and response body

### Requirement: An existing Clientes tab is moved to the Cédula layout once

When the lender's `Clientes` tab does not have "Cédula" in cell `C1`, the app
SHALL insert one empty column at C, so Sheets shifts every existing cell from
C onward one column right, and SHALL write "Cédula" in `C1`. It SHALL make no
other change to the tab and SHALL NOT insert a column when `C1` already reads
"Cédula".

#### Scenario: A pre-Cédula sheet is shifted, not overwritten

- **WHEN** a lender's `Clientes` tab has the header ID, Nombre, Teléfono,
  Dirección, Creado, Actualizado and data rows under it, and the app syncs
- **THEN** the header becomes ID, Nombre, Cédula, Teléfono, Dirección, Creado,
  Actualizado, and every existing row keeps its values under the same
  headings, with an empty Cédula cell

#### Scenario: The column is never inserted twice

- **WHEN** the `Clientes` tab already has "Cédula" in `C1` (it was already
  moved to the new layout, or was created with it)
- **THEN** no column is inserted, even if this device has no record of having
  done the move (e.g. after a reinstall)

#### Scenario: A new spreadsheet starts in the new layout

- **WHEN** a lender connects for the first time and the `Datos` spreadsheet is created
- **THEN** its `Clientes` header is ID, Nombre, Cédula, Teléfono, Dirección,
  Creado, Actualizado, and no column is inserted
