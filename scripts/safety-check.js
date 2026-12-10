#!/usr/bin/env node
// Fails (exit 1) if production code breaks the write-safety rules.
// Scans src/ and bin/ (not tests, not README, not this script).
//
//  1. Only src/api/write.js may contain the word "mutation".
//     One exception: src/export/bulk.js, and only for the bulkOperationRunQuery root field.
//  2. No delete operations anywhere (names ending in "Delete", or an HTTP DELETE).
//  3. Only src/api/* and src/export/bulk.js may touch the raw transport.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WRITE_MODULE = 'src/api/write.js';
const BULK_MODULE = 'src/export/bulk.js';
const ALLOWED_BULK_FIELDS = ['bulkOperationRunQuery'];

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.(js|mjs|cjs|json|graphql|gql)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Root fields of every write operation document in `text`. */
function rootFieldsAfterKeyword(text, keywordRe) {
  const results = [];
  let m;
  while ((m = keywordRe.exec(text))) {
    const open = text.indexOf('{', m.index);
    if (open < 0) {
      results.push(['<unparseable>']);
      continue;
    }
    let depth = 0;
    let paren = 0;
    const fields = [];
    for (let i = open; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(') paren++;
      else if (ch === ')') paren--;
      else if (ch === '{' && paren === 0) depth++;
      else if (ch === '}' && paren === 0) {
        depth--;
        if (depth === 0) break;
      } else if (depth === 1 && paren === 0 && /[A-Za-z_]/.test(ch)) {
        const word = /^[A-Za-z_]\w*/.exec(text.slice(i))[0];
        fields.push(word);
        i += word.length - 1;
      }
    }
    results.push(fields);
  }
  return results;
}

const problems = [];
const files = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'bin'))];

for (const abs of files) {
  const rel = path.relative(root, abs).split(path.sep).join('/');
  const text = fs.readFileSync(abs, 'utf8');

  if (rel !== WRITE_MODULE && /mutation/i.test(text)) {
    if (rel !== BULK_MODULE) {
      problems.push(`${rel}: contains the word "mutation". Only ${WRITE_MODULE} may (plus the bulk export in ${BULK_MODULE}).`);
    } else {
      const docs = rootFieldsAfterKeyword(text, /\bmutation\b/g);
      const count = (text.match(/mutation/gi) || []).length;
      if (count !== docs.length) {
        problems.push(`${rel}: the word "mutation" appears outside a write document (found ${count}, parsed ${docs.length}).`);
      }
      for (const fields of docs) {
        const extra = fields.filter((f) => !ALLOWED_BULK_FIELDS.includes(f));
        if (extra.length || fields.length === 0) {
          problems.push(`${rel}: write document has fields other than bulkOperationRunQuery: ${extra.join(', ') || '(none parsed)'}`);
        }
      }
    }
  }

  if (/\b[a-z][A-Za-z]*Delete[A-Za-z]*\s*[({]/.test(text) || /method:\s*['"]DELETE['"]/i.test(text)) {
    problems.push(`${rel}: looks like a delete operation. This project never deletes.`);
  }

  const usesTransport = /\.transport\b|transport\.js/.test(text);
  if (usesTransport && !rel.startsWith('src/api/') && rel !== BULK_MODULE) {
    problems.push(`${rel}: uses the raw transport. Only src/api/* and ${BULK_MODULE} may.`);
  }
}

if (!fs.existsSync(path.join(root, WRITE_MODULE))) problems.push(`${WRITE_MODULE} is missing.`);

if (problems.length) {
  console.error('SAFETY CHECK FAILED:');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`Safety check passed (${files.length} files scanned).`);
