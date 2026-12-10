// All login logic lives here. To add another login method later, add an entry to
// AUTH_METHODS and select it with the "method" option of createAuth().
// Tokens are kept in memory only: never written to disk, never printed.
import { ApiError } from './errors.js';
import { redact } from './util.js';

/** Client credentials grant. Returns { token, scope, expiresInSec }. */
async function clientCredentials({ shop, clientId, clientSecret, fetchImpl }) {
  const url = `https://${shop}/admin/oauth/access_token`;
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  });
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
  } catch (e) {
    throw new ApiError(`Could not reach ${shop} to get a token: ${redact(e.message, [clientSecret])}`);
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const reason = json && (json.error_description || json.error) ? `: ${json.error_description || json.error}` : '';
    throw new ApiError(
      redact(`Token request to ${shop} failed with HTTP ${res.status}${reason}. Check the client ID and secret, and that the app is installed on this store.`, [
        clientSecret,
        clientId,
      ]),
    );
  }
  if (!json || typeof json.access_token !== 'string' || !json.access_token) {
    throw new ApiError(`Token request to ${shop} succeeded but the answer has no access_token.`);
  }
  return {
    token: json.access_token,
    scope: typeof json.scope === 'string' ? json.scope : '',
    expiresInSec: Number.isFinite(json.expires_in) ? json.expires_in : 3600,
  };
}

export const AUTH_METHODS = { client_credentials: clientCredentials };

export function createAuth({ shop, clientId, clientSecret, fetchImpl = fetch, method = 'client_credentials', now = Date.now }) {
  const login = AUTH_METHODS[method];
  if (!login) throw new ApiError(`Unknown auth method: ${method}`);
  let cached = null; // { token, scope, expiresAt }
  let pending = null;

  async function ensure() {
    if (cached && now() < cached.expiresAt) return cached;
    if (!pending) {
      pending = login({ shop, clientId, clientSecret, fetchImpl })
        .then((r) => {
          // refresh a minute early
          cached = { token: r.token, scope: r.scope, expiresAt: now() + Math.max(r.expiresInSec - 60, 30) * 1000 };
          return cached;
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  }

  return {
    async getToken() {
      return (await ensure()).token;
    },
    /** Scopes reported with the token ("a,b,c"). Empty when none were reported. */
    async getTokenScope() {
      return (await ensure()).scope;
    },
    invalidate() {
      cached = null;
    },
  };
}
