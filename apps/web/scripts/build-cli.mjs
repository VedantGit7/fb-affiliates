// Bundles the command-line tools (scripts/create-admin.ts) into dist-cli/, one self-contained
// file each, so the production image can run them with plain `node` (it has no tsx, no source,
// and its node_modules are laid out for the Next server only).
//
// The native argon2 binding is replaced by a stub: inviting an admin never hashes a password
// (they choose it from the email). A command that does need it fails with a clear message.
import { build } from 'esbuild';

const noArgon2 = {
  name: 'no-argon2',
  setup(b) {
    b.onResolve({ filter: /^@node-rs\/argon2$/ }, () => ({ path: 'argon2', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `const missing = () => { throw new Error('Password hashing is not available in this command'); };
export const hash = missing; export const verify = missing;`,
      loader: 'js',
    }));
  },
};

await build({
  entryPoints: { 'create-admin': 'scripts/create-admin.ts' },
  outdir: 'dist-cli',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  // Optional native driver pg looks for only when asked
  external: ['pg-native'],
  plugins: [noArgon2],
  tsconfig: 'tsconfig.json',
  // Bundled CommonJS packages call require() for Node built-ins
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
console.log('dist-cli/create-admin.mjs built');
