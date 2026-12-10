import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { importCollectionsCommand } from '../src/commands/index.js';
import { createFakeShop, makeDeps, tmpDir, writeExportFolder, writeStores, sampleCollections } from './helpers.js';

const ENV = { NEW_CLIENT_ID: 'cid', NEW_CLIENT_SECRET: 'csecret', OLD_CLIENT_ID: 'o', OLD_CLIENT_SECRET: 'o' };

function setup({ destination = {}, fake: fakeOpts = {}, collections } = {}) {
  const root = tmpDir();
  writeStores(root, {
    old: { shop: 'old.myshopify.com', role: 'source', allowWrites: false },
    new: { shop: 'new.myshopify.com', role: 'destination', allowWrites: true, ...destination },
  });
  const folder = writeExportFolder(root, { collections });
  const fake = createFakeShop({ shop: 'new.myshopify.com', products: ['tee', 'hat', 'sock'], ...fakeOpts });
  const answers = [];
  const deps = makeDeps(root, fake, { env: ENV, prompt: async (q) => { answers.push(q); return deps.nextAnswer ?? 'new.myshopify.com'; } });
  return { root, folder, fake, deps, answers };
}

const rec = (fake, handle) => fake.state.collections.get(handle);

test('dry run: reads only, sends ZERO writes, prints would-create / would-update / warnings', async () => {
  const { deps, fake, folder } = setup({ fake: { collections: [{ handle: 'summer', productIds: [] }] } });
  const code = await importCollectionsCommand(deps, { to: 'new', dryRun: true });
  assert.equal(code, 0);
  assert.equal(fake.sentWrites().length, 0, 'no write operations may be sent');
  assert.ok(fake.calls.every((c) => c.kind !== 'graphql' || !/^\s*mutation/.test(c.query)));
  const out = deps.logs.join('\n');
  assert.match(out, /Would create: 1/);
  assert.match(out, /Would update: 1/);
  assert.match(out, /\[summer\] 1 product\(s\) not found in the destination: ghost/);
  assert.ok(!rec(fake, 'sale'), 'nothing was created');
  // a report is written next to the export
  const reports = fs.readdirSync(folder).filter((f) => f.startsWith('import-report-new-'));
  assert.equal(reports.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, reports[0]), 'utf8')).dryRun, true);
});

test('dry run is allowed even when allowWrites is false, and still sends zero writes', async () => {
  const { deps, fake } = setup({ destination: { allowWrites: false } });
  assert.equal(await importCollectionsCommand(deps, { to: 'new', dryRun: true }), 0);
  assert.equal(fake.sentWrites().length, 0);
  assert.match(deps.logs.join('\n'), /allowWrites false/);
});

test('import: creates missing collections by handle, places products in order, skips missing products', async () => {
  const { deps, fake, folder, answers } = setup();
  const code = await importCollectionsCommand(deps, { to: 'new' });
  assert.equal(code, 0);
  assert.match(answers[0], /Type the full shop domain \(new\.myshopify\.com\)/);

  const summer = rec(fake, 'summer');
  assert.equal(summer.title, 'Summer');
  assert.deepEqual(summer.metafields, [{ namespace: 'custom', key: 'badge', type: 'single_line_text_field', value: 'Hot' }]);
  assert.equal(summer.image.url, 'https://cdn.example/a.jpg');
  const ids = (h) => fake.state.products.get(h);
  assert.deepEqual(summer.productIds, [ids('tee'), ids('hat'), ids('sock')]); // original order, "ghost" skipped

  const sale = rec(fake, 'sale');
  assert.deepEqual(sale.ruleSet, { appliedDisjunctively: false, rules: [{ column: 'TAG', relation: 'EQUALS', condition: 'sale' }] });
  assert.equal(sale.templateSuffix, 'wide');

  const report = JSON.parse(fs.readFileSync(path.join(folder, fs.readdirSync(folder).find((f) => f.startsWith('import-report-new-'))), 'utf8'));
  assert.equal(report.status, 'SUCCESS');
  assert.equal(report.dryRun, false);
  assert.deepEqual(report.results.find((r) => r.handle === 'summer').productsMissing, ['ghost']);
  assert.equal(report.backupFile, null); // nothing existed, so nothing to back up
});

