import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { getNativeBuildTarget } from '../../scripts/build-target.mjs'

const packageRoot = import.meta.dirname
const { values } = parseArgs({ options: { target: { type: 'string' } } })
const target = getNativeBuildTarget(values.target)
const arch = target.startsWith('aarch64-') ? 'arm64' : 'x64'
const platformArch = `${process.platform}-${arch}`
const workDirectory = join(packageRoot, 'target', platformArch)

const release = 'hunspell-1.7.6'
const archive = join(packageRoot, 'vendor', `${release}.tar.gz`)
const expectedHash = '9c650ace31d4d8cc1da925a9507c3de1d50f1a54857af2f72429f517d5d53467'
const hash = createHash('sha256').update(readFileSync(archive)).digest('hex')
if (hash !== expectedHash) throw new Error(`Unexpected checksum for ${archive}`)

mkdirSync(workDirectory, { recursive: true })
execFileSync('tar', ['-xzf', archive, '-C', workDirectory, `${release}/src/hunspell`], {
  stdio: 'inherit'
})
copyFileSync(join(packageRoot, 'src', 'binding.gyp'), join(workDirectory, 'binding.gyp'))
copyFileSync(join(packageRoot, 'src', 'addon.cc'), join(workDirectory, 'addon.cc'))

const require = createRequire(import.meta.url)
const nodeGyp = require.resolve('node-gyp/bin/node-gyp.js')
const options = [`--arch=${arch}`, `--devdir=${join(packageRoot, 'target', 'node-gyp')}`]
const nodeRoot = resolve(dirname(process.execPath), '..')
if (process.platform === 'win32') {
  // Official Node builds can use LLVM LTO flags that MSVC cannot link.
  options.push('--enable-lto=false', '--enable-thin-lto=false')
} else if (existsSync(join(nodeRoot, 'include', 'node', 'node_api.h'))) {
  options.push(`--nodedir=${nodeRoot}`)
}
execFileSync(process.execPath, [nodeGyp, 'rebuild', ...options], {
  cwd: workDirectory,
  stdio: 'inherit'
})

const prebuildDirectory = join(packageRoot, 'prebuilds', platformArch)
const destination = join(prebuildDirectory, 'hunspell.node')
const temporary = `${destination}.${process.pid}.tmp`
mkdirSync(prebuildDirectory, { recursive: true })
copyFileSync(join(workDirectory, 'build', 'Release', 'hunspell.node'), temporary)
renameSync(temporary, destination)
console.log(`Generated Hunspell prebuild: ${destination}`)
