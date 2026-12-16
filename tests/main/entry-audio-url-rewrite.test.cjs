/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')

async function loadModules() {
  const root = path.resolve(__dirname, '../..')
  const result = await esbuild.build({
    stdin: {
      contents: [
        "export { processEntryContent } from './src/main/html-rewritter'",
        "export { createConcatenatedEntryDocument } from './src/main/concatenated-entry'",
        "export { rewriteNativeDictionaryResourceUrl, encodeNativeDictionaryAudioResourcePath, parseNativeDictionaryResourcePath } from './src/main/dictionary-entry-url'"
      ].join('\n'),
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false
  })

  const code = result.outputFiles[0].text
  const module = { exports: {} }
  new Function('module', 'exports', 'require', code)(module, module.exports, require)
  return module.exports
}

test('rewriteNativeDictionaryResourceUrl embeds the dictionary ID into sound links', async () => {
  const { rewriteNativeDictionaryResourceUrl } = await loadModules()

  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://hwd/bre/2/brelasdegood.mp3', 7),
    'sound://dictionary-7.dictol/hwd/bre/2/brelasdegood.mp3'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('snd://uk/wren.mp3', 3),
    'snd://dictionary-3.dictol/uk/wren.mp3'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('audio://a/b.mp3?x=1#y', 12),
    'audio://dictionary-12.dictol/a/b.mp3%3Fx%3D1%23y'
  )
})

test('rewriteNativeDictionaryResourceUrl keeps the resource path case-sensitive', async () => {
  const { rewriteNativeDictionaryResourceUrl } = await loadModules()

  // authority 段会被 URL 解析折叠成小写，但 MDD key 大小写敏感，必须按原样保留
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://ID4107451.spx', 7),
    'sound://dictionary-7.dictol/ID4107451.spx'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://HWD/Bre/2/X.mp3', 7),
    'sound://dictionary-7.dictol/HWD/Bre/2/X.mp3'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://hwd/a%20b.mp3', 7),
    'sound://dictionary-7.dictol/hwd/a%20b.mp3'
  )
  // 非法路径（含 .. 或反斜杠）保持原样
  assert.equal(rewriteNativeDictionaryResourceUrl('sound://a/../b.mp3', 7), 'sound://a/../b.mp3')
  assert.equal(rewriteNativeDictionaryResourceUrl('sound://a\\b.mp3', 7), 'sound://a\\b.mp3')
})

test('rewriteNativeDictionaryResourceUrl treats the payload as an opaque path', async () => {
  const { rewriteNativeDictionaryResourceUrl } = await loadModules()

  // 这些字符若走 URL 解析会被当端口、userinfo、fragment、query，归一化后都必须原样保留
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://a:b.mp3', 7),
    'sound://dictionary-7.dictol/a%3Ab.mp3'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://a@b.mp3', 7),
    'sound://dictionary-7.dictol/a%40b.mp3'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://a#b.mp3', 7),
    'sound://dictionary-7.dictol/a%23b.mp3'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://a?b.mp3', 7),
    'sound://dictionary-7.dictol/a%3Fb.mp3'
  )
  // 已带百分号编码的 payload 先解码一次再编码，保证 round-trip
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://a%23b.mp3', 7),
    'sound://dictionary-7.dictol/a%23b.mp3'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://100%.mp3', 7),
    'sound://dictionary-7.dictol/100%25.mp3'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('sound://u:p@h/a.mp3', 7),
    'sound://dictionary-7.dictol/u%3Ap%40h/a.mp3'
  )
})

test('encodeNativeDictionaryAudioResourcePath normalizes payloads for web URLs', async () => {
  const { encodeNativeDictionaryAudioResourcePath } = await loadModules()

  assert.equal(encodeNativeDictionaryAudioResourcePath('sound://a:b.mp3'), 'a%3Ab.mp3')
  assert.equal(encodeNativeDictionaryAudioResourcePath('sound://hwd/bre/2/x.mp3'), 'hwd/bre/2/x.mp3')
  // 已归一化的链接也能再次取出路径
  assert.equal(
    encodeNativeDictionaryAudioResourcePath('sound://dictionary-7.dictol/a%23b.mp3'),
    'a%23b.mp3'
  )
  assert.equal(encodeNativeDictionaryAudioResourcePath('img/x.png'), null)
})

