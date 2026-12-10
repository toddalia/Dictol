import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '../..')
const relativePackage = 'node_modules/selection-hook'
const installed = join(root, relativePackage)
const { version } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
if (version !== '2.1.2') throw new Error(`Unexpected selection-hook version: ${version}`)

const index = readFileSync(join(installed, 'index.js'), 'utf8')
if (!index.includes('keyData.copySample = data.copySample;')) {
  execFileSync(
    'git',
    [
      'apply',
      `--directory=${relativePackage}`,
      `--include=${relativePackage}/index.js`,
      join(import.meta.dirname, 'copy-sampling.patch')
    ],
    { cwd: root, stdio: 'inherit' }
  )
}

for (const target of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
  const binary = join('prebuilds', target, 'selection-hook.node')
  copyFileSync(join(import.meta.dirname, binary), join(installed, binary))
}
