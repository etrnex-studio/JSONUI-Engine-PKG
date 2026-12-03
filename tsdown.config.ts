import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    document: 'src/document/index.ts'
  },
  format: ['esm'],
  dts: true,
  clean: true,
  outDir: 'dist',
  target: 'node20'
})
