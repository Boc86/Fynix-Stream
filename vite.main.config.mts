import { defineConfig } from 'vite';

// Main-process build. node:sqlite is a Node builtin — keep it external so the bundle
// does require('node:sqlite') at runtime instead of resolving/stubbing it
// (Fynix Hub lesson: bundling node:sqlite produced "e is not a constructor").
export default defineConfig({
  build: {
    rollupOptions: {
      external: ['node:sqlite'],
    },
  },
});