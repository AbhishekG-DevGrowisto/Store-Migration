import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseCsv, stringifyCsv } from '../src/csv.js';
import { collectionsToCsv, csvToData, CSV_COLUMNS } from '../src/collections-csv.js';
import { importCollectionsCommand, validateCommand } from '../src/commands/index.js';
import { runExport } from '../src/export/index.js';
import { createClient } from '../src/api/client.js';
import { createFakeShop, makeDeps, noSleep, sampleCollections, tmpDir, writeExportFolder, writeStores } from './helpers.js';

test('csv: quotes, commas, newlines, and double quotes survive a round trip', () => {
  const rows = [['a', 'b,c', 'say "hi"', 'line1\nline2', ' padded ', '', 'é ü 日本']];
  const text = stringifyCsv(rows);
  assert.ok(text.startsWith('﻿'), 'BOM for Excel');
  assert.deepEqual(parseCsv(text), rows);
});

test('csv: parses CRLF, LF, a missing final newline, blank lines, and a BOM', () => {
  assert.deepEqual(parseCsv('a,b\r\n1,2\r\n\r\n3,4'), [['a', 'b'], ['1', '2'], ['3', '4']]);
  assert.deepEqual(parseCsv('﻿a,b\n"x\r\ny",z\n'), [['a', 'b'], ['x\r\ny', 'z']]);
  assert.deepEqual(parseCsv('a,,\n'), [['a', '', '']]);
  assert.throws(() => parseCsv('a,"open'), /never closed/);
});

const exportData = () => ({
  format: 'shopify-migrate/collections', version: 1, source: { nickname: 'old', shop: 'old.myshopify.com' },
  collections: sampleCollections(),
});

test('collections csv: JSON -> CSV -> data keeps every copied field', () => {
  const data = exportData();
  data.collections[0].descriptionHtml = '<p class="x">Hot, "very"</p>\n<p>2</p>';
  const csv = collectionsToCsv(data);
  assert.deepEqual(parseCsv(csv)[0], CSV_COLUMNS);
  const { data: back, errors } = csvToData(csv);
  assert.deepEqual(errors, []);
  assert.equal(back.source.shop, 'old.myshopify.com');
  for (let i = 0; i < data.collections.length; i++) {
    const { sourceId, ...expected } = data.collections[i];
    assert.deepEqual(back.collections[i], expected);
  }
});

test('collections csv: bad JSON cells, missing columns, empty file are reported', () => {
  const bad = ['handle,title,type,rules_json,source_shop', 'x,X,smart,{oops,old.myshopify.com'].join('\n');
  assert.match(csvToData(bad).errors.join(' '), /Row 2 \("x"\): rules_json is not a valid JSON list/);
  assert.match(csvToData('handle,title\nx,X').errors[0], /missing required column\(s\): type/);
  assert.match(csvToData('').errors[0], /empty/);
  const two = 'handle,title,type,source_shop\na,A,manual,one.myshopify.com\nb,B,manual,two.myshopify.com';
  assert.match(csvToData(two).errors.join(' '), /different values/);
});

test('collections csv: hand-typed sort_order and boolean spellings are normalised', () => {
  const text = 'handle,title,type,sort_order,applied_disjunctively,rules_json,source_shop\n' +
    's,S,smart,best selling,yes,"[{""column"":""TAG"",""relation"":""EQUALS"",""condition"":""x""}]",o.myshopify.com';
  const { data, errors } = csvToData(text);
  assert.deepEqual(errors, []);
  assert.equal(data.collections[0].sortOrder, 'BEST_SELLING');
  assert.equal(data.collections[0].ruleSet.appliedDisjunctively, true);
});

