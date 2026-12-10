// A fake Shopify for tests. Tests NEVER touch a real store: every request goes to this fake fetch.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-test-'));
}

export function jsonResponse(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

export const noSleep = async () => {};

/**
 * One fake store. `fetch` records every call in `calls`.
 * Supports the exact operations the tool sends, matched by operation name.
 */
export function createFakeShop({ shop = 'dest.myshopify.com', scopes = ['read_products'], collections = [], products = [], definitions = [] } = {}) {
  let nextId = 1000;
  const state = {
    shop,
    scopes,
    collections: new Map(), // handle -> record
    products: new Map(products.map((h, i) => [h, `gid://shopify/Product/${i + 1}`])),
    definitions: new Map(definitions.map((d, i) => [`${d.ownerType}|${d.namespace}|${d.key}`, `gid://shopify/MetafieldDefinition/${i + 1}`])),
    bulkLines: [],
    bulkStatus: 'COMPLETED',
    reportedCount: null,
    precision: 'EXACT',
  };
  for (const c of collections) {
    state.collections.set(c.handle, {
      id: `gid://shopify/Collection/${nextId++}`,
      title: c.title || c.handle,
      descriptionHtml: '',
      sortOrder: 'MANUAL',
      templateSuffix: null,
      image: null,
      seo: { title: null, description: null },
      ruleSet: null,
      metafields: [],
      productIds: [],
      ...c,
    });
  }
  const calls = []; // { kind: 'token'|'graphql'|'download', op, query, variables, url }
  const sentWrites = () => calls.filter((c) => c.kind === 'graphql' && /^\s*mutation/.test(c.query));

  function gql(query, v) {
    const op = (/(?:query|mutation)\s+(\w+)/.exec(query) || [])[1];
    switch (op) {
      case 'ShopInfo':
        return { shop: { name: 'Fake Shop' } };
      case 'AccessScopes':
        return { currentAppInstallation: { accessScopes: state.scopes.map((handle) => ({ handle })) } };
      case 'CollectionsCount':
        return { collectionsCount: { count: state.reportedCount ?? state.collections.size, precision: state.precision } };
      case 'BulkRun':
        return { bulkOperationRunQuery: { bulkOperation: { id: 'gid://shopify/BulkOperation/1', status: 'CREATED' }, userErrors: [] } };
      case 'BulkStatus':
        return {
          node: {
            id: v.id,
            status: state.bulkStatus,
            errorCode: null,
            objectCount: String(state.bulkLines.length),
            url: state.bulkStatus === 'COMPLETED' ? 'https://bulk.example/result.jsonl' : null,
            partialDataUrl: state.bulkStatus === 'COMPLETED' ? null : 'https://bulk.example/partial.jsonl',
          },
        };
      case 'CollectionIndex':
        return {
          collections: {
            nodes: [...state.collections.entries()].map(([handle, c]) => ({ id: c.id, handle, ruleSet: c.ruleSet ? { appliedDisjunctively: false } : null })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        };
      case 'CollectionCurrent': {
        const c = [...state.collections.entries()].find(([, x]) => x.id === v.id);
        if (!c) return { collection: null };
        const [handle, r] = c;
        const base = {
          id: r.id, handle, title: r.title, descriptionHtml: r.descriptionHtml, sortOrder: r.sortOrder,
          templateSuffix: r.templateSuffix, image: r.image, seo: r.seo, ruleSet: r.ruleSet,
          metafields: { nodes: r.metafields },
        };
        if (v.withProducts) {
          const rev = new Map([...state.products.entries()].map(([h, id]) => [id, h]));
          base.products = { nodes: r.productIds.map((id) => ({ id, handle: rev.get(id) })), pageInfo: { hasNextPage: false, endCursor: null } };
        }
        return { collection: base };
      }
      case 'ProductsByHandle': {
        const out = {};
        for (const [k, h] of Object.entries(v)) {
          const i = k.slice(1);
          out[`p${i}`] = state.products.has(h) ? { id: state.products.get(h), handle: h } : null;
        }
        return out;
      }
      case 'MetafieldDefinitionLookup': {
        const id = state.definitions.get(`${v.ownerType}|${v.namespace}|${v.key}`);
        return { metafieldDefinitions: { nodes: id ? [{ id }] : [] } };
      }
      case 'CollectionCreate': {
        const input = v.input;
        const id = `gid://shopify/Collection/${nextId++}`;
        const rec = {
          id, title: input.title, descriptionHtml: input.descriptionHtml, sortOrder: input.sortOrder || 'MANUAL',
          templateSuffix: input.templateSuffix, image: input.image ? { url: input.image.src, altText: input.image.altText } : null,
          seo: input.seo, ruleSet: input.ruleSet || null, metafields: input.metafields || [], productIds: [],
        };
        state.collections.set(input.handle, rec);
        return { collectionCreate: { collection: { id, handle: input.handle, title: input.title, sortOrder: rec.sortOrder }, userErrors: [] } };
      }
      case 'CollectionUpdate': {
        const input = v.input;
        const entry = [...state.collections.entries()].find(([, x]) => x.id === input.id);
        const [handle, rec] = entry;
        Object.assign(rec, { title: input.title, descriptionHtml: input.descriptionHtml, sortOrder: input.sortOrder || rec.sortOrder, seo: input.seo });
        if (input.image) rec.image = { url: input.image.src, altText: input.image.altText };
        if (input.ruleSet) rec.ruleSet = input.ruleSet;
        return { collectionUpdate: { collection: { id: rec.id, handle, title: rec.title, sortOrder: rec.sortOrder }, userErrors: [] } };
      }
      case 'CollectionAddProducts': {
        const rec = [...state.collections.values()].find((x) => x.id === v.id);
        for (const id of v.productIds) if (!rec.productIds.includes(id)) rec.productIds.push(id);
        return { collectionAddProducts: { collection: { id: v.id }, userErrors: [] } };
      }
      case 'CollectionReorderProducts': {
        const rec = [...state.collections.values()].find((x) => x.id === v.id);
        const order = [...rec.productIds];
        for (const m of v.moves) {
          order.splice(order.indexOf(m.id), 1);
          order.splice(Number(m.newPosition), 0, m.id);
        }
        rec.productIds = order;
        return { collectionReorderProducts: { job: { id: 'gid://shopify/Job/1' }, userErrors: [] } };
      }
      default:
        throw new Error(`fake shop: unknown operation ${op}`);
    }
  }

  async function fetchImpl(url, init = {}) {
    const u = String(url);
    if (u.endsWith('/admin/oauth/access_token')) {
      calls.push({ kind: 'token', url: u, body: String(init.body), method: init.method, headers: init.headers });
      return jsonResponse({ access_token: `tok-${state.shop}`, scope: state.scopes.join(','), expires_in: 86399 });
    }
    if (u.includes('/graphql.json')) {
      const { query, variables } = JSON.parse(init.body);
      calls.push({ kind: 'graphql', url: u, query, variables, headers: init.headers });
      try {
        return jsonResponse({ data: gql(query, variables || {}), extensions: {} });
      } catch (e) {
        return jsonResponse({ errors: [{ message: e.message }] });
      }
    }
    if (u.startsWith('https://bulk.example/')) {
      calls.push({ kind: 'download', url: u });
      return jsonResponse(state.bulkLines.map((l) => JSON.stringify(l)).join('\n'));
    }
    throw new Error(`fake fetch: unexpected URL ${u}`);
  }

  return { state, fetch: fetchImpl, calls, sentWrites };
}

export function makeDeps(rootDir, fake, extra = {}) {
  const logs = [];
  const errors = [];
  return {
    rootDir,
    env: extra.env || {},
    log: (m) => logs.push(String(m)),
    error: (m) => errors.push(String(m)),
    fetch: fake ? fake.fetch : async () => { throw new Error('no network in tests'); },
    sleep: noSleep,
    prompt: extra.prompt || (async () => ''),
    now: extra.now || (() => new Date(2026, 11, 10, 9, 30, 15)),
    logs,
    errors,
  };
}

export function writeStores(rootDir, stores) {
  fs.writeFileSync(path.join(rootDir, 'stores.json'), JSON.stringify(stores, null, 2));
}

export const sampleCollections = () => [
  {
    sourceId: 'gid://shopify/Collection/1', handle: 'summer', title: 'Summer', type: 'manual', descriptionHtml: '<p>Hot</p>',
    sortOrder: 'MANUAL', templateSuffix: null, image: { url: 'https://cdn.example/a.jpg', altText: 'A' },
    seo: { title: 'Summer SEO', description: 'desc' }, ruleSet: null,
    metafields: [{ namespace: 'custom', key: 'badge', type: 'single_line_text_field', value: 'Hot' }],
    productHandles: ['tee', 'hat', 'ghost', 'sock'],
  },
  {
    sourceId: 'gid://shopify/Collection/2', handle: 'sale', title: 'Sale', type: 'smart', descriptionHtml: '',
    sortOrder: 'BEST_SELLING', templateSuffix: 'wide', image: null, seo: { title: null, description: null },
    ruleSet: { appliedDisjunctively: false, rules: [{ column: 'TAG', relation: 'EQUALS', condition: 'sale' }] },
    metafields: [],
  },
];

export function writeExportFolder(rootDir, { nickname = 'old', shop = 'old.myshopify.com', stamp = '2026-12-01-100000', collections = sampleCollections(), status = 'SUCCESS' } = {}) {
  const folder = path.join(rootDir, 'exports', nickname, stamp);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, 'collections.json'),
    JSON.stringify({ format: 'shopify-migrate/collections', version: 1, source: { nickname, shop }, exportedAt: '2026-12-01T10:00:00.000Z', collections }),
  );
  fs.writeFileSync(
    path.join(folder, 'manifest.json'),
    JSON.stringify({
      status, reasons: status === 'SUCCESS' ? [] : ['x'], shop,
      counts: { collections: collections.length, manual: collections.filter((c) => c.type === 'manual').length, smart: collections.filter((c) => c.type === 'smart').length },
    }),
  );
  return folder;
}
