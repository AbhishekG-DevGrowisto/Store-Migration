// The ONLY module that is allowed to contain write operations.
// Every write goes through writeGraphql(), which refuses unless ALL of these are true:
//   - the command is "import"
//   - --dry-run is not set
//   - the store role is "destination"
//   - the store has "allowWrites": true
// (The export command has one separate exception: bulkOperationRunQuery in src/export/bulk.js.)
// There are no delete operations anywhere in this project.
import { SafetyError } from '../errors.js';

/** Throws a SafetyError that says exactly which rule stopped the write. */
export function assertWriteAllowed({ command, dryRun, role, allowWrites, nickname = 'this store' }) {
  if (command !== 'import') {
    throw new SafetyError(`Write blocked: writes are only allowed from the "import" command (this is "${command}").`);
  }
  if (dryRun) {
    throw new SafetyError('Write blocked: --dry-run is set, so nothing may be changed.');
  }
  if (role !== 'destination') {
    throw new SafetyError(`Write blocked: "${nickname}" has role "${role}", not "destination".`);
  }
  if (allowWrites !== true) {
    throw new SafetyError(`Write blocked: "${nickname}" does not have "allowWrites": true in stores.json.`);
  }
}

export function makeWriteGraphql(transport, policy) {
  return async function writeGraphql(doc, variables = {}) {
    assertWriteAllowed(policy);
    if (typeof doc !== 'string' || !/^\s*mutation\b/.test(doc)) {
      throw new SafetyError('writeGraphql() only sends write operations.');
    }
    if (/\b\w*delete\w*\s*[({]/i.test(doc)) {
      throw new SafetyError('Write blocked: this tool never sends delete operations.');
    }
    const { data } = await transport.send(doc, variables);
    return data;
  };
}

const COLLECTION_FIELDS = 'id handle title sortOrder';

const CREATE_COLLECTION = `mutation CollectionCreate($input: CollectionInput!) {
  collectionCreate(input: $input) {
    collection { ${COLLECTION_FIELDS} }
    userErrors { field message }
  }
}`;

const UPDATE_COLLECTION = `mutation CollectionUpdate($input: CollectionInput!) {
  collectionUpdate(input: $input) {
    collection { ${COLLECTION_FIELDS} }
    userErrors { field message }
  }
}`;

// Only ADDS products. Nothing is ever removed from a collection.
const ADD_PRODUCTS = `mutation CollectionAddProducts($id: ID!, $productIds: [ID!]!) {
  collectionAddProducts(id: $id, productIds: $productIds) {
    collection { id }
    userErrors { field message }
  }
}`;

const REORDER_PRODUCTS = `mutation CollectionReorderProducts($id: ID!, $moves: [MoveInput!]!) {
  collectionReorderProducts(id: $id, moves: $moves) {
    job { id }
    userErrors { field message }
  }
}`;

/** Named write helpers for the import command. All of them call writeGraphql. */
export function makeWriters(writeGraphql) {
  return {
    async createCollection(input) {
      const data = await writeGraphql(CREATE_COLLECTION, { input });
      return data.collectionCreate.collection;
    },
    async updateCollection(id, input) {
      const data = await writeGraphql(UPDATE_COLLECTION, { input: { ...input, id } });
      return data.collectionUpdate.collection;
    },
    async addProducts(id, productIds) {
      await writeGraphql(ADD_PRODUCTS, { id, productIds });
    },
    async reorderProducts(id, moves) {
      await writeGraphql(REORDER_PRODUCTS, { id, moves });
    },
  };
}
