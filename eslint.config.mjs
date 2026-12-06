import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  {
    files: ['lib/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/app/*', '@/components/*', '@/actions/*'],
              message:
                'Layer boundary violation (docs/ARCHITECTURE.md): lib/** must not import from app/, components/, or actions/. Move shared types to lib/types/database.ts or pure helpers into lib/.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['components/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@/lib/supabase/server',
              message:
                'Layer boundary violation (docs/ARCHITECTURE.md): components/** must not import server Supabase helpers at runtime. Fetch data in app/ Server Components and pass props down, or move shared types to lib/types/database.ts.',
              allowTypeImports: true,
            },
            {
              name: '@/lib/supabase/middleware',
              message:
                'Layer boundary violation (docs/ARCHITECTURE.md): components/** must not import middleware Supabase helpers. Keep session guards in proxy.ts and lib/supabase/middleware.ts.',
              allowTypeImports: true,
            },
            {
              name: '@/lib/maintenance/server',
              message:
                'Layer boundary violation (docs/ARCHITECTURE.md): components/** must not import server maintenance loaders. Load maintenance state in app/ Server Components and pass props down.',
              allowTypeImports: true,
            },
            {
              name: 'next/headers',
              message:
                'Layer boundary violation (docs/ARCHITECTURE.md): components/** must not import next/headers. Read cookies/headers in app/ Server Components, route handlers, or actions/ and pass values down as props.',
            },
          ],
          patterns: [
            {
              group: ['@/lib/data/*', '!@/lib/data/games-catalog'],
              allowTypeImports: true,
              message:
                'Layer boundary violation (docs/ARCHITECTURE.md): components/** must not import runtime code from lib/data/*. Move pure constants/helpers to lib/<domain>/ and pass server-loaded data via props.',
            },
          ],
        },
      ],
    },
  },
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'coverage/**',
      'playwright-report/**',
      'supabase/functions/**',
    ],
  },
];

export default eslintConfig;
