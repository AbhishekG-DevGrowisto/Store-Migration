import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransport, throttleWaitMs } from '../src/api/transport.js';
import { makeGraphql } from '../src/api/graphql.js';
import { makeWriteGraphql, assertWriteAllowed } from '../src/api/write.js';
import { jsonResponse } from './helpers.js';

function transportWith(responses, opts = {}) {
  const sleeps = [];
  let i = 0;
  const fetchImpl = async () => {
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  };
  const t = createTransport({
    shop: 'a.myshopify.com',
    getToken: async () => 'tok',
    fetchImpl,
    sleep: async (ms) => sleeps.push(ms),
    ...opts,
  });
  return { t, sleeps, calls: () => i };
}

const throttled = (cost) =>
  jsonResponse({
    errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
    extensions: { cost: { requestedQueryCost: 600, throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 100, restoreRate: 50 }, ...cost } },
  });
const ok = (data = { shop: { name: 'x' } }) => jsonResponse({ data, extensions: {} });

test('throttling: waits as long as extensions.cost says, then retries', async () => {
  const { t, sleeps, calls } = transportWith([throttled(), throttled(), ok()]);
  const { data } = await t.send('query { shop { name } }');
  assert.equal(data.shop.name, 'x');
  assert.equal(calls(), 3);
  // needed = 600 - 100 = 500 points, restoreRate 50/s -> 10s + 250ms
  assert.deepEqual(sleeps, [10250, 10250]);
});

test('throttling: wait time helper falls back to backoff without cost data', () => {
  assert.equal(throttleWaitMs({}, 0), 1000);
  assert.equal(throttleWaitMs({}, 2), 4000);
  assert.equal(throttleWaitMs({ cost: { requestedQueryCost: 10, throttleStatus: { currentlyAvailable: 100, restoreRate: 50 } } }, 0), 500);
});

test('throttling: gives up after too many throttled answers', async () => {
  const { t } = transportWith([throttled()], { maxThrottleRetries: 2 });
  await assert.rejects(t.send('query { a }'), /kept throttling/);
});

test('throttling: HTTP 429 honours Retry-After', async () => {
  const { t, sleeps } = transportWith([jsonResponse({}, 429, { 'Retry-After': '3' }), ok()]);
  await t.send('query { a }');
  assert.deepEqual(sleeps, [3000]);
});

test('network errors: retried 3 times with growing backoff, then succeeds', async () => {
  const boom = new Error('socket hang up');
  const { t, sleeps, calls } = transportWith([boom, boom, boom, ok()]);
  await t.send('query { a }');
  assert.equal(calls(), 4);
  assert.deepEqual(sleeps, [500, 1000, 2000]);
});

test('network errors: fail after 3 retries', async () => {
  const boom = new Error('offline');
  const { t, calls } = transportWith([boom]);
  await assert.rejects(t.send('query { a }'), /gave up after 3 retries/);
  assert.equal(calls(), 4);
});

test('HTTP 5xx counts as a retryable failure', async () => {
  const { t, calls } = transportWith([jsonResponse({}, 502), ok()]);
  await t.send('query { a }');
  assert.equal(calls(), 2);
});

test('userErrors are surfaced as an error with the messages', async () => {
  const body = { data: { collectionCreate: { collection: null, userErrors: [{ field: ['input', 'title'], message: 'Title is too long' }] } } };
  const { t } = transportWith([jsonResponse(body)]);
  await assert.rejects(t.send('query { a }'), (e) => {
    assert.match(e.message, /input\.title: Title is too long/);
    assert.equal(e.userErrors.length, 1);
    return true;
  });
});

test('GraphQL errors are surfaced', async () => {
  const { t } = transportWith([jsonResponse({ errors: [{ message: 'Field x does not exist' }] })]);
  await assert.rejects(t.send('query { a }'), /Field x does not exist/);
});

test('graphql() refuses anything that is not a read query', async () => {
  const { t } = transportWith([ok()]);
  const graphql = makeGraphql(t);
  await assert.rejects(graphql('mutation { x }'), /only sends read queries/);
  assert.equal((await graphql('query { shop { name } }')).shop.name, 'x');
});

test('writeGraphql(): blocks unless command=import, no dry run, role=destination, allowWrites=true', async () => {
  const good = { command: 'import', dryRun: false, role: 'destination', allowWrites: true, nickname: 'n' };
  assert.doesNotThrow(() => assertWriteAllowed(good));
  assert.throws(() => assertWriteAllowed({ ...good, command: 'export' }), /only allowed from the "import" command/);
  assert.throws(() => assertWriteAllowed({ ...good, dryRun: true }), /--dry-run/);
  assert.throws(() => assertWriteAllowed({ ...good, role: 'source' }), /not "destination"/);
  assert.throws(() => assertWriteAllowed({ ...good, allowWrites: false }), /allowWrites/);

  // and the function itself sends nothing when blocked
  const { t, calls } = transportWith([ok()]);
  const blocked = makeWriteGraphql(t, { ...good, allowWrites: false });
  await assert.rejects(blocked('mutation M { x }'), /allowWrites/);
  assert.equal(calls(), 0);
});

test('writeGraphql(): refuses reads and delete operations even when allowed', async () => {
  const { t, calls } = transportWith([ok()]);
  const w = makeWriteGraphql(t, { command: 'import', dryRun: false, role: 'destination', allowWrites: true });
  await assert.rejects(w('query { a }'), /only sends write operations/);
  await assert.rejects(w('mutation D { collectionDelete(input: {id: "x"}) { deletedCollectionId } }'), /never sends delete/);
  assert.equal(calls(), 0);
});
