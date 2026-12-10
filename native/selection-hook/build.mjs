import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'

const arch = process.argv[2] ?? process.arch
const platform = process.platform
const target = `${platform}-${arch}`
if (!['darwin-arm64', 'darwin-x64', 'win32-x64'].includes(target)) {
  throw new Error(`Unsupported selection-hook build target: ${target}`)
}

const root = join(import.meta.dirname, '../..')
const modules = join(root, 'node_modules')
const upstream = join(modules, 'selection-hook')
const temporary = mkdtempSync(join(modules, '.selection-hook-'))
try {
  for (const file of ['src', 'package.json', 'binding.gyp']) {
    cpSync(join(upstream, file), join(temporary, file), { recursive: true })
  }
  const patchRoot = relative(root, temporary).replaceAll('\\', '/')
  execFileSync(
    'git',
    [
      'apply',
      `--directory=${patchRoot}`,
      `--include=${patchRoot}/binding.gyp`,
      `--include=${patchRoot}/src/${platform === 'darwin' ? 'mac' : 'windows'}/**`,
      join(import.meta.dirname, 'copy-sampling.patch')
    ],
    { cwd: root, stdio: 'inherit' }
  )

  const require = createRequire(import.meta.url)
  const nodeGyp = require.resolve('node-gyp/bin/node-gyp.js')
  const nodeRoot = dirname(dirname(process.execPath))
  const headers = existsSync(join(nodeRoot, 'include/node/node_api.h'))
    ? [`--nodedir=${nodeRoot}`]
    : []
  execFileSync(process.execPath, [nodeGyp, 'rebuild', `--arch=${arch}`, ...headers], {
    cwd: temporary,
    stdio: 'inherit'
  })
  copyFileSync(
    join(temporary, 'build/Release/selection-hook.node'),
    join(import.meta.dirname, 'prebuilds', target, 'selection-hook.node')
  )
} finally {
  rmSync(temporary, { force: true, recursive: true })
}
