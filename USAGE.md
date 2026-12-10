# How to use `migrate` on your stores (step by step)

Goal: copy collections from an **old store** (source) to a **new store** (destination).
Nothing is changed in the old store. Nothing is ever deleted.

## Step 1. Install

```
cd d:\shopify-migrate
npm install
npm test
```
`npm test` should end with `pass 49` and `fail 0`.

## Step 2. Create an app for each store

The tool logs in with a **client ID** and **client secret** (client credentials grant).
In the Shopify Dev Dashboard (or your store's custom app settings):

| Store | App scopes to give | Why |
|---|---|---|
| Old store (source) | `read_products` only | The tool only reads here. |
| New store (destination) | `read_products` and `write_products` | The tool creates and updates collections here. |

Install each app on its store. Copy the client ID and client secret.
Note: the client credentials login only works for apps and stores that belong to the same
organization. If `doctor` says the token request failed, check this first.

## Step 3. Create `stores.json`

Copy `stores.example.json` to `stores.json` and edit it:

```json
{
  "old-store": { "shop": "old-store.myshopify.com", "role": "source",      "allowWrites": false },
  "new-store": { "shop": "new-store.myshopify.com", "role": "destination", "allowWrites": false }
}
```
- Use the `.myshopify.com` domain, not your public domain.
- Keep `allowWrites` as `false` for now.

## Step 4. Create `.env`

In the same folder, create a file named `.env`. Use the nickname in UPPER CASE.
Characters that are not letters or digits become `_` (so `old-store` becomes `OLD_STORE`).

```
OLD_STORE_CLIENT_ID=paste-id-here
OLD_STORE_CLIENT_SECRET=paste-secret-here
NEW_STORE_CLIENT_ID=paste-id-here
NEW_STORE_CLIENT_SECRET=paste-secret-here
```
Never share this file. It is already in `.gitignore`.

## Step 5. Check everything works

```
node bin/migrate.js doctor
```
For each store you should see `OK` lines: config, credentials, token, shop name, and the list of scopes.
- If a line says `PROBLEM:`, it tells you what to fix.
- If the old store shows `WARNING ... write scopes`, remove the write scopes from that app.

## Step 6. Export collections from the old store

```
node bin/migrate.js export collections --from old-store
```
It prints a folder like `exports\old-store\2026-12-10-093015\` with two files:
`collections.json` and `manifest.json`.
- `Export SUCCESS` means the number of collections matches the store's own count.
- `Export PARTIAL` means something is missing. The reasons are printed. Run it again.

## Step 7. Validate the export (optional but recommended)

```
node bin/migrate.js validate exports\old-store\<folder-name>
```
Result `SUCCESS` (exit 0), `PARTIAL` (exit 2), or `FAILED` (exit 3).

## Step 8. Dry run on the new store (changes nothing)

```
node bin/migrate.js import collections --to new-store --dry-run
```
It reads the new store and prints:
- **Would create**: collections that do not exist yet
- **Would update**: collections with the same handle
- **Warnings**: for example products that do not exist in the new store yet

Read it carefully. Tip: import your **products first**, so manual collections can find them.
A report file is saved next to the export.

## Step 9. Do the real import

1. In `stores.json`, set `"allowWrites": true` for **new-store** only.
2. Run:
   ```
   node bin/migrate.js import collections --to new-store
   ```
3. It shows the shop domain and how many collections it will create and update.
   Type the full shop domain (for example `new-store.myshopify.com`) and press Enter.
4. Before it updates any existing collection, it saves their old data to
   `backups\new-store\<time>\collections-before.json`.
5. When it finishes, it prints the path of `import-report-new-store-<time>.json`.
6. Set `"allowWrites"` back to `false`.

You can run the import twice safely. The second run updates by handle and creates no duplicates.

To import a specific export instead of the newest one, add `--file exports\old-store\<folder-name>`.

## Step 10. After the import

- Open the new store admin and check a few collections.
- New collections are **not published** to sales channels. Publish them in the admin.
- Open the import report and read the `warnings` and `errors` lists.

## When the tool refuses

| Message | What to do |
|---|---|
| `role "source"` | You used a source store with `--to`. Use the destination nickname. |
| `"allowWrites": false` | Set it to `true` on the destination (real import only). |
| `same shop` | The file came from the same shop you are importing into. |
| `Confirmation did not match` | Type the full shop domain exactly. Nothing was changed. |
| `Missing in .env: ...` | Add the named variables to `.env`. |

## Quick command list

```
node bin/migrate.js doctor
node bin/migrate.js export collections --from <nickname>
node bin/migrate.js validate <folder-or-collections.json>
node bin/migrate.js import collections --to <nickname> --dry-run
node bin/migrate.js import collections --to <nickname> [--file <path>]
```
