// Low-level GraphQL sender: throttling, retries, userErrors.
// Do not import this file outside src/api and src/export/bulk.js (scripts/safety-check.js enforces it).
import { API_VERSION } from '../constants.js';
import { ApiError, UserErrorsError } from '../errors.js';
import { defaultSleep } from '../util.js';

function findUserErrors(node, trail = '') {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const hit = findUserErrors(node[i], `${trail}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'userErrors' && Array.isArray(value) && value.length > 0) {
      return { errors: value, where: trail || 'root' };
    }
    const hit = findUserErrors(value, trail ? `${trail}.${key}` : key);
    if (hit) return hit;
  }
  return null;
}

/** How long to wait (ms) after a THROTTLED answer, from extensions.cost. */
export function throttleWaitMs(extensions, attempt) {
  const cost = extensions && extensions.cost;
  const status = cost && cost.throttleStatus;
  if (cost && status && status.restoreRate > 0) {
    const needed = (cost.requestedQueryCost ?? cost.actualQueryCost ?? 0) - (status.currentlyAvailable ?? 0);
    if (needed > 0) return Math.ceil((needed / status.restoreRate) * 1000) + 250;
    return 500;
  }
  return Math.min(1000 * 2 ** attempt, 30000);
}

export function createTransport({
  shop,
  getToken,
  invalidateToken = () => {},
  fetchImpl = fetch,
  sleep = defaultSleep,
  networkRetries = 3,
  maxThrottleRetries = 12,
  baseDelayMs = 500,
}) {
  const url = `https://${shop}/admin/api/${API_VERSION}/graphql.json`;

  async function send(query, variables = {}) {
    let networkFailures = 0;
    let throttles = 0;
    let reauthed = false;

    const retryNetwork = async (why) => {
      if (networkFailures >= networkRetries) {
        throw new ApiError(`${why} (gave up after ${networkRetries} retries)`);
      }
      networkFailures += 1;
      await sleep(baseDelayMs * 2 ** (networkFailures - 1));
    };

    for (;;) {
      const token = await getToken();
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Shopify-Access-Token': token,
          },
          body: JSON.stringify({ query, variables }),
        });
      } catch (e) {
        await retryNetwork(`Network error talking to ${shop}: ${e.message}`);
        continue;
      }

      if (res.status === 401 && !reauthed) {
        reauthed = true;
        invalidateToken();
        continue;
      }
      if (res.status === 429) {
        if (throttles >= maxThrottleRetries) throw new ApiError(`Shopify kept throttling requests to ${shop}.`);
        const retryAfter = Number(res.headers && res.headers.get && res.headers.get('Retry-After'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : throttleWaitMs(null, throttles));
        throttles += 1;
        continue;
      }
      if (res.status >= 500) {
        await retryNetwork(`Shopify answered HTTP ${res.status} for ${shop}`);
        continue;
      }
      if (!res.ok) {
        throw new ApiError(`Shopify answered HTTP ${res.status} for ${shop}.`);
      }

      let body;
      try {
        body = await res.json();
      } catch {
        await retryNetwork(`Shopify sent an unreadable answer for ${shop}`);
        continue;
      }

      if (body.errors && (!Array.isArray(body.errors) || body.errors.length)) {
        const list = Array.isArray(body.errors) ? body.errors : [{ message: String(body.errors) }];
        const throttled = list.some((e) => e && e.extensions && e.extensions.code === 'THROTTLED');
        if (throttled) {
          if (throttles >= maxThrottleRetries) throw new ApiError(`Shopify kept throttling requests to ${shop}.`);
          await sleep(throttleWaitMs(body.extensions, throttles));
          throttles += 1;
          continue;
        }
        throw new ApiError(`GraphQL error from ${shop}: ${list.map((e) => (e && e.message) || String(e)).join('; ')}`);
      }

      const hit = findUserErrors(body.data);
      if (hit) throw new UserErrorsError(hit.errors, hit.where);
      return { data: body.data, extensions: body.extensions || {} };
    }
  }

  return { send, url };
}
