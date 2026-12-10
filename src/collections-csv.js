// Converts between the collections export (JSON structure) and a spreadsheet-friendly CSV.
// One row per collection. Complex values (smart rules, metafields) are JSON text in one cell.
import { COLLECTIONS_FORMAT, COLLECTIONS_FORMAT_VERSION } from './constants.js';
import { parseCsv, stringifyCsv } from './csv.js';

export const CSV_COLUMNS = [
  'handle',
  'title',
  'type', // manual | smart
  'sort_order',
  'template_suffix',
  'description_html',
  'image_url',
  'image_alt',
  'seo_title',
  'seo_description',
  'applied_disjunctively', // smart only: TRUE = any rule matches, FALSE = all rules must match
  'rules_json', // smart only: JSON list of rules
  'product_handles', // manual only: handles separated by |, in order
  'metafields_json', // JSON list of { namespace, key, type, value }
  'source_shop', // keep this column: it stops an import into the shop it came from
];

const isTrue = (v) => /^(true|1|yes)$/i.test(String(v || '').trim());
const orNull = (v) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
};

export function collectionsToCsv(data) {
  const rows = [CSV_COLUMNS];
  for (const c of data.collections) {
    const smart = c.type === 'smart';
    rows.push([
      c.handle,
      c.title,
      c.type,
      c.sortOrder ?? '',
      c.templateSuffix ?? '',
      c.descriptionHtml ?? '',
      c.image?.url ?? '',
      c.image?.altText ?? '',
      c.seo?.title ?? '',
      c.seo?.description ?? '',
      smart ? (c.ruleSet?.appliedDisjunctively ? 'TRUE' : 'FALSE') : '',
      smart ? JSON.stringify(c.ruleSet?.rules ?? []) : '',
      smart ? '' : (c.productHandles || []).join('|'),
      c.metafields && c.metafields.length ? JSON.stringify(c.metafields) : '',
      data.source?.shop ?? '',
    ]);
  }
  return stringifyCsv(rows);
}

function parseJsonList(text, label, where, errors) {
  const s = String(text ?? '').trim();
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    if (!Array.isArray(v)) throw new Error('not a list');
    return v;
  } catch {
    errors.push(`${where}: ${label} is not a valid JSON list. Fix or clear that cell.`);
    return [];
  }
}

/** @returns {{ data: object|null, errors: string[] }} errors are problems that make the file unusable */
export function csvToData(text) {
  const errors = [];
  let rows;
  try {
    rows = parseCsv(text);
  } catch (e) {
    return { data: null, errors: [e.message] };
  }
  if (rows.length === 0) return { data: null, errors: ['The CSV is empty.'] };

  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const col = Object.fromEntries(header.map((h, i) => [h, i]));
  const missing = ['handle', 'title', 'type'].filter((h) => !(h in col));
  if (missing.length) {
    return { data: null, errors: [`The CSV header is missing required column(s): ${missing.join(', ')}.`] };
  }
  const get = (r, name) => (name in col ? (r[col[name]] ?? '') : '');

  const collections = [];
  const shops = new Set();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const line = i + 1;
    const handle = get(r, 'handle').trim();
    const where = `Row ${line}${handle ? ` ("${handle}")` : ''}`;
    const type = get(r, 'type').trim().toLowerCase();
    const shop = get(r, 'source_shop').trim();
    if (shop) shops.add(shop.toLowerCase());

    const c = {
      handle,
      title: get(r, 'title').trim(),
      type,
      descriptionHtml: get(r, 'description_html'),
      sortOrder: (orNull(get(r, 'sort_order')) || '').toUpperCase().replace(/[\s-]+/g, '_') || null,
      templateSuffix: orNull(get(r, 'template_suffix')),
      image: orNull(get(r, 'image_url')) ? { url: get(r, 'image_url').trim(), altText: orNull(get(r, 'image_alt')) } : null,
      seo: { title: orNull(get(r, 'seo_title')), description: orNull(get(r, 'seo_description')) },
      ruleSet: null,
      metafields: parseJsonList(get(r, 'metafields_json'), 'metafields_json', where, errors),
    };
    if (type === 'smart') {
      c.ruleSet = {
        appliedDisjunctively: isTrue(get(r, 'applied_disjunctively')),
        rules: parseJsonList(get(r, 'rules_json'), 'rules_json', where, errors),
      };
    } else {
      c.productHandles = get(r, 'product_handles')
        .split('|')
        .map((h) => h.trim())
        .filter(Boolean);
    }
    collections.push(c);
  }

  if (shops.size > 1) errors.push(`source_shop has different values (${[...shops].join(', ')}). It must be the same on every row.`);
  const data = {
    format: COLLECTIONS_FORMAT,
    version: COLLECTIONS_FORMAT_VERSION,
    source: { nickname: null, shop: shops.size === 1 ? [...shops][0] : '' },
    exportedAt: null,
    collections,
  };
  return { data, errors };
}
