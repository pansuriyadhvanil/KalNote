import { defineConfig } from 'tsup';

const dir = 'packages/bridge';

// Everything is bundled (noExternal) so `dist/` runs from any project path with
// no node_modules lookup, and the UserPromptSubmit hook starts fast.
export default defineConfig({
  entry: { index: `${dir}/src/index.ts`, hook: `${dir}/src/hook.ts`, cli: `${dir}/src/cli.ts` },
  tsconfig: `${dir}/tsconfig.json`,
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: `${dir}/dist`,
  clean: true,
  splitting: true,
  noExternal: [/.*/],
  // Bundled CJS deps call require(); give ESM output one.
  // The shebang makes dist/cli.js the `pagenote` command (harmless in the other files).
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
