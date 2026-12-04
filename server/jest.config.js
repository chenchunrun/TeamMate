const { createRequire } = require('node:module');
const { join } = require('node:path');
const rootRequire = createRequire(join(__dirname, '..', 'package.json'));

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/jest.setup.js'],
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js', 'mjs', 'json'],
  transform: {
    '^.+\\.mjs$': ['babel-jest', {
      plugins: [rootRequire.resolve('@babel/plugin-transform-modules-commonjs')],
    }],
  },
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts'],
  coverageDirectory: 'coverage',
  verbose: true,
  testTimeout: 30000,
};
