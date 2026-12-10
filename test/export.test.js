import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mapBulkLines } from '../src/export/mapper.js';
import { runExport } from '../src/export/index.js';
import { createClient } from '../src/api/client.js';
import { createFakeShop, noSleep, tmpDir } from './helpers.js';

const C = (n) => `gid://shopify/Collection/${n}`;
const bulkLines = () => [
  { id: C(1), handle: 'summer', title: 'Summer', descriptionHtml: '<p>x</p>', sortOrder: 'MANUAL', templateSuffix: null, image: { url: 'https://cdn/a.jpg', altText: 'A' }, seo: { title: 'T', description: 'D' }, ruleSet: null },
  { id: 'gid://shopify/Metafield/9', __parentId: C(1), namespace: 'custom', key: 'badge', type: 'single_line_text_field', value: 'Hot' },
  { id: 'gid://shopify/Product/20', __parentId: C(1), handle: 'tee' },
  { id: 'gid://shopify/Product/10', __parentId: C(1), handle: 'hat' },
  {
    id: C(2), handle: 'sale', title: 'Sale', descriptionHtml: '', sortOrder: 'BEST_SELLING', templateSuffix: 'wide', image: null, seo: { title: null, description: null },
    ruleSet: { appliedDisjunctively: true, rules: [
      { column: 'TAG', relation: 'EQUALS', condition: 'sale', conditionObject: null },
      { column: 'PRODUCT_METAFIELD_DEFINITION', relation: 'EQUALS', condition: 'blue', conditionObject: { __typename: 'CollectionRuleMetafieldCondition', metafieldDefinition: { id: 'gid://shopify/MetafieldDefinition/5', namespace: 'custom', key: 'color', ownerType: 'PRODUCT' } } },
    ] },
  },
];

test('mapper: builds manual and smart records, keeps product order and metafields', () => {
  const { collections, problems, counts } = mapBulkLines(bulkLines());
  assert.deepEqual(problems, []);
  assert.deepEqual(counts, { manual: 1, smart: 1 });
  const [summer, sale] = collections;
  assert.equal(summer.type, 'manual');
  assert.deepEqual(summer.productHandles, ['tee', 'hat']); // file order, not alphabetical
  assert.deepEqual(summer.metafields, [{ namespace: 'custom', key: 'badge', type: 'single_line_text_field', value: 'Hot' }]);
  assert.deepEqual(summer.image, { url: 'https://cdn/a.jpg', altText: 'A' });
  assert.deepEqual(summer.seo, { title: 'T', description: 'D' });
  assert.equal(summer.ruleSet, null);
  assert.equal(sale.type, 'smart');
  assert.equal(sale.productHandles, undefined);
  assert.equal(sale.ruleSet.appliedDisjunctively, true);
  assert.equal(sale.templateSuffix, 'wide');
  assert.deepEqual(sale.ruleSet.rules[1].metafieldDefinition, { namespace: 'custom', key: 'color', ownerType: 'PRODUCT' });
});

test('mapper: reports orphan rows and duplicate handles', () => {
  const lines = [...bulkLines(), { id: 'gid://shopify/Product/1', __parentId: C(999), handle: 'lost' }, { ...bulkLines()[0], id: C(3) }];
  const { problems } = mapBulkLines(lines);
  assert.ok(problems.some((p) => /no matching collection/.test(p)));
  assert.ok(problems.some((p) => /duplicate handles.*summer/.test(p)));
});

function setup(fakeOpts = {}) {
  const root = tmpDir();
  const fake = createFakeShop({ shop: 'old.myshopify.com', collections: [{ handle: 'summer' }, { handle: 'sale' }], ...fakeOpts });
  fake.state.bulkLines = bulkLines();
  const client = createClient({
    nickname: 'old', store: { shop: 'old.myshopify.com', role: 'source', allowWrites: false },
    credentials: { clientId: 'id', clientSecret: 'secret' }, command: 'export', fetchImpl: fake.fetch, sleep: noSleep,
  });
  const run = () => runExport({ client, rootDir: root, now: () => new Date(2026, 11, 10, 9, 30, 15), sleep: noSleep });
  return { root, fake, run };
}

