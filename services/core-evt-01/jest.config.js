module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: '.*\\.spec\\.ts$',
  moduleFileExtensions: ['ts', 'js', 'json', 'yaml'],
  transform: { '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json', isolatedModules: true, diagnostics: false }] },
  moduleNameMapper: { '^@agrikonnect/core-common$': '<rootDir>/../../packages/core-common/src/index.ts' },
  setupFiles: ['<rootDir>/test/setup.ts'],
  forceExit: true,
  maxWorkers: 1,
  testTimeout: 600000
};
