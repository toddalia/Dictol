import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const root = new URL('../../', import.meta.url)
const workflowText = readFileSync(new URL('.github/workflows/release.yml', root), 'utf8')
const builderConfig = readFileSync(new URL('electron-builder.yml', root), 'utf8')
const packageJson = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))

test('release workflow triggers on v* tags and manual dispatch with safe publish defaults', () => {
  assert.match(workflowText, /^\s*tags:\n\s*-\s*'v\*'/m)
  assert.match(workflowText, /^\s*workflow_dispatch:/m)
  assert.match(workflowText, /publish:[\s\S]*?default:\s*false/)
  assert.match(workflowText, /draft:[\s\S]*?default:\s*true/)
})

test('release workflow uses least-privilege permissions and non-cancelling concurrency', () => {
  assert.match(workflowText, /^permissions:\n {2}contents:\s*read/m)
  assert.match(workflowText, /release:[\s\S]*?permissions:\n {6}contents:\s*write/)
  assert.match(
    workflowText,
    /concurrency:\n {2}group:\s*release-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress:\s*false/
  )
})

test('release workflow overrides ELECTRON_MIRROR and RUSTUP_TOOLCHAIN for CI runners', () => {
  assert.match(
    workflowText,
    /ELECTRON_MIRROR:\s*https:\/\/github\.com\/electron\/electron\/releases\/download\//
  )
  assert.match(workflowText, /RUSTUP_TOOLCHAIN:\s*stable/)
})

test('release workflow matrix covers macOS arm64, macOS x64, and Windows x64', () => {
  for (const entry of [
    {
      target_id: 'mac-arm64',
      os: 'macos-26',
      platform: 'mac',
      arch: 'arm64',
      rust_target: 'aarch64-apple-darwin'
    },
    {
      target_id: 'mac-x64',
      os: 'macos-26',
      platform: 'mac',
      arch: 'x64',
      rust_target: 'x86_64-apple-darwin'
    },
    {
      target_id: 'win-x64',
      os: 'windows-2025',
      platform: 'win',
      arch: 'x64',
      rust_target: 'x86_64-pc-windows-msvc'
    }
  ]) {
    const pattern = new RegExp(
      `target_id:\\s*${entry.target_id}\\n` +
        `\\s*os:\\s*${entry.os}\\n` +
        `\\s*platform:\\s*${entry.platform}\\n` +
        `\\s*arch:\\s*${entry.arch}\\n` +
        `\\s*rust_target:\\s*${entry.rust_target}`
    )
    assert.match(workflowText, pattern)
  }
  assert.match(workflowText, /fail-fast:\s*false/)
})

test('release workflow sets up Rust before npm ci and disables electron-builder auto-publish', () => {
  const rustSetupIndex = workflowText.indexOf('Set up Rust toolchain (macOS)')
  const npmCiIndex = workflowText.indexOf('run: npm ci')
  assert.ok(rustSetupIndex > 0 && npmCiIndex > rustSetupIndex)

  assert.match(
    workflowText,
    /npm run build:native -- --platform \$\{\{ matrix\.platform \}\} --arch \$\{\{ matrix\.arch \}\}/
  )
  assert.match(
    workflowText,
    /npm run build:electron -- --platform mac --arch \$\{\{ matrix\.arch \}\} -- --publish never/
  )
  assert.match(
    workflowText,
    /npm run build:electron -- --platform win --arch \$\{\{ matrix\.arch \}\} -- --publish never/
  )
})

test('release workflow checks Windows signing secret upfront and cleans up temporary certificates', () => {
  assert.match(workflowText, /WIN_CSC_PASSWORD:\s*\$\{\{ secrets\.WIN_CSC_PASSWORD \}\}/)
  assert.match(workflowText, /WIN_CSC_FILE_BASE64:\s*\$\{\{ secrets\.WIN_CSC_FILE_BASE64 \}\}/)
  assert.match(
    workflowText,
    /Clean up temporary Windows signing certificate[\s\S]*?if:\s*always\(\) && matrix\.platform == 'win'/
  )
})

test('release workflow asset names match package.json and electron-builder.yml patterns', () => {
  assert.equal(packageJson.name, 'dictol')
  assert.match(
    builderConfig,
    /dmg:\n {2}artifactName:\s*\$\{name\}-\$\{version\}-\$\{arch\}\.\$\{ext\}/
  )
  assert.match(
    builderConfig,
    /mac:[\s\S]*?artifactName:\s*\$\{name\}-\$\{version\}-\$\{arch\}-mac\.\$\{ext\}/
  )
  assert.match(
    builderConfig,
    /nsis:\n {2}artifactName:\s*\$\{name\}-\$\{version\}-\$\{arch\}-setup\.\$\{ext\}/
  )

  for (const expectedAsset of [
    'dictol-${APP_VERSION}-arm64.dmg',
    'dictol-${APP_VERSION}-arm64-mac.zip',
    'dictol-${APP_VERSION}-x64.dmg',
    'dictol-${APP_VERSION}-x64-mac.zip',
    'dictol-${APP_VERSION}-x64-setup.exe'
  ]) {
    assert.ok(workflowText.includes(expectedAsset), `Missing expected asset: ${expectedAsset}`)
  }
  assert.ok(workflowText.includes('SHA256SUMS.txt'))
})

test('release workflow validates tag version match and publishes only after all builds succeed', () => {
  assert.match(workflowText, /if \(isTagPush && process\.env\.REF_NAME !== expectedTag\)/)
  assert.match(
    workflowText,
    /release:\n {4}name: Publish GitHub Release\n {4}needs: \[prepare, build\]/
  )
  assert.match(workflowText, /if: needs\.prepare\.outputs\.should_publish == 'true'/)
  assert.match(workflowText, /gh release upload "\$RELEASE_TAG" "\$\{assets\[@\]\}" --clobber/)
  assert.match(workflowText, /release create "\$RELEASE_TAG"/)
})
