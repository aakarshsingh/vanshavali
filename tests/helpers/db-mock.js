// Test helper: factory for a mock pg pool.
//
// Returns a mock matching the shape of `src/db/client` (a pg.Pool):
//   - `query`   : jest.fn for direct pool queries
//   - `connect` : jest.fn resolving to a mock client `{ query, release }`
//                 so transactional flows (BEGIN/COMMIT via a pooled client)
//                 can be unit-tested.

function createClientMock() {
  return {
    query: jest.fn(),
    release: jest.fn(),
  };
}

function createDbMock() {
  const client = createClientMock();
  const pool = {
    query: jest.fn(),
    connect: jest.fn().mockResolvedValue(client),
  };
  pool.__client = client;
  return pool;
}

module.exports = { createDbMock, createClientMock };