test('export: also writes an editable collections.csv that reads back to the same collections', async () => {
  const root = tmpDir();
  const fake = createFakeShop({ shop: 'old.myshopify.com', collections: [{ handle: 'summer' }, { handle: 'sale' }] });
  const C = (n) => `gid://shopify/Collection/${n}`;
  fake.state.bulkLines = [
    { id: C(1), handle: 'summer', title: 'Summer, "hot"', descriptionHtml: '', sortOrder: 'MANUAL', templateSuffix: null, image: null, seo: { title: null, description: null }, ruleSet: null },
    { id: 'gid://shopify/Product/2', __parentId: C(1), handle: 'tee' },
    { id: 'gid://shopify/Product/1', __parentId: C(1), handle: 'hat' },
    { id: C(2), handle: 'sale', title: 'Sale', descriptionHtml: '', sortOrder: 'BEST_SELLING', templateSuffix: null, image: null, seo: { title: null, description: null }, ruleSet: { appliedDisjunctively: true, rules: [{ column: 'TAG', relation: 'EQUALS', condition: 'sale', conditionObject: null }] } },
  ];
  const client = createClient({ nickname: 'old', store: { shop: 'old.myshopify.com', role: 'source', allowWrites: false }, credentials: { clientId: 'i', clientSecret: 's' }, command: 'export', fetchImpl: fake.fetch, sleep: noSleep });
  const r = await runExport({ client, rootDir: root, sleep: noSleep });
  const csvPath = path.join(r.folder, 'collections.csv');
  assert.ok(fs.existsSync(csvPath));
  const json = JSON.parse(fs.readFileSync(path.join(r.folder, 'collections.json'), 'utf8'));
  const { data, errors } = csvToData(fs.readFileSync(csvPath, 'utf8'));
  assert.deepEqual(errors, []);
  assert.deepEqual(data.collections.map((c) => [c.handle, c.title, c.type, c.productHandles, c.ruleSet]), json.collections.map((c) => [c.handle, c.title, c.type, c.productHandles, c.ruleSet]));
  assert.deepEqual(data.collections[0].productHandles, ['tee', 'hat']);
  assert.equal(r.manifest.files.collectionsCsv, 'collections.csv');
  assert.equal(fake.sentWrites().length, 1, 'still only the bulk read job');
});

function importSetup(csvText) {
  const root = tmpDir();
  writeStores(root, {
    old: { shop: 'old.myshopify.com', role: 'source', allowWrites: false },
    new: { shop: 'new.myshopify.com', role: 'destination', allowWrites: true },
  });
  const folder = writeExportFolder(root);
  const csvPath = path.join(folder, 'edited.csv');
  fs.writeFileSync(csvPath, csvText ?? collectionsToCsv(exportData()));
  const fake = createFakeShop({ shop: 'new.myshopify.com', products: ['tee', 'hat', 'sock'], collections: [{ handle: 'summer', title: 'Old title' }] });
  const deps = makeDeps(root, fake, { env: { NEW_CLIENT_ID: 'a', NEW_CLIENT_SECRET: 'b' }, prompt: async () => 'new.myshopify.com' });
  return { root, csvPath, fake, deps };
}

test('import: an edited CSV updates existing collections and creates new rows, by handle', async () => {
  const data = exportData();
  data.collections[0].title = 'Summer EDITED';
  data.collections.push({ handle: 'brand-new', title: 'Brand New', type: 'manual', descriptionHtml: '', sortOrder: 'MANUAL', templateSuffix: null, image: null, seo: { title: null, description: null }, ruleSet: null, metafields: [], productHandles: ['sock', 'tee'] });
  const { deps, csvPath, fake } = importSetup(collectionsToCsv(data));
  assert.equal(await importCollectionsCommand(deps, { to: 'new', file: csvPath }), 0);
  assert.equal(fake.state.collections.get('summer').title, 'Summer EDITED');
  assert.ok(fake.state.collections.has('sale') && fake.state.collections.has('brand-new'));
  const ids = (h) => fake.state.products.get(h);
  assert.deepEqual(fake.state.collections.get('brand-new').productIds, [ids('sock'), ids('tee')]);
  assert.equal(fake.state.collections.size, 3);
});

test('import: CSV dry run sends zero writes', async () => {
  const { deps, csvPath, fake } = importSetup();
  assert.equal(await importCollectionsCommand(deps, { to: 'new', file: csvPath, dryRun: true }), 0);
  assert.equal(fake.sentWrites().length, 0);
});

test('import: a CSV without source_shop is refused (cannot prove it is not the same shop)', async () => {
  const stripped = collectionsToCsv({ ...exportData(), source: { shop: '' } });
  const { deps, csvPath, fake } = importSetup(stripped);
  await assert.rejects(importCollectionsCommand(deps, { to: 'new', file: csvPath }), /source_shop/);
  assert.equal(fake.calls.length, 0);
});

test('import: a CSV from the same shop is refused', async () => {
  const same = collectionsToCsv({ ...exportData(), source: { shop: 'new.myshopify.com' } });
  const { deps, csvPath, fake } = importSetup(same);
  await assert.rejects(importCollectionsCommand(deps, { to: 'new', file: csvPath }), /same shop/);
  assert.equal(fake.calls.length, 0);
});

test('validate: works on a CSV; duplicate handles and bad JSON are FAILED; edited counts are fine', () => {
  const { csvPath } = importSetup();
  const d = makeDeps(tmpDir());
  assert.equal(validateCommand(d, csvPath), 0);
  const dup = collectionsToCsv({ ...exportData(), collections: [...sampleCollections(), sampleCollections()[0]] });
  const p2 = csvPath.replace('edited', 'dup');
  fs.writeFileSync(p2, dup);
  const d2 = makeDeps(tmpDir());
  assert.equal(validateCommand(d2, p2), 3);
  assert.match(d2.logs.join('\n'), /Duplicate handle "summer"/);
});
