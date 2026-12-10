import fs from 'node:fs';
import path from 'node:path';
import { API_VERSION, TOOL_NAME } from '../constants.js';
import { SafetyError } from '../errors.js';
import { chunk, formatStamp, sameShop } from '../util.js';
import { buildPlan } from './plan.js';

/**
 * Checks that need no network. They run BEFORE any request is made.
 * Throws SafetyError with the exact reason.
 */
export function assertImportAllowed({ nickname, store, dryRun, sourceShop }) {
  if (store.role === 'source') {
    throw new SafetyError(`Refusing to import: "${nickname}" has role "source". Imports are only allowed into a "destination" store.`);
  }
  if (store.role !== 'destination') {
    throw new SafetyError(`Refusing to import: "${nickname}" must have role "destination" (it has "${store.role}").`);
  }
  if (sameShop(sourceShop, store.shop)) {
    throw new SafetyError(`Refusing to import: this file was exported from ${sourceShop}, the same shop as "${nickname}".`);
  }
  if (!dryRun && store.allowWrites !== true) {
    throw new SafetyError(`Refusing to import: "${nickname}" has "allowWrites": false in stores.json. Set it to true on purpose before a real import (you can still use --dry-run).`);
  }
}

/** The newest export folder (by folder name = timestamp) that contains collections.json. */
export function findNewestExport(rootDir) {
  const base = path.join(rootDir, 'exports');
  let best = null;
  let nicknames = [];
  try {
    nicknames = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return null;
  }
  for (const n of nicknames) {
    for (const d of fs.readdirSync(path.join(base, n.name), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const file = path.join(base, n.name, d.name, 'collections.json');
      if (!fs.existsSync(file)) continue;
      if (!best || d.name > best.stamp) best = { stamp: d.name, file };
    }
  }
  return best ? best.file : null;
}

function describe(item) {
  const extra = item.type === 'manual' ? `, ${item.productIds.length} product(s) to place` : '';
  return `${item.handle} (${item.type}${extra})`;
}

export function printPlan(log, { nickname, shop, dryRun, plan }) {
  const { items, totals } = plan;
  log('');
  log(dryRun ? `DRY RUN for "${nickname}" (${shop}). Nothing will be changed.` : `Import plan for "${nickname}" (${shop})`);
  log(`  ${dryRun ? 'Would create' : 'To create'}: ${totals.create}`);
  for (const i of items.filter((x) => x.action === 'create')) log(`    + ${describe(i)}`);
  log(`  ${dryRun ? 'Would update' : 'To update'}: ${totals.update}`);
  for (const i of items.filter((x) => x.action === 'update')) log(`    ~ ${describe(i)}`);
  if (totals.skip) {
    log(`  Skipped: ${totals.skip}`);
    for (const i of items.filter((x) => x.action === 'skip')) log(`    - ${i.handle}`);
  }
  log(`  Warnings: ${totals.warnings}`);
  for (const i of items) for (const w of i.warnings) log(`    ! [${i.handle}] ${w}`);
}

async function executeItem(client, item) {
  const w = client.writes;
  let id = item.existingId;
  if (item.action === 'create') {
    const created = await w.createCollection(item.input);
    id = created.id;
  } else {
    await w.updateCollection(id, item.input);
  }
  let added = 0;
  if (item.type === 'manual') {
    for (const ids of chunk(item.productsToAdd, 250)) {
      await w.addProducts(id, ids);
      added += ids.length;
    }
    // Put the products in the original order (only meaningful for manual sort order).
    if (item.sortOrder === 'MANUAL' && item.productIds.length > 1) {
      const moves = item.productIds.map((pid, i) => ({ id: pid, newPosition: String(i) }));
      for (const part of chunk(moves, 250)) await w.reorderProducts(id, part);
    }
  }
  return { id, productsAdded: added };
}

function writeJsonNew(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
}

/**
 * Import collections. `client` must be built with command "import".
 * `confirm(question)` returns the typed answer (injected so tests can answer).
 */
export async function runImport({ client, data, filePath, rootDir, dryRun, confirm, now = () => new Date(), log = () => {} }) {
  const startedAt = now();
  const stamp = formatStamp(startedAt);
  const plan = await buildPlan(client, data.collections, { log });
  printPlan(log, { nickname: client.nickname, shop: client.shop, dryRun, plan });

  const reportFile = path.join(path.dirname(filePath), `import-report-${client.nickname}-${stamp}.json`);
  const report = {
    tool: TOOL_NAME,
    apiVersion: API_VERSION,
    store: client.nickname,
    shop: client.shop,
    dryRun,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    sourceFile: filePath,
    sourceShop: data.source.shop,
    backupFile: null,
    status: dryRun ? 'DRY_RUN' : 'RUNNING',
    counts: { create: plan.totals.create, update: plan.totals.update, skipped: plan.totals.skip, failed: 0, warnings: plan.totals.warnings },
    results: [],
  };
  const addPlanned = (status) => {
    report.results = plan.items.map((i) => ({
      handle: i.handle,
      type: i.type,
      action: i.action,
      status: i.action === 'skip' ? 'skipped' : status,
      productsToPlace: i.productIds.length,
      productsMissing: i.productsMissing,
      warnings: i.warnings,
      errors: [],
    }));
  };

  if (dryRun) {
    addPlanned('planned');
    report.finishedAt = now().toISOString();
    writeJsonNew(reportFile, report);
    log(`\nReport: ${reportFile}`);
    return { exitCode: 0, report, reportFile };
  }

  const work = plan.items.filter((i) => i.action !== 'skip');
  if (work.length === 0) {
    log('\nNothing to import.');
    addPlanned('planned');
    report.status = 'NOTHING_TO_DO';
    report.finishedAt = now().toISOString();
    writeJsonNew(reportFile, report);
    return { exitCode: 0, report, reportFile };
  }

  log('');
  log(`Shop:        ${client.shop}`);
  log(`To create:   ${plan.totals.create}`);
  log(`To update:   ${plan.totals.update}`);
  const answer = (await confirm(`Type the full shop domain (${client.shop}) to continue: `)).trim();
  if (!sameShop(answer, client.shop)) {
    throw new SafetyError('Confirmation did not match the shop domain. Nothing was changed.');
  }

  // Back up everything we are about to update, BEFORE the first write.
  const toUpdate = plan.items.filter((i) => i.action === 'update' && i.current);
  if (toUpdate.length) {
    const backupFile = path.join(rootDir, 'backups', client.nickname, stamp, 'collections-before.json');
    writeJsonNew(backupFile, {
      tool: TOOL_NAME,
      store: client.nickname,
      shop: client.shop,
      createdAt: now().toISOString(),
      note: 'State of each collection just before this import changed it.',
      collections: toUpdate.map((i) => i.current),
    });
    report.backupFile = backupFile;
    log(`Backup saved: ${backupFile}`);
  }

  let fatal = null;
  for (const item of plan.items) {
    const base = {
      handle: item.handle,
      type: item.type,
      action: item.action,
      productsToPlace: item.productIds.length,
      productsMissing: item.productsMissing,
      warnings: item.warnings,
      errors: [],
    };
    if (item.action === 'skip') {
      report.results.push({ ...base, status: 'skipped' });
      continue;
    }
    try {
      const done = await executeItem(client, item);
      report.results.push({ ...base, status: 'ok', id: done.id, productsAdded: done.productsAdded });
      log(`  ${item.action === 'create' ? 'created' : 'updated'} ${item.handle}`);
    } catch (e) {
      report.results.push({ ...base, status: 'failed', errors: [e.message] });
      report.counts.failed += 1;
      log(`  FAILED ${item.handle}: ${e.message}`);
      if (e instanceof SafetyError) {
        fatal = e;
        break;
      }
    }
  }

  report.finishedAt = now().toISOString();
  report.status = fatal ? 'ABORTED' : report.counts.failed ? 'PARTIAL' : 'SUCCESS';
  writeJsonNew(reportFile, report);
  log(`\nImport ${report.status}. Report: ${reportFile}`);
  if (fatal) throw fatal;
  return { exitCode: report.counts.failed ? 2 : 0, report, reportFile };
}
