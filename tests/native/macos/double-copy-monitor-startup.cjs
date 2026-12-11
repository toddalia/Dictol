/* eslint-disable @typescript-eslint/no-require-imports */
// Run in a macOS desktop session with input monitoring permission.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { test } = require('node:test')
const native = require('../../../native/accessibility')

test('copy state and monitor exports are available without selection-hook', () => {
  const state = native.getCopyState()
  assert.ok(state)
  assert.equal(typeof state.source, 'string')
  assert.ok(Number.isInteger(state.sequence))
  assert.throws(() => native.startDoubleCopyMonitor(null), TypeError)
})

test('monitor is ready on return and can stop and restart immediately', () => {
  try {
    for (let i = 0; i < 10; i++) {
      assert.equal(
        native.startDoubleCopyMonitor(() => {}),
        true
      )
      native.stopDoubleCopyMonitor()
    }
  } finally {
    native.stopDoubleCopyMonitor()
  }
})

test('an active monitor is cleaned up when the Node environment exits', () => {
  const child = spawnSync(
    process.execPath,
    [
      '-e',
      `
    const native = require(${JSON.stringify(require.resolve('../../../native/accessibility'))})
    if (!native.startDoubleCopyMonitor(() => {})) process.exitCode = 1
  `
    ],
    { timeout: 5000, encoding: 'utf8' }
  )
  assert.equal(child.error, undefined)
  assert.equal(child.status, 0, child.stderr)
})
