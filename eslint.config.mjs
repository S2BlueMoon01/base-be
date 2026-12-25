import fs from 'node:fs';
import path from 'node:path';

import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import importX from 'eslint-plugin-import-x';
import promise from 'eslint-plugin-promise';
import security from 'eslint-plugin-security';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const rootDir = import.meta.dirname;
const tsFiles = ['**/*.ts'];

const modulesDir = path.join(rootDir, 'src/modules');
const moduleNames = fs.existsSync(modulesDir)
  ? fs
      .readdirSync(modulesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  : [];

// Layer rules: common <- config/infra <- modules <- bootstrap. In import-x/no-restricted-paths
// `target` is the importing file and `from` lists the paths it may not import.
const layerZones = [
  {
    target: './src/common',
    from: [
      './src/config',
      './src/infra',
      './src/modules',
      './src/bootstrap.ts',
      './src/app.module.ts',
    ],
    message: 'common is the lowest layer and may only import itself and external packages.',
  },
  {
    target: './src/config',
    from: ['./src/infra', './src/modules', './src/bootstrap.ts', './src/app.module.ts'],
    message: 'config may only import common helpers and external packages.',
  },
  {
    target: './src/infra',
    from: ['./src/modules', './src/bootstrap.ts', './src/app.module.ts'],
    message: 'infra must not import modules or composition roots (infra is a lower layer).',
  },
  {
    target: './src/modules',
    from: ['./src/bootstrap.ts', './src/app.module.ts'],
    message: 'Modules must not import composition roots.',
  },
  // Cross-module isolation: a module may only import another module through its public
  // barrel (index.ts). Internals of sibling modules are off-limits.
  ...moduleNames.flatMap((importerModule) =>
    moduleNames
      .filter((dependencyModule) => dependencyModule !== importerModule)
      .map((dependencyModule) => ({
        target: `./src/modules/${importerModule}/**`,
        from: [`./src/modules/${dependencyModule}/!(index).ts`],
        message: `Import @/modules/${dependencyModule} (public barrel) instead of reaching into its internals.`,
      })),
  ),
];

export default tseslint.config(
  {
    ignores: ['dist', 'coverage', 'node_modules', 'prisma/migrations', 'test/.tmp'],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked.map((config) => ({ ...config, files: tsFiles })),
  ...tseslint.configs.stylisticTypeChecked.map((config) => ({ ...config, files: tsFiles })),
  {
    files: tsFiles,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: rootDir,
      },
    },
    plugins: {
      unicorn,
      sonarjs,
      security,
      promise,
    },
    settings: {
      'import-x/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: ['./tsconfig.json'],
        },
      },
    },
    rules: {
      ...unicorn.configs['flat/recommended'].rules,
      'unicorn/prevent-abbreviations': 'off',
      'unicorn/no-null': 'off',
      'unicorn/prefer-default-export': 'off',
      'unicorn/no-array-reduce': 'off',
      'unicorn/prefer-module': 'off',
      'unicorn/import-style': 'off',
      'unicorn/no-process-exit': 'error',
      'unicorn/filename-case': ['error', { case: 'kebabCase' }],
      'unicorn/consistent-function-scoping': 'off',

      ...sonarjs.configs.recommended.rules,
      'sonarjs/no-duplicate-string': ['error', { threshold: 6 }],
      'sonarjs/cognitive-complexity': ['error', 15],
      'sonarjs/no-nested-template-literals': 'off',
      'sonarjs/no-reference-error': 'off',
      'sonarjs/deprecation': 'off',
      'sonarjs/class-name': 'off',

      ...security.configs.recommended.rules,
      'security/detect-object-injection': 'off',
      'security/detect-non-literal-fs-filename': 'off',

      ...promise.configs['flat/recommended'].rules,
      'promise/avoid-new': 'off',

      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-confusing-void-expression': [
        'error',
        { ignoreArrowShorthand: true, ignoreVoidOperator: false },
      ],
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: true, allowNullish: true },
      ],
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { arguments: false, attributes: false } },
      ],

      'no-console': 'error',
      'no-alert': 'error',
      'no-debugger': 'error',
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-implicit-coercion': 'error',
      complexity: ['error', 15],
      'max-depth': ['error', 4],
      'max-params': ['error', 6],

      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/modules/*/*', '@/modules/*/**'],
              message:
                'Import other modules only through their public barrel (@/modules/<name>), and use relative imports inside a module.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/config/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='process'][property.name='env']",
          message: 'Read environment variables only through src/config/env.ts (inject APP_ENV).',
        },
      ],
    },
  },
  {
    files: tsFiles,
    plugins: { 'import-x': importX },
    rules: {
      ...importX.flatConfigs.recommended.rules,
      ...importX.flatConfigs.typescript.rules,
      'import-x/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index'], 'type'],
          pathGroups: [
            { pattern: '@/**', group: 'internal', position: 'before' },
            { pattern: '@test/**', group: 'internal', position: 'before' },
          ],
          pathGroupsExcludedImportTypes: ['builtin'],
          'newlines-between': 'always',
          alphabetize: { order: 'asc', caseInsensitive: true },
        },
      ],
      'import-x/no-cycle': ['error', { maxDepth: Number.POSITIVE_INFINITY, ignoreExternal: true }],
      'import-x/no-duplicates': 'error',
      'import-x/no-restricted-paths': ['error', { zones: layerZones }],
    },
  },
  {
    files: ['src/**/*.module.ts'],
    rules: {
      // Nest modules are declarative empty classes.
      '@typescript-eslint/no-extraneous-class': 'off',
    },
  },
  {
    files: ['src/testing/**/*.ts'],
    rules: {
      '@typescript-eslint/require-await': 'off',
      'security/detect-non-literal-regexp': 'off',
      'security/detect-possible-timing-attacks': 'off',
    },
  },
  {
    files: ['**/*.spec.ts', 'test/**/*.ts'],
    rules: {
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/no-extraneous-class': 'off',
      'sonarjs/no-duplicate-string': 'off',
      'sonarjs/no-hardcoded-passwords': 'off',
      'sonarjs/no-hardcoded-ip': 'off',
      'security/detect-possible-timing-attacks': 'off',
      complexity: 'off',
      'max-lines': 'off',
      'max-params': 'off',
      'unicorn/no-useless-undefined': 'off',
    },
  },
  {
    files: ['src/main.ts', 'src/worker.ts', 'prisma/seed.ts'],
    rules: {
      // These entrypoints compile to CommonJS where top-level await is unavailable.
      'unicorn/prefer-top-level-await': 'off',
    },
  },
  {
    files: ['prisma/**/*.ts', 'scripts/**/*.{js,mjs}'],
    rules: {
      'no-console': 'off',
      'unicorn/no-process-exit': 'off',
      'security/detect-non-literal-fs-filename': 'off',
    },
  },
  {
    files: ['scripts/**/*.{js,mjs}'],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unsafe-*': 'off',
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  prettier,
);
