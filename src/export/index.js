import fs from 'node:fs';
import path from 'node:path';
import { API_VERSION, COLLECTIONS_FORMAT, COLLECTIONS_FORMAT_VERSION, TOOL_NAME } from '../constants.js';
import { ApiError, MigrateError } from '../errors.js';
import { formatStamp } from '../util.js';
import { collectionsToCsv } from '../collections-csv.js';
import { startBulkQuery, waitForBulk, downloadJsonl } from './bulk.js';
import { COLLECTIONS_BULK_QUERY, COLLECTIONS_COUNT_QUERY } from './queries.js';
import { mapBulkLines } from './mapper.js';

function writeNew(file, text) {
  fs.writeFileSync(file, text, { flag: 'wx' });
}

/**
 * Export all collections from one store into a NEW folder.
 * SUCCESS only when the exported count equals the store's collection count.
 */
export async function runExport({ client, rootDir, now = () => new Date(), sleep, pollMs, log = () => {} }) {
  log(`Starting bulk export on ${client.shop} ...`);
  const op = await startBulkQuery(client, COLLECTIONS_BULK_QUERY);
  const final = await waitForBulk(client, op.id, {
    sleep,
    pollMs,
    onPoll: (o) => log(`  bulk status: ${o.status}${o.objectCount ? ` (${o.objectCount} objects)` : ''}`),
  });

  const reasons = [];
  let url = final.url;
  if (final.status !== 'COMPLETED') {
    reasons.push(`Bulk operation ended with status ${final.status}${final.errorCode ? ` (${final.errorCode})` : ''}`);
    url = final.partialDataUrl || null;
    if (!url) {
      throw new ApiError(`Bulk export failed (${final.status}${final.errorCode ? `, ${final.errorCode}` : ''}) and no partial data is available. Nothing was written.`);
    }
  }

  let lines = [];
  if (url) {
    log('Downloading result ...');
    const dl = await downloadJsonl(client, url);
    lines = dl.lines;
    if (dl.unreadable) reasons.push(`${dl.unreadable} line(s) of the bulk file could not be read`);
  }

  const { collections, problems, counts } = mapBulkLines(lines);
  reasons.push(...problems);

  // Ask for the store's own count AFTER the download, so it is as fresh as possible.
  const countData = await client.graphql(COLLECTIONS_COUNT_QUERY);
  const expected = countData.collectionsCount.count;
  if (countData.collectionsCount.precision !== 'EXACT') {
    reasons.push(`The store's collection count is only "${countData.collectionsCount.precision}", so it cannot be matched exactly`);
  }
  if (collections.length !== expected) {
    reasons.push(`Exported ${collections.length} collection(s) but the store reports ${expected}`);
  }
  const status = reasons.length === 0 ? 'SUCCESS' : 'PARTIAL';

  const when = now();
  const folder = path.join(rootDir, 'exports', client.nickname, formatStamp(when));
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  try {
    fs.mkdirSync(folder); // not recursive: fails if it already exists. We never overwrite.
  } catch (e) {
    if (e.code === 'EEXIST') throw new MigrateError(`Export folder already exists, not overwriting: ${folder}. Wait a second and run again.`);
    throw e;
  }

  const exportedAt = when.toISOString();
  const data = {
    format: COLLECTIONS_FORMAT,
    version: COLLECTIONS_FORMAT_VERSION,
    source: { nickname: client.nickname, shop: client.shop },
    exportedAt,
    collections,
  };
  const manifest = {
    tool: TOOL_NAME,
    store: client.nickname,
    shop: client.shop,
    apiVersion: API_VERSION,
    exportedAt,
    status,
    reasons,
    counts: {
      collections: collections.length,
      manual: counts.manual,
      smart: counts.smart,
      storeReported: expected,
    },
    files: { collections: 'collections.json', collectionsCsv: 'collections.csv' },
    bulkOperation: { id: op.id, status: final.status, objectCount: final.objectCount ?? null },
  };
  writeNew(path.join(folder, 'collections.json'), JSON.stringify(data, null, 2) + '\n');
  writeNew(path.join(folder, 'collections.csv'), collectionsToCsv(data));
  writeNew(path.join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  return { status, reasons, folder, manifest };
}
