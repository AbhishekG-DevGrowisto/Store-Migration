import { getCredentials, getStore, loadStoresFile, validateStoreEntry } from '../config.js';
import { createClient } from '../api/client.js';
import { runExport } from '../export/index.js';
import { assertImportAllowed, findNewestExport, runImport } from '../import/index.js';
import { EXIT_CODES, resolveExportFile, validateCollectionsFile } from '../validate.js';
import { ConfigError } from '../errors.js';

// deps = { rootDir, env, log, error, fetch, sleep, prompt, now }

const SHOP_NAME_QUERY = 'query ShopInfo { shop { name } }';
const SCOPES_QUERY = 'query AccessScopes { currentAppInstallation { accessScopes { handle } } }';
const isWriteScope = (s) => /^(unauthenticated_)?write_/.test(s);

function makeClient(deps, nickname, store, command, dryRun = false) {
  return createClient({
    nickname,
    store,
    credentials: getCredentials(nickname, deps.env),
    command,
    dryRun,
    fetchImpl: deps.fetch,
    sleep: deps.sleep,
  });
}

/* ---------------------------------------------------------------- doctor */
export async function doctorCommand(deps) {
  const stores = loadStoresFile(deps.rootDir);
  const nicknames = Object.keys(stores);
  if (!nicknames.length) throw new ConfigError('stores.json has no stores.');
  let bad = 0;
  let warned = 0;

  for (const nickname of nicknames) {
    const store = stores[nickname];
    deps.log(`\n${nickname}  (${store.shop}, role: ${store.role}, allowWrites: ${store.allowWrites})`);
    const fail = (msg) => {
      bad += 1;
      deps.log(`  PROBLEM: ${msg}`);
    };

    const problems = validateStoreEntry(nickname, store);
    if (problems.length) {
      problems.forEach(fail);
      continue;
    }
    deps.log('  OK    config');

    let client;
    try {
      client = makeClient(deps, nickname, store, 'doctor');
    } catch (e) {
      fail(e.message);
      continue;
    }
    deps.log('  OK    credentials found in .env');

    try {
      await client.auth.getToken();
      deps.log('  OK    token received');
      const shop = await client.graphql(SHOP_NAME_QUERY);
      deps.log(`  OK    shop query: "${shop.shop.name}"`);
    } catch (e) {
      fail(e.message);
      continue;
    }

    let scopes = null;
    try {
      const data = await client.graphql(SCOPES_QUERY);
      scopes = data.currentAppInstallation.accessScopes.map((s) => s.handle);
    } catch (e) {
      const fromToken = await client.auth.getTokenScope();
      if (fromToken) scopes = fromToken.split(',').map((s) => s.trim()).filter(Boolean);
      else {
        fail(`could not read granted scopes: ${e.message}`);
        continue;
      }
    }
    deps.log(`  OK    granted scopes (${scopes.length}): ${scopes.join(', ') || '(none)'}`);

    const writeScopes = scopes.filter(isWriteScope);
    if (store.role === 'source' && writeScopes.length) {
      warned += 1;
      deps.log(`  WARNING: this is a "source" store but the app has write scopes: ${writeScopes.join(', ')}. Remove them if you can.`);
    }
    if (store.role === 'destination' && !writeScopes.length) {
      deps.log('  NOTE: no write scopes granted yet. A real import will fail until you add write_products.');
    }
  }

  deps.log('');
  deps.log(bad ? `${bad} problem(s) found.` : `All stores OK${warned ? ` (${warned} warning(s))` : ''}.`);
  return bad ? 1 : 0;
}

/* ---------------------------------------------------------------- export */
export async function exportCollectionsCommand(deps, { from }) {
  const store = getStore(loadStoresFile(deps.rootDir), from);
  const client = makeClient(deps, from, store, 'export');
  const result = await runExport({
    client,
    rootDir: deps.rootDir,
    now: deps.now,
    sleep: deps.sleep,
    log: deps.log,
  });
  const c = result.manifest.counts;
  deps.log('');
  deps.log(`Export ${result.status}: ${c.collections} collection(s) (${c.manual} manual, ${c.smart} smart); the store reports ${c.storeReported}.`);
  for (const r of result.reasons) deps.log(`  - ${r}`);
  deps.log(`Folder: ${result.folder}`);
  deps.log('Files: collections.json (full export), collections.csv (editable in a spreadsheet), manifest.json');
  deps.log('To import an edited CSV: migrate import collections --to <nickname> --file <path-to>/collections.csv --dry-run');
  return result.status === 'SUCCESS' ? 0 : 2;
}

/* ---------------------------------------------------------------- import */
export async function importCollectionsCommand(deps, { to, file, dryRun = false }) {
  const store = getStore(loadStoresFile(deps.rootDir), to);

  let input = file;
  if (!input) {
    input = findNewestExport(deps.rootDir);
    if (!input) throw new ConfigError('No export found in exports/. Run "migrate export collections --from <nickname>" first, or pass --file.');
    deps.log(`Using the newest export: ${input}`);
  }
  const filePath = resolveExportFile(input);
  const check = validateCollectionsFile(filePath);
  if (check.status === 'FAILED') {
    throw new ConfigError(`The export file is not valid:\n  - ${check.errors.join('\n  - ')}\nRun "migrate validate" on it for details.`);
  }
  if (check.status === 'PARTIAL') {
    deps.log('Note: the export file is PARTIAL:');
    check.warnings.forEach((w) => deps.log(`  - ${w}`));
  }

  // All rule checks that need no network happen here, before any request.
  assertImportAllowed({ nickname: to, store, dryRun, sourceShop: check.data.source.shop });
  if (dryRun && store.allowWrites !== true) {
    deps.log(`Note: "${to}" has allowWrites false, so a real import would be refused. A dry run is fine.`);
  }

  const client = makeClient(deps, to, store, 'import', dryRun);
  const { exitCode } = await runImport({
    client,
    data: check.data,
    filePath: check.file,
    rootDir: deps.rootDir,
    dryRun,
    confirm: deps.prompt,
    now: deps.now,
    log: deps.log,
  });
  return exitCode;
}

/* -------------------------------------------------------------- validate */
export function validateCommand(deps, file) {
  const r = validateCollectionsFile(file);
  deps.log(`File: ${r.file}`);
  if (r.counts) deps.log(`Collections: ${r.counts.collections} (${r.counts.manual} manual, ${r.counts.smart} smart)`);
  r.errors.forEach((e) => deps.log(`  ERROR: ${e}`));
  r.warnings.forEach((w) => deps.log(`  WARNING: ${w}`));
  deps.log(r.status);
  return EXIT_CODES[r.status];
}
