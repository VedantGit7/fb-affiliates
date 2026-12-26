// Bundles the sync worker (dist/worker.mjs) and the Match-Trader simulator (dist/simulator.mjs).
// Workspace packages (@fb/*) are TypeScript, so they are bundled in; npm packages stay external.
import { createRequire, isBuiltin } from 'node:module';
import { build } from 'esbuild';

const { metafile } = await build({
  metafile: true,
  entryPoints: { worker: 'src/worker-server.ts', simulator: 'src/simulator/server.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  logLevel: 'info',
  plugins: [
    {
      name: 'external-npm',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) =>
          args.path.startsWith('@fb/') ? undefined : { path: args.path, external: true },
        );
      },
    },
  ],
});

// Packages left out of the bundle must be in this app's own package.json: a workspace package's
// dependency is not found from dist (the worker once could not send email for want of one)
const here = createRequire(import.meta.url);
const missing = new Set();
for (const out of Object.values(metafile.outputs))
  for (const { path, external } of out.imports) {
    if (!external || isBuiltin(path)) continue;
    try {
      here.resolve(path);
    } catch (e) {
      if (e.code === 'MODULE_NOT_FOUND') missing.add(path);
    }
  }
if (missing.size) {
  console.error(`Add to this app's dependencies: ${[...missing].join(', ')}`);
  process.exit(1);
}
