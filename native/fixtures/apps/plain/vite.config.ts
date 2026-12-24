import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'

// Everything in here can be known without running it.
export default defineConfig(({ command }) => ({
  define: { __APP__: JSON.stringify('app'), __COUNT__: 3, 'import.meta.env.BUILD': '"b1"' },
  resolve: { alias: { '@': '/src', '~lib': fileURLToPath(new URL('./src/lib', import.meta.url)) } },
  server: { headers: { 'X-Test': 'yes' } },
  build: { outDir: 'out' },
}))