test('rewriteNativeDictionaryResourceUrl is idempotent and leaves other URLs untouched', async () => {
  const { rewriteNativeDictionaryResourceUrl } = await loadModules()

  const rewritten = 'sound://dictionary-7.dictol/hwd/bre/2/x.mp3'
  assert.equal(rewriteNativeDictionaryResourceUrl(rewritten, 7), rewritten)
  assert.equal(rewriteNativeDictionaryResourceUrl(rewritten, 9), rewritten)

  assert.equal(rewriteNativeDictionaryResourceUrl('img/spkr_g.png', 7), 'img/spkr_g.png')
  assert.equal(
    rewriteNativeDictionaryResourceUrl('entry://dictionary-7/good', 7),
    'entry://dictionary-7/good'
  )
  assert.equal(
    rewriteNativeDictionaryResourceUrl('https://example.com/a.mp3', 7),
    'https://example.com/a.mp3'
  )
  assert.equal(rewriteNativeDictionaryResourceUrl('sound://hwd/a.mp3', 0), 'sound://hwd/a.mp3')
})

test('processEntryContent rewrites sound links and audio sources with the dictionary ID', async () => {
  const { processEntryContent } = await loadModules()

  const html =
    '<link href="lm6.css" rel="stylesheet" type="text/css"/>' +
    '<a href="sound://hwd/bre/2/brelasdegood.mp3"><img src="img/spkr_r.png"/></a>' +
    '<a href="entry://good">good</a>' +
    '<audio src="sound://exa/bre/e/p008-001327945.mp3"></audio>' +
    '<img src="file:///pics/bird.png" />'

  const output = processEntryContent(html, 7)

  assert.match(output, /href="sound:\/\/dictionary-7\.dictol\/hwd\/bre\/2\/brelasdegood\.mp3"/)
  assert.match(output, /src="sound:\/\/dictionary-7\.dictol\/exa\/bre\/e\/p008-001327945\.mp3"/)
  assert.match(output, /href="entry:\/\/dictionary-7\/good"/)
  assert.match(output, /src="img\/spkr_r\.png"/)
  assert.match(output, /src="pics\/bird\.png"/)
})

test('processEntryContent normalizes special characters in sound payloads', async () => {
  const { processEntryContent } = await loadModules()

  const html =
    '<a href="sound://a:b.mp3">1</a>' +
    '<a href="sound://a@b.mp3">2</a>' +
    '<a href="sound://a#b.mp3">3</a>' +
    '<audio src="sound://a?b.mp3"></audio>'

  const output = processEntryContent(html, 7)

  assert.match(output, /href="sound:\/\/dictionary-7\.dictol\/a%3Ab\.mp3"/)
  assert.match(output, /href="sound:\/\/dictionary-7\.dictol\/a%40b\.mp3"/)
  assert.match(output, /href="sound:\/\/dictionary-7\.dictol\/a%23b\.mp3"/)
  assert.match(output, /src="sound:\/\/dictionary-7\.dictol\/a%3Fb\.mp3"/)
})

test('createConcatenatedEntryDocument normalizes sound links for both targets', async () => {
  const { createConcatenatedEntryDocument } = await loadModules()

  const entries = [
    {
      dictionaryId: 7,
      dictionaryName: 'Test',
      html: '<a href="sound://a:b.mp3">play</a><audio src="sound://a#b.mp3"></audio>'
    }
  ]

  const electronHtml = createConcatenatedEntryDocument(entries, 'vertical', { target: 'electron' })
  assert.match(electronHtml, /href="sound:\/\/dictionary-7\.dictol\/a%3Ab\.mp3"/)
  assert.match(electronHtml, /src="sound:\/\/dictionary-7\.dictol\/a%23b\.mp3"/)

  const webHtml = createConcatenatedEntryDocument(entries, 'vertical', { target: 'web' })
  assert.match(webHtml, /href="\/api\/dict\/7\/a%3Ab\.mp3"/)
  assert.match(webHtml, /src="\/api\/dict\/7\/a%23b\.mp3"/)
})
