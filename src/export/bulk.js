// Bulk export helper. This file holds the single allowed exception to "all writes go through
// writeGraphql": starting a bulk read job. It does not change any store data.
import { SafetyError, ApiError } from '../errors.js';
import { defaultSleep } from '../util.js';

const START = `mutation BulkRun($query: String!) {
  bulkOperationRunQuery(query: $query) {
    bulkOperation { id status }
    userErrors { field message }
  }
}`;

const STATUS = `query BulkStatus($id: ID!) {
  node(id: $id) {
    ... on BulkOperation { id status errorCode objectCount url partialDataUrl }
  }
}`;

const FINISHED = new Set(['COMPLETED', 'FAILED', 'CANCELED', 'EXPIRED']);

/** Start the bulk read job. Only the export command may do this. */
export async function startBulkQuery(client, innerQuery) {
  if (client.command !== 'export') {
    throw new SafetyError(`Bulk export can only start from the "export" command (this is "${client.command}").`);
  }
  if (!/^\s*\{/.test(innerQuery)) {
    throw new SafetyError('The bulk query must be a plain read query.');
  }
  const { data } = await client.transport.send(START, { query: innerQuery });
  const op = data.bulkOperationRunQuery.bulkOperation;
  if (!op || !op.id) throw new ApiError('Shopify did not return a bulk operation id.');
  return op;
}

/** Poll until the job ends. Returns the final operation object. */
export async function waitForBulk(client, id, { sleep = defaultSleep, pollMs = 3000, timeoutMs = 2 * 60 * 60 * 1000, onPoll } = {}) {
  const maxPolls = Math.max(1, Math.ceil(timeoutMs / pollMs));
  for (let i = 0; i < maxPolls; i++) {
    const data = await client.graphql(STATUS, { id });
    const op = data.node;
    if (!op) throw new ApiError(`Bulk operation ${id} was not found.`);
    if (onPoll) onPoll(op);
    if (FINISHED.has(op.status)) return op;
    await sleep(pollMs);
  }
  throw new ApiError(`Bulk operation ${id} did not finish within ${Math.round(timeoutMs / 60000)} minutes.`);
}

/** Download a JSONL result and return its lines as objects. */
export async function downloadJsonl(client, url) {
  let res;
  try {
    res = await client.fetch(url);
  } catch (e) {
    throw new ApiError(`Could not download the bulk result: ${e.message}`);
  }
  if (!res.ok) throw new ApiError(`Downloading the bulk result failed with HTTP ${res.status}.`);
  const text = await res.text();
  const lines = [];
  let bad = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    try {
      lines.push(JSON.parse(line));
    } catch {
      bad += 1;
    }
  }
  return { lines, unreadable: bad };
}
