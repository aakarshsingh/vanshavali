module.exports = {
  testEnvironment: 'node',
  testPathIgnorePatterns: ['/node_modules/', '/tests/e2e/'],
  transform: {
    '^.+\\.js$': '<rootDir>/tests/helpers/esm-transform.js',
  },
};
