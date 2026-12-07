import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

function publishBuild() {
  const id = process.env.GITHUB_SHA || 'dev'
  const base = process.env.VITE_BASE || '/'
  return {
    name: 'publish-build',
    transformIndexHtml(html) {
      return html.replaceAll('__BUILD_ID__', id).replaceAll('__BASE__', base)
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ id }),
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), publishBuild()],
  base: process.env.VITE_BASE || '/',
})
