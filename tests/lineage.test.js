process.env.SESSION_SECRET = 'test-secret-key-for-unit-tests-only-32bytes';
process.env.ANTHROPIC_API_KEY = 'test-key';

jest.mock('../src/db/client', () => require('./helpers/db-mock').createDbMock());

const { walkChain } = require('../src/routes/lineage');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('../src/auth/credentials');

// Helper: build persons + a linear chain of relationships from an ordered list.
function chainOf(names) {
  const persons = names.map((n, i) => ({ id: 'p' + i, name_en: n }));
  const relationships = [];
  for (let i = 0; i < persons.length - 1; i++) {
    relationships.push({ parent_id: persons[i].id, child_id: persons[i + 1].id });
  }
  return { persons, relationships };
}

describe('lineage walkChain', () => {
  test('peels the single-child chain above the focal', () => {
    const { persons, relationships } = chainOf(['Hariprasad', 'Dinanath', 'Mahendra Verma', 'Rajendra']);
    const { chain, focalId } = walkChain(persons, relationships, 'Mahendra Verma');
    expect(chain).toEqual(['p0', 'p1']);
    expect(focalId).toBe('p2');
  });

  test('matches the focal by substring (case-insensitive)', () => {
    const { persons, relationships } = chainOf(['Hariprasad', 'mahendra verma ji']);
    const { chain, focalId } = walkChain(persons, relationships, 'Mahendra Verma');
    expect(chain).toEqual(['p0']);
    expect(focalId).toBe('p1');
  });

  test('stops at a branch point when the focal name is absent', () => {
    const persons = ['A', 'B', 'C', 'D'].map((n, i) => ({ id: 'p' + i, name_en: n }));
    const relationships = [
      { parent_id: 'p0', child_id: 'p1' },
      { parent_id: 'p1', child_id: 'p2' },
      { parent_id: 'p1', child_id: 'p3' },
    ];
    const { chain, focalId } = walkChain(persons, relationships, 'Nobody');
    expect(chain).toEqual(['p0']);
    expect(focalId).toBe('p1');
  });

  test('empty graph yields no chain', () => {
    const { chain, focalId } = walkChain([], [], 'Mahendra Verma');
    expect(chain).toEqual([]);
    expect(focalId).toBeNull();
  });
});

describe('credentials baseline (built-in crypto)', () => {
  test('hashes and verifies passwords with scrypt', async () => {
    const hash = await hashPassword('suryapur-demo-pass');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('suryapur-demo-pass', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
    expect(await verifyPassword('suryapur-demo-pass', 'malformed')).toBe(false);
  });

  test('signs and verifies tokens and rejects tampered tokens', () => {
    const token = signToken({ id: 'u1', username: 'admin' });
    const decoded = verifyToken(token);
    expect(decoded.id).toBe('u1');
    expect(decoded.username).toBe('admin');
    expect(verifyToken(token + 'x')).toBeNull();
    expect(verifyToken('not-a-token')).toBeNull();
    expect(verifyToken(null)).toBeNull();
  });
});
