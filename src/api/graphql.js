import { SafetyError } from '../errors.js';

/**
 * graphql(): the read-only entry point. It only accepts documents that start with
 * "query" (or "{"). Anything else is refused before it is sent.
 */
export function makeGraphql(transport) {
  return async function graphql(query, variables = {}) {
    if (typeof query !== 'string' || !/^\s*(query\b|\{)/.test(query)) {
      throw new SafetyError('graphql() only sends read queries. Write operations must go through writeGraphql().');
    }
    const { data } = await transport.send(query, variables);
    return data;
  };
}
