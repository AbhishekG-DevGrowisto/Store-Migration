// Read-only lookups in the destination store. Nothing here changes data.
import { chunk } from '../util.js';

const INDEX = `query CollectionIndex($after: String) {
  collections(first: 250, after: $after) {
    nodes { id handle ruleSet { appliedDisjunctively } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const CURRENT = `query CollectionCurrent($id: ID!, $after: String, $withProducts: Boolean!) {
  collection(id: $id) {
    id handle title descriptionHtml sortOrder templateSuffix
    image { url altText }
    seo { title description }
    ruleSet { appliedDisjunctively rules { column relation condition } }
    metafields(first: 100) { nodes { namespace key type value } }
    products(first: 250, after: $after) @include(if: $withProducts) {
      nodes { id handle }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const DEFINITION = `query MetafieldDefinitionLookup($ownerType: MetafieldOwnerType!, $namespace: String!, $key: String!) {
  metafieldDefinitions(ownerType: $ownerType, namespace: $namespace, key: $key, first: 1) {
    nodes { id }
  }
}`;

/** Map of handle -> { id, isSmart } for every collection in the destination. */
export async function listCollectionIndex(client) {
  const map = new Map();
  let after = null;
  for (;;) {
    const data = await client.graphql(INDEX, { after });
    for (const n of data.collections.nodes) map.set(n.handle, { id: n.id, isSmart: n.ruleSet != null });
    if (!data.collections.pageInfo.hasNextPage) return map;
    after = data.collections.pageInfo.endCursor;
  }
}

/** Full current data of one destination collection (used for backups and for diffing products). */
export async function fetchCurrentCollection(client, id, isSmart) {
  let after = null;
  let result = null;
  const products = [];
  for (;;) {
    const data = await client.graphql(CURRENT, { id, after, withProducts: !isSmart });
    const c = data.collection;
    if (!c) throw new Error(`Collection ${id} not found in the destination.`);
    if (!result) result = c;
    if (isSmart || !c.products) break;
    products.push(...c.products.nodes);
    if (!c.products.pageInfo.hasNextPage) break;
    after = c.products.pageInfo.endCursor;
  }
  const { products: _drop, metafields, ...rest } = result;
  return { ...rest, metafields: metafields.nodes, ...(isSmart ? {} : { products }) };
}

/** Map of handle -> product id for the handles that exist in the destination. */
export async function resolveProductHandles(client, handles) {
  const found = new Map();
  for (const batch of chunk([...new Set(handles)], 25)) {
    const vars = batch.map((_, i) => `$h${i}: String!`).join(', ');
    const body = batch.map((_, i) => `p${i}: productByIdentifier(identifier: { handle: $h${i} }) { id handle }`).join('\n  ');
    const variables = Object.fromEntries(batch.map((h, i) => [`h${i}`, h]));
    const data = await client.graphql(`query ProductsByHandle(${vars}) {\n  ${body}\n}`, variables);
    batch.forEach((h, i) => {
      const p = data[`p${i}`];
      if (p && p.id) found.set(h, p.id);
    });
  }
  return found;
}

/** id of a metafield definition in the destination, or null if it does not exist. */
export async function findMetafieldDefinitionId(client, { ownerType, namespace, key }) {
  const data = await client.graphql(DEFINITION, { ownerType, namespace, key });
  const node = data.metafieldDefinitions.nodes[0];
  return node ? node.id : null;
}
