import fs from 'node:fs';
import path from 'node:path';
import { COLLECTIONS_FORMAT } from './constants.js';
import { csvToData } from './collections-csv.js';

/** Accepts a collections.json path or an export folder. */
export function resolveExportFile(input) {
  let p = path.resolve(input);
  try {
    if (fs.statSync(p).isDirectory()) p = path.join(p, 'collections.json');
  } catch {
    /* handled by the caller when reading */
  }
  return p;
}

/**
 * Check an export file. status: SUCCESS | PARTIAL | FAILED.
 *  FAILED  = the file cannot be trusted (bad format, wrong counts, duplicate handles ...)
 *  PARTIAL = usable, but the export was incomplete or cannot be fully checked
 */
export function validateCollectionsFile(input) {
  const file = resolveExportFile(input);
  const errors = [];
  const warnings = [];
  const result = (data = null) => ({
    status: errors.length ? 'FAILED' : warnings.length ? 'PARTIAL' : 'SUCCESS',
    errors,
    warnings,
    file,
    data,
    counts: data && Array.isArray(data.collections) ? countTypes(data.collections) : null,
  });

  const isCsv = /\.csv$/i.test(file);
  let data;
  if (isCsv) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      errors.push(e.code === 'ENOENT' ? `File not found: ${file}` : `Cannot read ${file}: ${e.message}`);
      return result();
    }
    const parsed = csvToData(text);
    errors.push(...parsed.errors);
    if (!parsed.data) return result();
    data = parsed.data;
  } else {
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      errors.push(e.code === 'ENOENT' ? `File not found: ${file}` : `Cannot read ${file} as JSON: ${e.message}`);
      return result();
    }
    if (!data || typeof data !== 'object' || data.format !== COLLECTIONS_FORMAT) {
      errors.push(`Not a collections export (format should be "${COLLECTIONS_FORMAT}").`);
      return result();
    }
  }
  if (!data.source || typeof data.source.shop !== 'string' || !data.source.shop) {
    errors.push(
      isCsv
        ? 'The "source_shop" column is empty or missing, so the source store cannot be checked. Keep that column from the export.'
        : 'source.shop is missing, so the source store cannot be checked.',
    );
  }
  if (!Array.isArray(data.collections)) {
    errors.push('"collections" must be a list.');
    return result(data);
  }

  const seen = new Map();
  data.collections.forEach((c, i) => {
    const label = c && c.handle ? `collection "${c.handle}"` : `collection #${i + 1}`;
    if (!c || typeof c !== 'object') {
      errors.push(`${label}: not an object`);
      return;
    }
    if (typeof c.handle !== 'string' || !c.handle) errors.push(`${label}: missing handle`);
    if (typeof c.title !== 'string' || !c.title) errors.push(`${label}: missing title`);
    if (c.type !== 'manual' && c.type !== 'smart') errors.push(`${label}: type must be "manual" or "smart"`);
    if (c.type === 'smart') {
      if (!c.ruleSet || !Array.isArray(c.ruleSet.rules) || c.ruleSet.rules.length === 0) {
        errors.push(`${label}: smart collection has no rules`);
      }
    }
    if (c.type === 'manual' && !Array.isArray(c.productHandles)) {
      warnings.push(`${label}: manual collection has no productHandles list`);
    }
    if (!Array.isArray(c.metafields)) errors.push(`${label}: "metafields" must be a list`);
    if (typeof c.handle === 'string' && c.handle) seen.set(c.handle, (seen.get(c.handle) || 0) + 1);
  });
  for (const [handle, n] of seen) {
    if (n > 1) errors.push(`Duplicate handle "${handle}" appears ${n} times.`);
  }

  // Compare with manifest.json next to the file. A CSV is meant to be edited, so its counts are not compared.
  const manifestPath = path.join(path.dirname(file), 'manifest.json');
  let manifest = null;
  if (!isCsv) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (e) {
      warnings.push(
        e.code === 'ENOENT'
          ? 'manifest.json is missing, so the counts cannot be checked.'
          : `manifest.json cannot be read: ${e.message}`,
      );
    }
  }
  if (manifest) {
    const counts = countTypes(data.collections);
    if (manifest.counts) {
      if (manifest.counts.collections !== data.collections.length) {
        errors.push(`Count mismatch: manifest says ${manifest.counts.collections} collections, file has ${data.collections.length}.`);
      }
      if (manifest.counts.manual !== undefined && manifest.counts.manual !== counts.manual) {
        errors.push(`Count mismatch: manifest says ${manifest.counts.manual} manual, file has ${counts.manual}.`);
      }
      if (manifest.counts.smart !== undefined && manifest.counts.smart !== counts.smart) {
        errors.push(`Count mismatch: manifest says ${manifest.counts.smart} smart, file has ${counts.smart}.`);
      }
    } else {
      warnings.push('manifest.json has no counts.');
    }
    if (manifest.status === 'PARTIAL') {
      warnings.push(`The export was PARTIAL: ${(manifest.reasons || []).join('; ') || 'no reason given'}`);
    } else if (manifest.status !== 'SUCCESS') {
      errors.push(`manifest.json status is "${manifest.status}", expected SUCCESS or PARTIAL.`);
    }
    if (manifest.shop && data.source && manifest.shop !== data.source.shop) {
      errors.push('manifest.json shop does not match the shop inside collections.json.');
    }
  }
  return result(data);
}

function countTypes(collections) {
  let manual = 0;
  let smart = 0;
  for (const c of collections) {
    if (c && c.type === 'smart') smart += 1;
    else if (c && c.type === 'manual') manual += 1;
  }
  return { collections: collections.length, manual, smart };
}

export const EXIT_CODES = { SUCCESS: 0, PARTIAL: 2, FAILED: 3 };
