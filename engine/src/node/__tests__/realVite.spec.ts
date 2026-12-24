import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { findRealVite } from '../realVite'

let root: string
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'real-vite-')))
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const ours = { name: 'blood-vite', version: '8.4.501' }
const real = { name: 'vite', version: '8.4.6' }
function write(dir: string, manifest: object) {
  fs.mkdirSync(path.join(root, dir), { recursive: true })
  fs.writeFileSync(
    path.join(root, dir, 'package.json'),
    JSON.stringify(manifest),
  )
}
function link(from: string, to: string) {
  fs.mkdirSync(path.dirname(path.join(root, from)), { recursive: true })
  fs.symlinkSync(path.join(root, to), path.join(root, from), 'junction')
}

test('one that npm or Yarn put below the package that wants it', async () => {
  write('', { dependencies: { nuxt: '*' }, devDependencies: { vite: '*' } })
  write('node_modules/vite', ours)
  write('node_modules/nuxt', { dependencies: { '@nuxt/vite-builder': '*' } })
  write('node_modules/@nuxt/vite-builder', { dependencies: { vite: '*' } })
  expect(await findRealVite(root)).toStrictEqual([])
  write('node_modules/@nuxt/vite-builder/node_modules/vite', real)
  const found = [{ user: '@nuxt/vite-builder', version: '8.4.6' }]
  expect(await findRealVite(root)).toStrictEqual(found)
  fs.mkdirSync(path.join(root, 'src/deep'), { recursive: true })
  expect(await findRealVite(path.join(root, 'src/deep'))).toStrictEqual(found)
})

test('one in the store of pnpm, when a dependency of the project gets it', async () => {
  const store = 'node_modules/.pnpm'
  write('', { devDependencies: { astro: '*', vite: '*', other: '*' } })
  write(`${store}/blood-vite@8.4.501/node_modules/blood-vite`, ours)
  write(`${store}/vite@8.4.6/node_modules/vite`, real)
  write(`${store}/astro@7.0.0/node_modules/astro`, {
    dependencies: { vite: '*', other: '*' },
  })
  write(`${store}/other@1.0.0/node_modules/other`, {
    dependencies: { astro: '*' },
  })
  link(`node_modules/vite`, `${store}/blood-vite@8.4.501/node_modules/blood-vite`)
  link(`node_modules/astro`, `${store}/astro@7.0.0/node_modules/astro`)
  link(`node_modules/other`, `${store}/other@1.0.0/node_modules/other`)
  link(`${store}/astro@7.0.0/node_modules/other`, `${store}/other@1.0.0/node_modules/other`)
  // left in the store, or used by another project of the workspace
  expect(await findRealVite(root)).toStrictEqual([])
  link(`${store}/astro@7.0.0/node_modules/vite`, `${store}/vite@8.4.6/node_modules/vite`)
  expect(await findRealVite(root)).toStrictEqual([
    { user: 'astro', version: '8.4.6' },
  ])
})
