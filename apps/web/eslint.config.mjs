import { base } from '@nova/config/eslint'

export default [
  ...base,
  {
    // `next-env.d.ts` is written by Next on every build and says, in the file itself,
    // that it should not be edited. Its triple-slash references are Next's, not ours.
    ignores: ['next-env.d.ts', '.next/**'],
  },
]
