import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', 'fixtures/**']
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/recorder/src/vm-worker.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly'
      }
    }
  }
);