test('import: running twice creates no duplicates (second run updates by handle)', async () => {
  const { deps, fake } = setup();
  await importCollectionsCommand(deps, { to: 'new' });
  const createsAfterFirst = fake.calls.filter((c) => /CollectionCreate/.test(c.query || '')).length;
  assert.equal(createsAfterFirst, 2);

  deps.now = () => new Date(2026, 11, 10, 9, 45, 0); // new timestamp -> new report/backup names
  await importCollectionsCommand(deps, { to: 'new' });
  assert.equal(fake.calls.filter((c) => /CollectionCreate/.test(c.query || '')).length, 2, 'no further creates');
  assert.equal(fake.state.collections.size, 2);
  assert.equal(fake.calls.filter((c) => /CollectionUpdate/.test(c.query || '')).length, 2);
  const summer = rec(fake, 'summer');
  assert.equal(new Set(summer.productIds).size, summer.productIds.length, 'products not added twice');
});

test('import: updates an existing collection by handle and saves a backup first', async () => {
  const existing = { handle: 'summer', title: 'Old title', descriptionHtml: 'old', productIds: ['gid://shopify/Product/1'] };
  const { deps, fake, root } = setup({ fake: { collections: [existing] } });
  await importCollectionsCommand(deps, { to: 'new' });

  assert.equal(fake.state.collections.size, 2, 'summer was updated, sale was created');
  assert.equal(rec(fake, 'summer').title, 'Summer');
  assert.equal(fake.calls.filter((c) => /CollectionCreate/.test(c.query || '')).length, 1);

  const backup = path.join(root, 'backups', 'new', '2026-12-10-093015', 'collections-before.json');
  const saved = JSON.parse(fs.readFileSync(backup, 'utf8'));
  assert.equal(saved.collections.length, 1);
  assert.equal(saved.collections[0].title, 'Old title');
  assert.equal(saved.collections[0].descriptionHtml, 'old');

  // the backup existed before the first write was sent
  const firstWrite = fake.calls.findIndex((c) => /^\s*mutation/.test(c.query || ''));
  assert.ok(firstWrite > 0);
});

test('import: the typed confirmation must be the full shop domain, otherwise nothing is written', async () => {
  const { deps, fake } = setup();
  deps.nextAnswer = 'new'; // nickname is NOT enough
  await assert.rejects(importCollectionsCommand(deps, { to: 'new' }), /Confirmation did not match/);
  assert.equal(fake.sentWrites().length, 0);
  assert.equal(fake.state.collections.size, 0);
});

test('import: REFUSED for a source store (nothing sent at all)', async () => {
  const { deps, fake } = setup({ destination: { role: 'source' } });
  await assert.rejects(importCollectionsCommand(deps, { to: 'new' }), /role "source"/);
  await assert.rejects(importCollectionsCommand(deps, { to: 'new', dryRun: true }), /role "source"/);
  assert.equal(fake.calls.length, 0);
});

test('import: REFUSED when allowWrites is false (nothing sent at all)', async () => {
  const { deps, fake } = setup({ destination: { allowWrites: false } });
  await assert.rejects(importCollectionsCommand(deps, { to: 'new' }), /"allowWrites": false/);
  assert.equal(fake.calls.length, 0);
});

test('import: REFUSED when allowWrites is missing from stores.json (defaults to false)', async () => {
  const { deps, fake, root } = setup();
  writeStores(root, { old: { shop: 'old.myshopify.com', role: 'source' }, new: { shop: 'new.myshopify.com', role: 'destination' } });
  await assert.rejects(importCollectionsCommand(deps, { to: 'new' }), /allowWrites/);
  assert.equal(fake.calls.length, 0);
});

