// Package the working demo UI as one file people can open without a dev server.
// Ignore all deployment settings and remove the wallet transport from this build.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const result = await build({
  root,
  mode: 'offline',
  envDir: false,
  envPrefix: '__OFFLINE_NO_CLIENT_CONFIG_',
  configFile: false,
  plugins: [{
    name: 'offline-demo',
    resolveId(id) { if (id === './wallet') return '\0demo-wallet' },
    load(id) {
      if (id === '\0demo-wallet') return "export function connectShield() { throw Error('Wallet disabled in this demo.') }"
    },
  }],
  build: { write: false, assetsInlineLimit: 100_000, modulePreload: false },
})
const output = (Array.isArray(result) ? result[0] : result).output
const entry = output.find(item => item.type === 'chunk' && item.isEntry)
const css = output.find(item => item.fileName.endsWith('.css'))
const index = output.find(item => item.fileName === 'index.html')
assert(entry && css && index, 'Missing demo entry, stylesheet or document')
const html = index.source
  .replace(/<script [^>]*src="[^"]+"><\/script>/, () => '<script type="module">' + entry.code.replaceAll('</script', '<\\/script') + '</script>')
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + css.source + '</style>')
assert(!html.includes('src="/assets/') && !html.includes('href="/assets/'))
assert(!html.includes('VITE_ALEO_NETWORK'), 'Offline build retained deployment configuration')
mkdirSync(root + 'dist', { recursive: true })
writeFileSync(root + 'dist/demo.html', html)
console.log('Open web/dist/demo.html to use the local demo.')
