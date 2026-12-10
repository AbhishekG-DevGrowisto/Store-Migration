# Store-Migration (`migrate`)

A command line tool that copies Shopify data from one store to another using the official
**GraphQL Admin API** (version `2026-10`, set in one constant in `src/constants.js`).

> **Current scope (checkpoint 1): collections only** - manual and smart collections.
> Products, pages, blogs and other data are not supported yet. See [Limits](#limits-and-known-behaviour).

## Contents

1. [What it does](#what-it-does)
2. [Requirements](#requirements)
3. [Step 1 - Install](#step-1---install)
4. [Step 2 - Create the Shopify apps](#step-2---create-the-shopify-apps)
5. [Step 3 - Configure the tool](#step-3---configure-the-tool)
6. [Step 4 - Check the setup](#step-4---check-the-setup-doctor)
7. [Step 5 - Export, dry run, import](#step-5---export-dry-run-import)
8. [Command reference](#command-reference)
9. [How the import behaves](#how-the-import-behaves)
10. [Safety rules](#safety-rules)
11. [Files and folders](#files-and-folders)
12. [Exit codes](#exit-codes)
13. [Troubleshooting](#troubleshooting)
14. [Limits and known behaviour](#limits-and-known-behaviour)
15. [Development and tests](#development-and-tests)

## What it does

| Command | Purpose |
|---|---|
| `migrate doctor` | Checks config, login, and granted API scopes for every store. |
| `migrate export collections --from <store>` | Saves all collections of a store to a new, timestamped folder. |
| `migrate validate <file>` | Checks an export file (format, counts, duplicate handles). |
| `migrate import collections --to <store>` | Creates or updates collections in the destination store, matched by handle. |

Design goals: the **source store is only ever read**, an import **never deletes anything**, and every
write is guarded by several independent safety checks (see [Safety rules](#safety-rules)).

## Requirements

- **Node.js 18 or newer** (uses the built-in `fetch`).
- Access to the **Shopify Dev Dashboard** (`dev.shopify.com`) for the organization that owns both stores.
- Two stores: a **source** (read from) and a **destination** (written to).
- **Both stores must belong to the same Shopify organization** as the apps you create. The login method
  used here (client credentials grant) only works for apps and stores owned by the same organization.

## Step 1 - Install

```bash
git clone <your-repo-url>
cd Store-Migration
npm install
npm test        # optional: should end with "fail 0"
```

Runtime dependencies are only `commander` and `dotenv`. Tests use `node:test`.

## Step 2 - Create the Shopify apps

The tool logs in with a **client ID** and **client secret**. Create **two apps** so that the source
store gets read-only access and only the destination store can be written to.

| App (example name) | Scopes | Install on |
|---|---|---|
| `Migrate Read` | `read_products` | the **source** store |
| `Migrate Write` | `read_products`, `write_products` | the **destination** store |

For each app, in the Dev Dashboard:

1. Open **Apps** and click **Create app**.
2. Fill in the form:
   - **App name**: for example `Migrate Read`.
   - **App URL**: a placeholder such as `https://example.com` is fine (the tool never uses it).
   - **Embed app in Shopify admin**: you can turn this off. The tool does not run inside the admin.
   - **Use legacy install flow**: leave unchecked.
   - **Allowed redirection URLs**, **Privacy policy URL**, **Terms of service URL**: can stay empty.
   - **Scopes**: enter the scopes from the table above (comma-separated).
   - **Webhooks API version**: `2026-10`.
3. Click **Create app**. If the dashboard asks you to release a version, release it - scope changes
   only apply once a version is released.
4. **Install** the app on its store. The store must be listed under **Stores** in the same organization.
   Approve the permissions when asked.
5. Open the app **Settings** and copy the **Client ID** and **Client secret**.

Treat the client secret like a password. Never commit it and never paste it into chat or tickets.

### Why two apps and these scopes?

- Collections (including their products, rules and metafields) are read with `read_products`.
- Creating and updating collections needs `write_products`.
- Giving the source store **no** write scope means a mistake or bug cannot change it.
  `migrate doctor` warns if a source store has any write scope.

## Step 3 - Configure the tool

### 3a. `stores.json`

Copy the example and edit it:

```bash
cp stores.example.json stores.json      # Windows PowerShell: Copy-Item stores.example.json stores.json
```

```json
{
  "old-store": { "shop": "old-store.myshopify.com", "role": "source",      "allowWrites": false },
  "new-store": { "shop": "new-store.myshopify.com", "role": "destination", "allowWrites": false }
}
```

| Field | Meaning |
|---|---|
| key (`old-store`) | A nickname you choose. You use it in commands (`--from old-store`). |
| `shop` | The store's `.myshopify.com` domain (not the public domain). |
| `role` | `source` (read only) or `destination` (may be written to). |
| `allowWrites` | Must be `true` for a **real** import into that store. Default `false`. Keep it `false` except while importing. |

### 3b. `.env`

Create a file named `.env` in the project folder with two variables per store. The variable name is the
nickname in **UPPER CASE**, with every character that is not a letter or digit replaced by `_`:

```env
# nickname "old-store"  ->  OLD_STORE_...
OLD_STORE_CLIENT_ID=your-read-app-client-id
OLD_STORE_CLIENT_SECRET=your-read-app-client-secret

# nickname "new-store"  ->  NEW_STORE_...
NEW_STORE_CLIENT_ID=your-write-app-client-id
NEW_STORE_CLIENT_SECRET=your-write-app-client-secret
```

`.env`, `stores.json`, `exports/`, `backups/` and `node_modules/` are in `.gitignore`.
**Check that none of them is committed to your repository.**

Access tokens are requested automatically, kept **in memory only**, refreshed when they expire, and
**never written to disk or printed**. Client secrets are never printed either.

## Step 4 - Check the setup (doctor)

```bash
node bin/migrate.js doctor
```

Expected output for each store:

```
old-store  (old-store.myshopify.com, role: source, allowWrites: false)
  OK    config
  OK    credentials found in .env
  OK    token received
  OK    shop query: "Your Shop Name"
  OK    granted scopes (1): read_products
```

Anything wrong is printed as `PROBLEM: <exact reason>`. Fix every problem before continuing.

## Step 5 - Export, dry run, import

Run these from the project folder.

**1. Export from the source store**

```bash
node bin/migrate.js export collections --from old-store
```

You want `Export SUCCESS` and a folder such as `exports/old-store/2026-12-10-093015/`.
`PARTIAL` means something is missing; the reasons are printed. Run the export again.

**2. Validate the export (recommended)**

```bash
node bin/migrate.js validate exports/old-store/2026-12-10-093015
```

**3. Dry run on the destination (changes nothing)**

```bash
node bin/migrate.js import collections --to new-store --dry-run
```

It prints what it **would create**, what it **would update**, and all **warnings**
(for example products that do not exist in the destination yet). Read it carefully.
Tip: **import your products into the destination first**, so manual collections can find them.

**4. Real import**

1. In `stores.json`, set `"allowWrites": true` for the destination store only.
2. Run:
   ```bash
   node bin/migrate.js import collections --to new-store
   ```
3. The tool prints the shop domain and the number of collections it will create and update, then asks
   you to **type the full shop domain** (for example `new-store.myshopify.com`). Anything else cancels
   the import before any change is made.
4. Set `"allowWrites"` back to `false`.
5. Open the destination admin, check a few collections, and publish them to your sales channels
   (see [Limits](#limits-and-known-behaviour)).
6. Read the report `import-report-<store>-<time>.json` (warnings and errors per collection).

You can run the import again safely: existing collections are updated by handle and no duplicates are created.

## Command reference

### `migrate doctor`

For every store in `stores.json`: validates config, finds credentials, gets a token, runs a
`shop { name }` query, lists granted scopes. Prints `OK` or the exact problem. Warns if a `source`
store has any `write_*` scope.

### `migrate export collections --from <nickname>`

Starts one **bulk operation** (a read job), polls until it finishes, downloads the JSONL result and writes:

```
exports/<nickname>/<YYYY-MM-DD-HHmmss>/collections.json   full export (used by default for import)
exports/<nickname>/<YYYY-MM-DD-HHmmss>/collections.csv    same data, editable in a spreadsheet
exports/<nickname>/<YYYY-MM-DD-HHmmss>/manifest.json
```

See [Editing collections in a spreadsheet (CSV)](#editing-collections-in-a-spreadsheet-csv).

Exported per collection: handle, title, description HTML, sort order, template suffix, image (URL, alt text),
SEO (title, description), smart-collection rules (`appliedDisjunctively` and each rule), metafields
(namespace, key, type, value), and for **manual** collections the product **handles in their original order**.

The manifest records the store, time, API version, counts and a `status`:

- `SUCCESS` only if the number of exported collections equals the store's own collection count.
- `PARTIAL` otherwise, with the reasons listed (count mismatch, inexact count, failed bulk job, unreadable rows, duplicate handles).

An existing export folder is **never overwritten**.

### `migrate validate <file>`

`<file>` is an export folder, a `collections.json`, or a `.csv` file. Checks the format, required fields,
smart rules, counts against `manifest.json` (JSON only - a CSV is meant to be edited, so its counts are not
compared), and duplicate handles. Prints `SUCCESS`, `PARTIAL` or `FAILED`.

### `migrate import collections --to <nickname> [--file <path>] [--dry-run]`

| Option | Meaning |
|---|---|
| `--to <nickname>` | Destination store (required). |
| `--file <path>` | Export folder, `collections.json`, or an edited **`.csv`**. Default: the **newest** export folder in `exports/` (any store; the path used is printed). |
| `--dry-run` | Read queries only. Prints would-create, would-update and warnings. Sends **no** changes. |

A real import is refused unless **all** are true:

- the store `role` is `destination`
- `"allowWrites": true` for that store in `stores.json`
- the file was **not** exported from the same shop
- the export file passes validation
- you type the full shop domain when asked (there is no `--yes` option)

`--dry-run` is allowed even when `allowWrites` is `false` (it sends no writes). A `source` store is always refused.

## Editing collections in a spreadsheet (CSV)

Every export also writes `collections.csv` (one row per collection). You can edit it in Excel, Google Sheets
or any editor, delete the rows you do not want, add new rows, and import it:

```bash
node bin/migrate.js validate exports/old-store/<folder>/collections.csv
node bin/migrate.js import collections --to new-store --file exports/old-store/<folder>/collections.csv --dry-run
node bin/migrate.js import collections --to new-store --file exports/old-store/<folder>/collections.csv
```

The import then works exactly as described below: rows are matched by `handle`; only the collections that are
in the CSV are created or updated, so **deleting a row means "do not touch that collection"** (it never deletes
anything in the store). This is the way to import only selected collections.

| Column | Meaning |
|---|---|
| `handle` | Required and unique. The match key. Changing it creates a different collection. |
| `title` | Required. |
| `type` | Required: `manual` or `smart`. |
| `sort_order` | For example `MANUAL`, `BEST_SELLING`, `ALPHA_ASC`, `CREATED_DESC`. |
| `template_suffix` | Theme template suffix, or empty. |
| `description_html` | HTML description. |
| `image_url`, `image_alt` | Collection image URL (must be public) and alt text. |
| `seo_title`, `seo_description` | SEO fields. |
| `applied_disjunctively` | Smart only: `TRUE` = any rule matches, `FALSE` = all rules must match. |
| `rules_json` | Smart only: JSON list of rules, for example `[{"column":"TAG","relation":"EQUALS","condition":"sale"}]`. |
| `product_handles` | Manual only: product handles separated by `\|`, in the order you want. |
| `metafields_json` | JSON list: `[{"namespace":"custom","key":"badge","type":"single_line_text_field","value":"Hot"}]`. |
| `source_shop` | **Keep this column.** It is how the tool refuses to import into the shop the file came from. A CSV without it is refused. |

CSV tips:
- Open the file as UTF-8 (the file has a byte-order mark so Excel does this by default). Save as **CSV UTF-8**,
  not as `.xlsx`.
- Keep the header row. Column order does not matter. Unknown extra columns are ignored.
- Edit the JSON cells carefully; the validator tells you the row number if a cell is not valid JSON.
- Always run `validate` and `--dry-run` on an edited CSV before the real import.

## How the import behaves

- **Matching:** by **handle**. Found in the destination = update. Not found = create.
- **Backup:** before updating existing collections, their current data is saved to
  `backups/<nickname>/<time>/collections-before.json` so a change can be reversed by hand.
- **Manual collections:** products are looked up in the destination by handle and added in the original
  order. Products that do not exist there become **warnings**, not errors. Products already in the
  destination collection are never removed.
- **Smart collections:** rules are recreated. If a rule needs a metafield definition that does not exist in
  the destination, that collection is **skipped with a warning** (a smart collection with missing rules
  would match the wrong products).
- **Type mismatch:** a collection that is manual in one store and smart in the other is skipped with a warning.
- **Metafields:** copied, except reference types (`*_reference`), which hold ids from the source store and are
  skipped with a warning.
- **Image:** on update, the image is only set if the destination collection has none.
- **Report:** `import-report-<nickname>-<time>.json` is written next to the export file (also for dry runs).
- **Never deletes** anything, in Shopify or locally.

> Updating overwrites the destination collection's title, description, SEO, rules, sort order and metafields
> with the source values. If someone edited those directly in the destination, the edits are replaced
> (the backup file keeps the previous state).

## Safety rules

- All write operations go through **one function**, `writeGraphql()` in `src/api/write.js`. It throws unless:
  the command is `import`, `--dry-run` is not set, the store role is `destination`, and `allowWrites` is `true`.
- `graphql()`, used for everything else, **refuses anything that is not a read query**.
- The only exception is `bulkOperationRunQuery` in `src/export/bulk.js`, which starts a **read** job.
- There are **no delete operations** anywhere in the project.
- `scripts/safety-check.js` runs as part of `npm test`. It fails if any file in `src/` or `bin/` other than
  `src/api/write.js` contains a write operation (except that one bulk read), if a delete operation exists, or if
  other code uses the raw transport.
- A real import needs an explicit `allowWrites: true`, a typed shop-domain confirmation, and a backup of
  everything it is about to update.
- Tests use a **fake `fetch`** and never call a real store.

## Files and folders

```
bin/migrate.js            CLI entry point
src/auth.js               login (client credentials); token kept in memory only
src/api/                  graphql(), writeGraphql(), throttling and retries
src/export/               bulk export of collections (JSON + CSV)
src/csv.js                small CSV reader/writer
src/collections-csv.js    collections <-> CSV conversion
src/import/               read lookups, plan (dry run), import
src/commands/index.js     doctor / export / import / validate
src/validate.js           export file validation
scripts/safety-check.js   write-safety check (runs in npm test)
test/                     automated tests (fake Shopify)
stores.json               your stores (not committed)
.env                      your credentials (not committed)
exports/                  export results (not committed)
backups/                  pre-update backups (not committed)
```

## Exit codes

| Command | 0 | 1 | 2 | 3 |
|---|---|---|---|---|
| `export` | `SUCCESS` | error | `PARTIAL` | - |
| `import` | done | refused / fatal error | finished, some collections failed | - |
| `validate` | `SUCCESS` | - | `PARTIAL` | `FAILED` |
| `doctor` | all OK | a problem found | - | - |

## Troubleshooting

| Message | What to do |
|---|---|
| `stores.json not found` | Copy `stores.example.json` to `stores.json` and edit it. |
| `Missing in .env: OLD_STORE_CLIENT_ID, ...` | Add the named variables to `.env` (see [3b](#3b-env)). |
| `Token request ... failed with HTTP 4xx` | Wrong client ID/secret, app not installed on that store, or the app and store are in different organizations. |
| `Unknown store nickname` | The `--from`/`--to` value must be a key in `stores.json`. |
| `Refusing to import: ... role "source"` | You used a source store with `--to`. Use the destination nickname. |
| `... "allowWrites": false` | Set `allowWrites` to `true` on the destination for a real import. |
| `... same shop as ...` | The export file came from the shop you are importing into. |
| `Confirmation did not match` | Type the full shop domain exactly. Nothing was changed. |
| `Export PARTIAL` | Read the reasons (usually collections created/deleted during the export). Export again. |
| `bulk operation already in progress` | Shopify allows one bulk query per store at a time. Wait and retry. |
| Import warns about missing products | Import the products into the destination first, then run the import again. |
| `kept throttling requests` | Shopify rate limit. The tool already waits and retries; try again later. |

## Limits and known behaviour

**Scope**

- **Collections only.** Products, files, pages, blogs, menus, redirects and other resources are not migrated yet.
- **No selection options yet.** Export always exports **all** collections; import imports **every** collection in
  the file. There is no `--handles`, `--type` or "only new" option yet. To import only some collections, delete the
  other rows in the CSV (see [CSV](#editing-collections-in-a-spreadsheet-csv)). Because import matches by handle,
  every collection in the file that already exists is **updated**.
- **CSV limits:** spreadsheets cap a cell at about 32,000 characters (very long descriptions can be cut off when
  saved from Excel), may rewrite values that look like numbers or dates, and treat text starting with `=`, `+`, `-`
  or `@` as a formula. Check the dry run output before importing an edited CSV.
- Only one store pair at a time; no scheduling or incremental sync.

**Data that is not or only partly copied**

- Collections created through the API are **not published** to sales channels. Publish them in the Shopify admin.
- Manual collection products must **already exist in the destination** (matched by handle). Missing ones are
  only reported as warnings.
- The original product order is applied on a best-effort basis. Shopify reorders asynchronously, and products
  that already sit in the destination collection stay where they are.
- Products are never **removed** from a destination collection, and collections are never deleted.
- Reference-type metafields (`*_reference`) are not copied; their ids belong to the source store.
- Smart collections that depend on a **metafield definition** missing in the destination are skipped.
- Metafields in the pre-update backup are limited to the first 100 per collection.
- Images are set only if the destination collection has none; changed source images are not re-uploaded.
- Apps, translations and Markets-specific content on collections are not copied.

**Shopify platform limits**

- Bulk exports run **one at a time per store** and can take a few minutes on large stores.
- Large imports are rate limited. The client reads `extensions.cost`, waits and retries on throttling, and
  retries network errors 3 times with backoff - big imports are still slow by design.
- The client credentials login works only when the app and the store are in the **same organization**.
  Tokens last about 24 hours and are refreshed automatically.

**Quality**

- Automated tests use a **fake store**. Always run `--dry-run` first and review the output and the report.
- Test on a development store before using it on a production store.

## Development and tests

```bash
npm test          # safety check + all tests
npm run safety-check
```

The safety check and tests must pass before any change is merged. When adding a new resource type, follow the
same pattern: export -> validate -> dry run -> import, with all writes going through `writeGraphql()`.