test('import: REFUSED into the same shop the file was exported from', async () => {
  const { deps, fake, root } = setup();
  writeStores(root, { old: { shop: 'old.myshopify.com', role: 'source' }, new: { shop: 'OLD.myshopify.com', role: 'destination', allowWrites: true } });
  await assert.rejects(importCollectionsCommand(deps, { to: 'new' }), /same shop/);
  assert.equal(fake.calls.length, 0);
});

test('import: refuses an invalid export file', async () => {
  const { deps, fake, root } = setup();
  const dup = sampleCollections();
  dup[1].handle = 'summer';
  writeExportFolder(root, { stamp: '2026-12-05-000000', collections: dup });
  await assert.rejects(importCollectionsCommand(deps, { to: 'new' }), /not valid[\s\S]*Duplicate handle/);
  assert.equal(fake.calls.length, 0);
});

test('import: default file is the newest export folder; --file overrides', async () => {
  const { deps, root, folder } = setup();
  const newer = writeExportFolder(root, { stamp: '2026-12-09-000000', collections: [sampleCollections()[1]] });
  await importCollectionsCommand(deps, { to: 'new', dryRun: true });
  assert.ok(deps.logs.some((l) => l.includes(path.join(newer, 'collections.json'))));
  deps.logs.length = 0;
  await importCollectionsCommand(deps, { to: 'new', dryRun: true, file: folder });
  assert.match(deps.logs.join('\n'), /Would create: 2/);
});

test('plan: a smart rule that needs a missing metafield definition is skipped with a warning', async () => {
  const smart = { ...sampleCollections()[1], handle: 'colors', ruleSet: { appliedDisjunctively: false, rules: [
    { column: 'PRODUCT_METAFIELD_DEFINITION', relation: 'EQUALS', condition: 'blue', metafieldDefinition: { namespace: 'custom', key: 'color', ownerType: 'PRODUCT' } },
  ] } };
  const { deps, fake } = setup({ collections: [smart] });
  await importCollectionsCommand(deps, { to: 'new' });
  assert.ok(!rec(fake, 'colors'));
  assert.match(deps.logs.join('\n'), /\[colors\] rule PRODUCT_METAFIELD_DEFINITION .* custom\.color, which does not exist/);
});

test('plan: a metafield definition that exists in the destination is mapped to its destination id', async () => {
  const smart = { ...sampleCollections()[1], handle: 'colors', ruleSet: { appliedDisjunctively: false, rules: [
    { column: 'PRODUCT_METAFIELD_DEFINITION', relation: 'EQUALS', condition: 'blue', metafieldDefinition: { namespace: 'custom', key: 'color', ownerType: 'PRODUCT' } },
  ] } };
  const { deps, fake } = setup({ collections: [smart], fake: { definitions: [{ ownerType: 'PRODUCT', namespace: 'custom', key: 'color' }] } });
  await importCollectionsCommand(deps, { to: 'new' });
  assert.equal(rec(fake, 'colors').ruleSet.rules[0].conditionObjectId, 'gid://shopify/MetafieldDefinition/1');
});

test('plan: type mismatch with an existing destination collection is skipped, not converted', async () => {
  const { deps, fake } = setup({ fake: { collections: [{ handle: 'sale', ruleSet: null }] } }); // dest "sale" is manual, file says smart
  await importCollectionsCommand(deps, { to: 'new' });
  assert.match(deps.logs.join('\n'), /\[sale\] skipped: the destination collection is manual/);
  assert.equal(fake.calls.filter((c) => /CollectionUpdate/.test(c.query || '')).length, 0);
});

test('plan: reference metafields are not copied (their ids belong to the source store)', async () => {
  const col = { ...sampleCollections()[0], metafields: [{ namespace: 'custom', key: 'related', type: 'collection_reference', value: 'gid://shopify/Collection/77' }] };
  const { deps, fake } = setup({ collections: [col] });
  await importCollectionsCommand(deps, { to: 'new' });
  assert.deepEqual(rec(fake, 'summer').metafields, []);
  assert.match(deps.logs.join('\n'), /custom\.related \(collection_reference\)/);
});
