import fs from 'node:fs';
import path from 'node:path';
import { ConfigError } from './errors.js';

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
export const ROLES = ['source', 'destination'];

export function storesPath(rootDir) {
  return path.join(rootDir, 'stores.json');
}

/** Read stores.json. Returns { nickname: { shop, role, allowWrites } } (allowWrites defaults to false). */
export function loadStoresFile(rootDir) {
  const file = storesPath(rootDir);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new ConfigError(`stores.json not found in ${rootDir}. Copy stores.example.json to stores.json and edit it.`);
    }
    throw new ConfigError(`Cannot read stores.json: ${e.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`stores.json is not valid JSON: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError('stores.json must be an object: { "nickname": { "shop": "...", "role": "..." } }');
  }
  const stores = {};
  for (const [nickname, entry] of Object.entries(parsed)) {
    const e = entry && typeof entry === 'object' ? entry : {};
    stores[nickname] = {
      shop: typeof e.shop === 'string' ? e.shop.trim() : e.shop,
      role: e.role,
      allowWrites: e.allowWrites === undefined ? false : e.allowWrites,
    };
  }
  return stores;
}

/** Returns a list of problem strings (empty list = valid). */
export function validateStoreEntry(nickname, store) {
  const problems = [];
  if (typeof store.shop !== 'string' || !SHOP_RE.test(store.shop)) {
    problems.push(`"shop" must look like xxx.myshopify.com (got ${JSON.stringify(store.shop)})`);
  }
  if (!ROLES.includes(store.role)) {
    problems.push(`"role" must be "source" or "destination" (got ${JSON.stringify(store.role)})`);
  }
  if (typeof store.allowWrites !== 'boolean') {
    problems.push(`"allowWrites" must be true or false (got ${JSON.stringify(store.allowWrites)})`);
  }
  return problems;
}

export function getStore(stores, nickname) {
  const store = stores[nickname];
  if (!store) {
    const known = Object.keys(stores).join(', ') || '(none)';
    throw new ConfigError(`Unknown store nickname "${nickname}". Stores in stores.json: ${known}`);
  }
  const problems = validateStoreEntry(nickname, store);
  if (problems.length) {
    throw new ConfigError(`stores.json entry "${nickname}" is invalid: ${problems.join('; ')}`);
  }
  return store;
}

export function envPrefix(nickname) {
  return nickname.toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

export function credentialVarNames(nickname) {
  const p = envPrefix(nickname);
  return { id: `${p}_CLIENT_ID`, secret: `${p}_CLIENT_SECRET` };
}

export function getCredentials(nickname, env) {
  const names = credentialVarNames(nickname);
  const missing = [];
  const clientId = (env[names.id] || '').trim();
  const clientSecret = (env[names.secret] || '').trim();
  if (!clientId) missing.push(names.id);
  if (!clientSecret) missing.push(names.secret);
  if (missing.length) {
    throw new ConfigError(`Missing in .env: ${missing.join(', ')}`);
  }
  return { clientId, clientSecret };
}
