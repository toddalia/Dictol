const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')

async function loadWindowChrome() {
  const filename = path.resolve(__dirname, '../../src/shared/window-chrome.ts')
  const source = fs.readFileSync(filename, 'utf8')
  const output = await esbuild.transform(source, {
    loader: 'ts',
    format: 'cjs'
  })
  const compiled = new Module(filename, module)
  compiled._compile(output.code, filename)
  return compiled.exports
}

test('hasNativeRoundedWindow matches macOS and Windows 11 builds only', async () => {
  const { hasNativeRoundedWindow } = await loadWindowChrome()

  assert.equal(hasNativeRoundedWindow('darwin', '15.4.0'), true)
  assert.equal(hasNativeRoundedWindow('darwin', '26.0.0'), true)
  assert.equal(hasNativeRoundedWindow('win32', '10.0.19045'), false)
  assert.equal(hasNativeRoundedWindow('win32', '10.0.21999'), false)
  assert.equal(hasNativeRoundedWindow('win32', '10.0.22000'), true)
  assert.equal(hasNativeRoundedWindow('win32', '10.0.22621'), true)
  assert.equal(hasNativeRoundedWindow('win32', '10.0.26100'), true)
  assert.equal(hasNativeRoundedWindow('win32', 'invalid'), false)
  assert.equal(hasNativeRoundedWindow('linux', '6.8.0'), false)
})

test('chrome material preserves macOS and Windows 11 22H2+ boundaries', async () => {
  const {
    getMainWindowChromeMaterial,
    getSelectionSurfaceChromeMaterial,
    isMacosLiquidGlassVersion
  } = await loadWindowChrome()

  assert.equal(isMacosLiquidGlassVersion('darwin', '25.6.0'), false)
  assert.equal(isMacosLiquidGlassVersion('darwin', '26.0.0'), true)
  assert.equal(isMacosLiquidGlassVersion('win32', '26.0.0'), false)

  assert.equal(getMainWindowChromeMaterial('darwin', '15.4.0'), 'vibrancy')
  assert.equal(getMainWindowChromeMaterial('win32', '10.0.19045'), null)
  assert.equal(getMainWindowChromeMaterial('win32', '10.0.22000'), null)
  assert.equal(getMainWindowChromeMaterial('win32', '10.0.22621'), 'mica')
  assert.equal(getMainWindowChromeMaterial('linux', '6.8.0'), null)

  assert.equal(getSelectionSurfaceChromeMaterial('darwin', '15.4.0'), 'vibrancy')
  assert.equal(getSelectionSurfaceChromeMaterial('darwin', '26.0.0'), 'glass')
  assert.equal(getSelectionSurfaceChromeMaterial('win32', '10.0.19045'), null)
  assert.equal(getSelectionSurfaceChromeMaterial('win32', '10.0.22000'), null)
  assert.equal(getSelectionSurfaceChromeMaterial('win32', '10.0.22621'), 'acrylic')
  assert.equal(getSelectionSurfaceChromeMaterial('linux', '6.8.0'), null)
})
