// Configuration Jest du SDK CORE-MESH (mêmes conventions que core-common).
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: '.*\\.spec\\.ts$',
  moduleFileExtensions: ['ts', 'js', 'json'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json', isolatedModules: true, diagnostics: false }] },
  collectCoverageFrom: ['src/**/*.ts'],
  coverageDirectory: 'coverage'
};