test('export: SUCCESS when exported count equals the store count; writes both files', async () => {
  const { root, fake, run } = setup();
  const r = await run();
  assert.equal(r.status, 'SUCCESS');
  assert.equal(path.basename(r.folder), '2026-12-10-093015');
  const manifest = JSON.parse(fs.readFileSync(path.join(r.folder, 'manifest.json'), 'utf8'));
  const data = JSON.parse(fs.readFileSync(path.join(r.folder, 'collections.json'), 'utf8'));
  assert.equal(manifest.status, 'SUCCESS');
  assert.deepEqual(manifest.counts, { collections: 2, manual: 1, smart: 1, storeReported: 2 });
  assert.equal(manifest.store, 'old');
  assert.equal(data.source.shop, 'old.myshopify.com');
  assert.equal(data.collections.length, 2);
  assert.ok(r.folder.startsWith(path.join(root, 'exports', 'old')));
  // the only write operation sent is the bulk read job
  const writes = fake.sentWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0].query, /bulkOperationRunQuery/);
  assert.ok(!/collectionCreate|collectionUpdate|Delete/.test(writes[0].query));
});

test('export: PARTIAL (never SUCCESS) when the counts differ', async () => {
  const { fake, run } = setup();
  fake.state.reportedCount = 5;
  const r = await run();
  assert.equal(r.status, 'PARTIAL');
  assert.match(r.reasons.join(' '), /Exported 2 collection\(s\) but the store reports 5/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.folder, 'manifest.json'), 'utf8')).status, 'PARTIAL');
});

test('export: PARTIAL when the count is not exact', async () => {
  const { fake, run } = setup();
  fake.state.precision = 'AT_LEAST';
  assert.equal((await run()).status, 'PARTIAL');
});

test('export: a failed bulk job with partial data is PARTIAL; without data nothing is written', async () => {
  const a = setup();
  a.fake.state.bulkStatus = 'FAILED';
  const r = await a.run();
  assert.equal(r.status, 'PARTIAL');
  assert.match(r.reasons[0], /FAILED/);

  const b = setup();
  b.fake.state.bulkStatus = 'FAILED';
  const orig = b.fake.fetch;
  b.fake.fetch = async (url, init) => {
    const res = await orig(url, init);
    if (String(url).includes('graphql') && JSON.parse(init.body).query.includes('BulkStatus')) {
      const body = await res.json();
      body.data.node.partialDataUrl = null;
      return { ...res, json: async () => body };
    }
    return res;
  };
  const client = createClient({ nickname: 'old', store: { shop: 'old.myshopify.com', role: 'source', allowWrites: false }, credentials: { clientId: 'i', clientSecret: 's' }, command: 'export', fetchImpl: b.fake.fetch, sleep: noSleep });
  await assert.rejects(runExport({ client, rootDir: b.root, sleep: noSleep }), /no partial data/);
  assert.ok(!fs.existsSync(path.join(b.root, 'exports')));
});

test('export: never overwrites an existing export folder', async () => {
  const { root, run } = setup();
  await run();
  const before = fs.readFileSync(path.join(root, 'exports', 'old', '2026-12-10-093015', 'collections.json'), 'utf8');
  await assert.rejects(run(), /already exists, not overwriting/);
  assert.equal(fs.readFileSync(path.join(root, 'exports', 'old', '2026-12-10-093015', 'collections.json'), 'utf8'), before);
});

test('export: bulk start is refused from any command other than export', async () => {
  const { fake } = setup();
  const client = createClient({ nickname: 'old', store: { shop: 'old.myshopify.com', role: 'source', allowWrites: false }, credentials: { clientId: 'i', clientSecret: 's' }, command: 'import', fetchImpl: fake.fetch, sleep: noSleep });
  await assert.rejects(runExport({ client, rootDir: tmpDir(), sleep: noSleep }), /only start from the "export" command/);
  assert.equal(fake.sentWrites().length, 0);
});
