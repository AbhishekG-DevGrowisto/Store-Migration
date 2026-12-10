// Turns bulk JSONL lines into clean collection records.
// Bulk output: one line per object. Child lines (metafields, products) carry __parentId.
const COLLECTION_PREFIX = 'gid://shopify/Collection/';
const METAFIELD_PREFIX = 'gid://shopify/Metafield/';
const PRODUCT_PREFIX = 'gid://shopify/Product/';

function mapRule(rule) {
  const out = {
    column: rule.column,
    relation: rule.relation,
    condition: rule.condition,
  };
  const obj = rule.conditionObject;
  if (obj && obj.metafieldDefinition) {
    const d = obj.metafieldDefinition;
    out.metafieldDefinition = { namespace: d.namespace, key: d.key, ownerType: d.ownerType };
  } else if (obj && obj.value && obj.__typename === 'CollectionRuleProductCategoryCondition') {
    out.category = { id: obj.value.id, name: obj.value.name };
  }
  return out;
}

/**
 * @returns {{ collections: object[], problems: string[], counts: { manual: number, smart: number } }}
 *   problems = things that make the export incomplete (orphans, unknown lines, duplicate handles)
 */
export function mapBulkLines(lines) {
  const byId = new Map();
  const order = [];
  const problems = [];

  for (const line of lines) {
    if (line && typeof line.id === 'string' && line.id.startsWith(COLLECTION_PREFIX) && !line.__parentId) {
      byId.set(line.id, { raw: line, metafields: [], productHandles: [] });
      order.push(line.id);
    }
  }

  let orphans = 0;
  let unknown = 0;
  for (const line of lines) {
    if (!line || !line.__parentId) continue;
    const parent = byId.get(line.__parentId);
    if (!parent) {
      orphans += 1;
      continue;
    }
    if (typeof line.id === 'string' && line.id.startsWith(METAFIELD_PREFIX)) {
      parent.metafields.push({ namespace: line.namespace, key: line.key, type: line.type, value: line.value });
    } else if (typeof line.id === 'string' && line.id.startsWith(PRODUCT_PREFIX)) {
      parent.productHandles.push(line.handle);
    } else {
      unknown += 1;
    }
  }
  if (orphans) problems.push(`${orphans} child row(s) had no matching collection in the bulk file`);
  if (unknown) problems.push(`${unknown} row(s) in the bulk file were not recognised`);

  const collections = [];
  const seen = new Set();
  const dupes = new Set();
  let manual = 0;
  let smart = 0;

  for (const id of order) {
    const { raw, metafields, productHandles } = byId.get(id);
    const isSmart = raw.ruleSet != null;
    const record = {
      sourceId: raw.id,
      handle: raw.handle,
      title: raw.title,
      type: isSmart ? 'smart' : 'manual',
      descriptionHtml: raw.descriptionHtml ?? '',
      sortOrder: raw.sortOrder ?? null,
      templateSuffix: raw.templateSuffix ?? null,
      image: raw.image ? { url: raw.image.url, altText: raw.image.altText ?? null } : null,
      seo: { title: raw.seo?.title ?? null, description: raw.seo?.description ?? null },
      ruleSet: isSmart
        ? {
            appliedDisjunctively: Boolean(raw.ruleSet.appliedDisjunctively),
            rules: (raw.ruleSet.rules || []).map(mapRule),
          }
        : null,
      metafields,
    };
    if (isSmart) {
      smart += 1;
    } else {
      manual += 1;
      record.productHandles = productHandles; // in the order the bulk file gave them
    }
    if (seen.has(record.handle)) dupes.add(record.handle);
    seen.add(record.handle);
    collections.push(record);
  }
  if (dupes.size) problems.push(`duplicate handles in the export: ${[...dupes].join(', ')}`);

  return { collections, problems, counts: { manual, smart } };
}
