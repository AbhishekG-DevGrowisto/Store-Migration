// Builds the import plan using READ queries only. Used by both --dry-run and the real import.
import {
  listCollectionIndex,
  fetchCurrentCollection,
  resolveProductHandles,
  findMetafieldDefinitionId,
} from './reads.js';

const MAX_LISTED = 10;
const listHandles = (handles) =>
  handles.length > MAX_LISTED ? `${handles.slice(0, MAX_LISTED).join(', ')} (+${handles.length - MAX_LISTED} more)` : handles.join(', ');

function mapMetafields(list) {
  const inputs = [];
  const warnings = [];
  for (const m of list || []) {
    if (m.value == null || m.value === '') continue;
    if (/reference/.test(m.type || '')) {
      warnings.push(`metafield ${m.namespace}.${m.key} (${m.type}) points to ids from the source store, so it was not copied`);
      continue;
    }
    inputs.push({ namespace: m.namespace, key: m.key, type: m.type, value: m.value });
  }
  return { inputs, warnings };
}

async function mapRules(client, ruleSet, defCache) {
  const rules = [];
  const missing = [];
  for (const r of ruleSet.rules) {
    if (r.metafieldDefinition) {
      const d = r.metafieldDefinition;
      const cacheKey = `${d.ownerType}|${d.namespace}|${d.key}`;
      if (!defCache.has(cacheKey)) defCache.set(cacheKey, await findMetafieldDefinitionId(client, d));
      const id = defCache.get(cacheKey);
      if (!id) {
        missing.push(`rule ${r.column} ${r.relation} needs the metafield definition ${d.namespace}.${d.key}, which does not exist in the destination`);
        continue;
      }
      rules.push({ column: r.column, relation: r.relation, condition: r.condition, conditionObjectId: id });
    } else if (/METAFIELD_DEFINITION$/.test(r.column)) {
      missing.push(`rule ${r.column} ${r.relation} points to a metafield definition that was not in the export`);
    } else {
      rules.push({ column: r.column, relation: r.relation, condition: r.condition });
    }
  }
  return { rules, missing };
}

function buildInput(c, { rules, metafields, existing }) {
  const input = {
    title: c.title,
    handle: c.handle,
    descriptionHtml: c.descriptionHtml ?? '',
    templateSuffix: c.templateSuffix ?? null,
    seo: { title: c.seo?.title ?? null, description: c.seo?.description ?? null },
  };
  if (c.sortOrder) input.sortOrder = c.sortOrder;
  // Update: keep the destination's image if it already has one (avoids re-uploading on every run).
  if (c.image && c.image.url && !(existing && existing.image)) {
    input.image = { src: c.image.url, altText: c.image.altText ?? null };
  }
  if (rules) input.ruleSet = { appliedDisjunctively: Boolean(c.ruleSet.appliedDisjunctively), rules };
  if (metafields.length) input.metafields = metafields;
  return input;
}

/**
 * @returns {Promise<{ items: object[], totals: { create, update, skip, warnings } }>}
 * item: { handle, title, type, action: 'create'|'update'|'skip', existingId, input,
 *         productIds, productsToAdd, productsMissing, warnings, current }
 */
export async function buildPlan(client, collections, { log = () => {} } = {}) {
  log('Reading the destination store ...');
  const index = await listCollectionIndex(client);
  const manualHandles = collections.filter((c) => c.type === 'manual').flatMap((c) => c.productHandles || []);
  const productIds = manualHandles.length ? await resolveProductHandles(client, manualHandles) : new Map();
  const defCache = new Map();

  const items = [];
  for (const c of collections) {
    const warnings = [];
    const found = index.get(c.handle) || null;
    const item = {
      handle: c.handle,
      title: c.title,
      type: c.type,
      sortOrder: c.sortOrder,
      action: found ? 'update' : 'create',
      existingId: found ? found.id : null,
      input: null,
      productIds: [],
      productsToAdd: [],
      productsMissing: [],
      warnings,
      current: null,
    };
    items.push(item);

    if (found && found.isSmart !== (c.type === 'smart')) {
      item.action = 'skip';
      warnings.push(`skipped: the destination collection is ${found.isSmart ? 'smart' : 'manual'} but the file says ${c.type}. A collection cannot change type.`);
      continue;
    }

    const mf = mapMetafields(c.metafields);
    warnings.push(...mf.warnings);

    let rules = null;
    if (c.type === 'smart') {
      const mapped = await mapRules(client, c.ruleSet, defCache);
      if (mapped.missing.length) {
        item.action = 'skip';
        for (const m of mapped.missing) warnings.push(m);
        warnings.push('skipped: a smart collection without all of its rules would match the wrong products');
        continue;
      }
      rules = mapped.rules;
    }

    if (found) {
      item.current = await fetchCurrentCollection(client, found.id, found.isSmart);
    }

    item.input = buildInput(c, { rules, metafields: mf.inputs, existing: item.current });

    if (c.type === 'manual') {
      const handles = c.productHandles || [];
      item.productIds = handles.filter((h) => productIds.has(h)).map((h) => productIds.get(h));
      item.productsMissing = handles.filter((h) => !productIds.has(h));
      if (item.productsMissing.length) {
        warnings.push(`${item.productsMissing.length} product(s) not found in the destination: ${listHandles(item.productsMissing)}`);
      }
      const have = new Set((item.current?.products || []).map((p) => p.id));
      item.productsToAdd = item.productIds.filter((id) => !have.has(id));
    }
  }

  const totals = {
    create: items.filter((i) => i.action === 'create').length,
    update: items.filter((i) => i.action === 'update').length,
    skip: items.filter((i) => i.action === 'skip').length,
    warnings: items.reduce((n, i) => n + i.warnings.length, 0),
  };
  return { items, totals };
}
