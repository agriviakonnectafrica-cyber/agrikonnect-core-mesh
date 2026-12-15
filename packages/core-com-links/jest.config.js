// Configuration Jest des liens COMP-05 (mêmes conventions que les services CORE-MESH).
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: '.*\\.spec\\.ts$',
  moduleFileExtensions: ['ts', 'js', 'json'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json', isolatedModules: true, diagnostics: false }] },
  moduleNameMapper: {
    '^@agrikonnect/core-common$': '<rootDir>/../core-common/src/index.ts',
    '^@agrikonnect/coremesh-sdk$': '<rootDir>/../coremesh-sdk/src/index.ts'
  },
  forceExit: true,
  testTimeout: 60000
};
