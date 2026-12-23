const assert = require('node:assert/strict')
const { test } = require('node:test')
const esbuild = require('esbuild')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

test('AiRichText preserves ordered list starts across example blockquotes', () => {
  const { outputFiles } = esbuild.buildSync({
    entryPoints: ['src/renderer/src/components/AiRichText.tsx'],
    tsconfig: 'tsconfig.web.json',
    bundle: true,
    platform: 'node',
    external: ['react', 'react/*'],
    loader: { '.css': 'empty' },
    write: false
  })
  const compiled = { exports: {} }
  new Function('module', 'require', outputFiles[0].text)(compiled, require)
  const content = '1. **动画**\n\n> computer animation\n\n2. **活力**\n\n> with animation\n\n3. **动效**'
  const html = renderToStaticMarkup(createElement(compiled.exports.AiRichText, { content }))
  const starts = Array.from(html.matchAll(/<ol\b[^>]*>/g), ([tag]) =>
    Number(tag.match(/start="(\d+)"/)?.[1] ?? 1)
  )
  assert.deepEqual(starts, [1, 2, 3])
})
