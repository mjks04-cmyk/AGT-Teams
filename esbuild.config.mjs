// Bundles the extension and the standalone MCP server into dist/ (no node_modules needed in the .vsix).
//   node esbuild.config.mjs              -> development build (sourcemaps)
//   node esbuild.config.mjs --production -> minified build used for packaging
//   node esbuild.config.mjs --watch      -> rebuild on change
//   node esbuild.config.mjs --tests      -> also bundle test/*.test.ts into out-test/
import * as esbuild from 'esbuild';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const tests = process.argv.includes('--tests');

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  sourcemap: production ? false : 'linked',
  minify: production,
  logLevel: 'info',
  // jsonc-parser ships a UMD build that esbuild cannot statically follow; prefer its ESM entry.
  mainFields: ['module', 'main'],
};

const targets = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    external: ['vscode'],
  },
  {
    ...common,
    entryPoints: ['src/mcp/server.ts'],
    outfile: 'dist/mcp/server.js',
    banner: { js: '#!/usr/bin/env node' },
  },
];

if (tests) {
  rmSync('out-test', { recursive: true, force: true });
  const testFiles = readdirSync('test')
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => join('test', f));
  targets.push({
    ...common,
    sourcemap: 'inline',
    minify: false,
    entryPoints: testFiles,
    outdir: 'out-test',
    external: ['vscode'],
    logLevel: 'warning',
  });
}

if (watch) {
  for (const options of targets) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  }
  console.log('[esbuild] watching for changes...');
} else {
  await Promise.all(targets.map((options) => esbuild.build(options)));
}
