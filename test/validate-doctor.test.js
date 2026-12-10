import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateCommand, doctorCommand } from '../src/commands/index.js';
import { createFakeShop, makeDeps, sampleCollections, tmpDir, writeExportFolder, writeStores } from './helpers.js';

test('validate: SUCCESS -> exit 0', () => {
  const root = tmpDir();
  const folder = writeExportFolder(root);
  const deps = makeDeps(root);
  assert.equal(validateCommand(deps, folder), 0);
  assert.equal(deps.logs.at(-1), 'SUCCESS');
  assert.equal(validateCommand(makeDeps(root), path.join(folder, 'collections.json')), 0);
});

test('validate: PARTIAL -> exit 2 (manifest says PARTIAL, or manifest missing)', () => {
  const root = tmpDir();
  const folder = writeExportFolder(root, { status: 'PARTIAL' });
  assert.equal(validateCommand(makeDeps(root), folder), 2);
  fs.rmSync(path.join(folder, 'manifest.json'));
  const deps = makeDeps(root);
  assert.equal(validateCommand(deps, folder), 2);
  assert.match(deps.logs.join('\n'), /manifest.json is missing/);
});

test('validate: FAILED -> exit 3 for duplicate handles, count mismatch, bad format, missing file', () => {
  const root = tmpDir();
  const dup = sampleCollections();
  dup[1].handle = 'summer';
  const d = makeDeps(root);
  assert.equal(validateCommand(d, writeExportFolder(root, { stamp: 'a', collections: dup })), 3);
  assert.match(d.logs.join('\n'), /Duplicate handle "summer"/);

  const mismatch = writeExportFolder(root, { stamp: 'b' });
  const mp = path.join(mismatch, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
  m.counts.collections = 9;
  fs.writeFileSync(mp, JSON.stringify(m));
  const d2 = makeDeps(root);
  assert.equal(validateCommand(d2, mismatch), 3);
  assert.match(d2.logs.join('\n'), /manifest says 9 collections, file has 2/);

  fs.writeFileSync(path.join(root, 'bad.json'), '{"hello":1}');
  assert.equal(validateCommand(makeDeps(root), path.join(root, 'bad.json')), 3);
  fs.writeFileSync(path.join(root, 'broken.json'), 'not json');
  assert.equal(validateCommand(makeDeps(root), path.join(root, 'broken.json')), 3);
  assert.equal(validateCommand(makeDeps(root), path.join(root, 'nope.json')), 3);
});

test('validate: a smart collection without rules is FAILED', () => {
  const root = tmpDir();
  const cols = sampleCollections();
  cols[1].ruleSet = { appliedDisjunctively: false, rules: [] };
  assert.equal(validateCommand(makeDeps(root), writeExportFolder(root, { collections: cols })), 3);
});

function doctorSetup(scopes) {
  const root = tmpDir();
  writeStores(root, {
    old: { shop: 'old.myshopify.com', role: 'source', allowWrites: false },
    new: { shop: 'new.myshopify.com', role: 'destination', allowWrites: true },
  });
  const fakes = { 'old.myshopify.com': createFakeShop({ shop: 'old.myshopify.com', scopes: scopes.old }), 'new.myshopify.com': createFakeShop({ shop: 'new.myshopify.com', scopes: scopes.new }) };
  const deps = makeDeps(root, null, { env: { OLD_CLIENT_ID: 'a', OLD_CLIENT_SECRET: 'sec-old', NEW_CLIENT_ID: 'b', NEW_CLIENT_SECRET: 'sec-new' } });
  deps.fetch = (url, init) => fakes[new URL(url).host].fetch(url, init);
  return { deps, fakes };
}

test('doctor: prints scopes, warns when a source store has a write scope, never prints secrets or tokens', async () => {
  const { deps } = doctorSetup({ old: ['read_products', 'write_products'], new: ['read_products', 'write_products'] });
  const code = await doctorCommand(deps);
  assert.equal(code, 0);
  const out = deps.logs.join('\n');
  assert.match(out, /granted scopes \(2\): read_products, write_products/);
  assert.match(out, /WARNING: this is a "source" store but the app has write scopes: write_products/);
  assert.match(out, /shop query: "Fake Shop"/);
  assert.ok(!out.includes('sec-old') && !out.includes('sec-new') && !out.includes('tok-'));
});

test('doctor: no warning for a read-only source', async () => {
  const { deps } = doctorSetup({ old: ['read_products'], new: ['read_products', 'write_products'] });
  assert.equal(await doctorCommand(deps), 0);
  assert.ok(!deps.logs.join('\n').includes('WARNING'));
});

test('doctor: reports the exact problem for missing credentials and bad config', async () => {
  const root = tmpDir();
  writeStores(root, { a: { shop: 'a.myshopify.com', role: 'source' }, b: { shop: 'nope', role: 'weird', allowWrites: 'yes' } });
  const deps = makeDeps(root, null, { env: { A_CLIENT_ID: 'x' } });
  assert.equal(await doctorCommand(deps), 1);
  const out = deps.logs.join('\n');
  assert.match(out, /PROBLEM: Missing in .env: A_CLIENT_SECRET/);
  assert.match(out, /PROBLEM: "shop" must look like xxx\.myshopify\.com/);
  assert.match(out, /PROBLEM: "role" must be/);
  assert.match(out, /PROBLEM: "allowWrites" must be true or false/);
});
