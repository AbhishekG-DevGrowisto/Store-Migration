import { createAuth } from '../auth.js';
import { createTransport } from './transport.js';
import { makeGraphql } from './graphql.js';
import { makeWriteGraphql, makeWriters } from './write.js';

/**
 * Build everything needed to talk to one store.
 *   command: "doctor" | "export" | "import" | "validate"  (decides if writes can ever be allowed)
 */
export function createClient({ nickname, store, credentials, command, dryRun = false, fetchImpl = fetch, sleep }) {
  const auth = createAuth({ shop: store.shop, ...credentials, fetchImpl });
  const transport = createTransport({
    shop: store.shop,
    getToken: auth.getToken,
    invalidateToken: auth.invalidate,
    fetchImpl,
    sleep,
  });
  const graphql = makeGraphql(transport);
  const writeGraphql = makeWriteGraphql(transport, {
    command,
    dryRun,
    role: store.role,
    allowWrites: store.allowWrites === true,
    nickname,
  });
  return {
    nickname,
    shop: store.shop,
    role: store.role,
    allowWrites: store.allowWrites === true,
    command,
    dryRun,
    auth,
    graphql,
    writeGraphql,
    writes: makeWriters(writeGraphql),
    transport, // only src/export/bulk.js may use this directly
    fetch: fetchImpl,
  };
}
