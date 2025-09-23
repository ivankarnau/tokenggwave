import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
const defineConfig = (config) => config

const withGlobals = (baseConfig) => ({
  ...baseConfig,
  languageOptions: {
    ...baseConfig.languageOptions,
    globals: {
      ...(baseConfig.languageOptions?.globals ?? {}),
      ...globals.browser,
    },
  },
})

export default defineConfig([
  {
    ignores: ['dist', 'public/ggwave/**'],
  },
  withGlobals(js.configs.recommended),
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs['recommended-latest'].rules,
      ...reactRefresh.configs.vite.rules,
    },
  },
])
