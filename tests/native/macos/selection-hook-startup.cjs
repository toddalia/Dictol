/* eslint-disable @typescript-eslint/no-require-imports */
// Run in a macOS desktop session with input monitoring permission.
const assert = require('node:assert/strict')
const { test } = require('node:test')
const SelectionHook = require('selection-hook')

test('copy sampling is available immediately after a cold start', () => {
  const hook = new SelectionHook()
  try {
    assert.equal(hook.start({ selectionPassiveMode: true, enableClipboard: false }), true)
    assert.equal(hook.setCopySamplingEnabled(true), true)
  } finally {
    hook.cleanup()
  }
})
