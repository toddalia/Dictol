const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')
const parse5 = require('parse5')

async function loadModules(parser = parse5, URLConstructor = URL) {
  const root = path.resolve(__dirname, '../..')
  const result = await esbuild.build({
    stdin: {
      contents: [
        "export { createEntryDocument, createWebEntryDocument } from './src/main/entry-document'",
        "export { createConcatenatedEntryDocument } from './src/main/aggregate-entry-rewriter'",
        "export { rewriteDictionaryCss } from './src/main/entry-css-rewriter'",
        "export { parseDictionaryAudioUrl, parseScopedResourceUrl, parseUnscopedResourcePath } from './src/main/dictionary-entry-url'",
        "export { applyElementRules, ruleGroup, getAttr, rewriteAnchorHrefGroup } from './src/main/entry-html-rewriter'"
      ].join('\n'),
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    external: ['parse5'],
    platform: 'node',
    format: 'cjs',
    write: false
  })

  const code = result.outputFiles[0].text
  const module = { exports: {} }
  const load = (id) => (id === 'parse5' ? parser : require(id))
  new Function('module', 'exports', 'require', 'URL', code)(
    module,
    module.exports,
    load,
    URLConstructor
  )
  return module.exports
}

test('resource URLs use the host as a path segment or a dictionary ID', async () => {
  const { parseUnscopedResourcePath, parseScopedResourceUrl } = await loadModules()
  for (const scheme of ['sound', 'snd', 'audio', 'file']) {
    const unscoped = `${scheme}://uk/a%23b.mp3`
    const scoped = `${scheme}://dictionary-7.dictol/uk/a%23b.mp3`
    assert.equal(parseScopedResourceUrl(unscoped, scheme), null)
    assert.equal(parseUnscopedResourcePath(unscoped, scheme), 'uk/a#b.mp3')
    assert.deepEqual(parseScopedResourceUrl(scoped, scheme), {
      dictionaryId: 7,
      resourcePath: 'uk/a#b.mp3'
    })
  }
  assert.equal(
    parseUnscopedResourcePath('file://icons/a%20b.svg?v=2#play', 'file', true),
    'icons/a%20b.svg?v=2#play'
  )
})

test('parseDictionaryAudioUrl returns the desktop URL and encoded web path', async () => {
  const { parseDictionaryAudioUrl } = await loadModules()

  assert.deepEqual(parseDictionaryAudioUrl('sound://a:b.mp3', 7), {
    url: 'sound://dictionary-7.dictol/a%3Ab.mp3',
    encodedPath: 'a%3Ab.mp3'
  })
  const raw = 'sound://hwd/bre/2/x.mp3'
  assert.deepEqual(parseDictionaryAudioUrl(raw), { url: raw, encodedPath: 'hwd/bre/2/x.mp3' })
  const rewritten = 'sound://dictionary-7.dictol/a%23b.mp3'
  assert.deepEqual(parseDictionaryAudioUrl(rewritten, 9), {
    url: rewritten,
    encodedPath: 'a%23b.mp3'
  })
  assert.equal(parseDictionaryAudioUrl('img/x.png'), null)
})

test('only audio links with a Dictol hostname need URL parsing', async (t) => {
  const URLConstructor = t.mock.fn(URL)
  const { parseDictionaryAudioUrl } = await loadModules(parse5, URLConstructor)
  for (const [input, path] of [
    ['sound://a:b.mp3', 'a%3Ab.mp3'],
    ['snd://Hwd/a#b?.mp3', 'Hwd/a%23b%3F.mp3'],
    ['audio://dictionary-0.dictol/a.mp3', 'dictionary-0.dictol/a.mp3'],
    ['sound://dictionary-7.dictol.other/a.mp3', 'dictionary-7.dictol.other/a.mp3']
  ]) {
    assert.equal(parseDictionaryAudioUrl(input, 7).encodedPath, path)
  }
  assert.equal(URLConstructor.mock.callCount(), 0)

  const rewritten = 'snd://dictionary-7.dictol/Hwd/a%23b%3F.mp3'
  assert.deepEqual(parseDictionaryAudioUrl(rewritten, 9), {
    url: rewritten,
    encodedPath: 'Hwd/a%23b%3F.mp3'
  })
  assert.equal(URLConstructor.mock.callCount(), 1)
})

test('single entries rewrite and inject resources in one parse and serialize pass', async (t) => {
  const parse = t.mock.fn(parse5.parse)
  const serialize = t.mock.fn(parse5.serialize)
  const { createEntryDocument } = await loadModules({ ...parse5, parse, serialize })
  const html =
    '<!DOCTYPE html><html lang="en"><head><title>Test</title></head>' +
    '<body class="entry"><a href="entry://word">word</a></body></html>'
  const output = createEntryDocument(html, '7', '.entry { color: red }')
  assert.equal(parse.mock.callCount(), 1)
  assert.equal(serialize.mock.callCount(), 1)
  assert.equal(serialize.mock.calls[0].arguments[0], parse.mock.calls[0].result)
  assert.ok(output.startsWith('<!DOCTYPE html><html lang="en"><head>'))
  assert.ok(output.includes('<title>Test</title>'))
  assert.ok(output.includes('<body class="entry"><a href="entry://dictionary-7/word">'))
  assert.ok(output.includes('http-equiv="Content-Security-Policy"'))
  assert.ok(output.includes('<style id="dictol-custom-style">.entry { color: red }</style>'))
  assert.ok(output.includes('entry-context-menu.js'))

  parse.mock.resetCalls()
  serialize.mock.resetCalls()
  const preview = createEntryDocument('<img src="file://pics/bird.png">', '7', '.entry {}', {
    includeContextMenu: false,
    includeCustomCss: false
  })
  assert.equal(parse.mock.callCount(), 1)
  assert.equal(serialize.mock.callCount(), 1)
  assert.ok(preview.includes('<body><img src="pics/bird.png" loading="lazy">'))
  assert.ok(preview.includes('entry-base.js'))
  assert.doesNotMatch(preview, /dictol-custom-style|entry-context-menu/)
})

test('desktop document assembly leaves aggregate links scoped to their dictionary', async () => {
  const { createEntryDocument, createConcatenatedEntryDocument } = await loadModules()
  const aggregate = createConcatenatedEntryDocument([
    {
      dictionaryId: 7,
      dictionaryName: 'Test',
      records: [{ headword: 'word', html: '<a href="entry://word">word</a>' }]
    }
  ])
  const output = createEntryDocument(aggregate, 'aggregate')
  assert.ok(output.includes('href="entry://dictionary-7/word"'))
  assert.ok(output.includes('name="dictol-entry-mode" content="aggregate"'))
})

test('single and aggregate entries rewrite file sources with or without slashes', async () => {
  const { createEntryDocument, createConcatenatedEntryDocument } = await loadModules()
  for (const prefix of ['file:', 'file:/', 'file://', 'file:///', 'FILE:']) {
    const html = `<img src="${prefix}images/a.png">`
    const single = createEntryDocument(html, '7')
    assert.ok(single.includes('src="images/a.png"'), prefix)

    const entries = [
      { dictionaryId: 7, dictionaryName: 'Test', records: [{ headword: 'word', html }] }
    ]
    const desktop = createConcatenatedEntryDocument(entries, 'vertical', { target: 'electron' })
    assert.ok(desktop.includes('src="dictol-entry://dictionary-7.dictol/images/a.png"'), prefix)

    const web = createConcatenatedEntryDocument(entries, 'vertical', { target: 'web' })
    assert.ok(web.includes('src="/api/dict/7/images/a.png"'), prefix)
  }
  const unchanged = createEntryDocument('<img src="filex:images/a.png">', '7')
  assert.ok(unchanged.includes('src="filex:images/a.png"'))
  const invalidAggregate = createConcatenatedEntryDocument(
    [
      {
        dictionaryId: 7,
        dictionaryName: 'Test',
        records: [{ headword: 'word', html: '<img src="file:a%5cb.png">' }]
      }
    ],
    'vertical',
    { target: 'electron' }
  )
  assert.ok(invalidAggregate.includes('src="file:a%5cb.png"'))
})

test('createEntryDocument rewrites sound links and audio sources with the dictionary ID', async () => {
  const { createEntryDocument } = await loadModules()

  const html =
    '<link href="lm6.css" rel="stylesheet" type="text/css"/>' +
    '<a href="sound://hwd/bre/2/brelasdegood.mp3"><img src="img/spkr_r.png"/></a>' +
    '<a href="entry://good">good</a>' +
    '<audio src="sound://exa/bre/e/p008-001327945.mp3"></audio>' +
    '<img src="file:///pics/bird.png" />'

  const output = createEntryDocument(html, '7')

  assert.match(output, /href="sound:\/\/dictionary-7\.dictol\/hwd\/bre\/2\/brelasdegood\.mp3"/)
  assert.match(output, /src="sound:\/\/dictionary-7\.dictol\/exa\/bre\/e\/p008-001327945\.mp3"/)
  assert.match(output, /href="entry:\/\/dictionary-7\/good"/)
  assert.match(output, /src="img\/spkr_r\.png"/)
  assert.match(output, /src="pics\/bird\.png"/)
})

test('single and aggregate entries distinguish navigation, audio and ordinary links', async () => {
  const { createEntryDocument, createConcatenatedEntryDocument } = await loadModules()
  const html =
    '<a href="ENTRY:///word#sense">word</a><area href="entry://#sense">' +
    '<area href="snd://a#b.mp3"><a href="https://example.com/a.mp3">external</a>'
  const entries = [
    { dictionaryId: 7, dictionaryName: 'Test', records: [{ headword: 'word', html }] }
  ]
  const single = createEntryDocument(html, '7')
  const desktop = createConcatenatedEntryDocument(entries, 'vertical', { target: 'electron' })
  const web = createConcatenatedEntryDocument(entries, 'vertical', { target: 'web' })

  for (const output of [single, desktop, web]) {
    assert.ok(output.includes('href="entry://dictionary-7/word#sense"'))
    assert.ok(output.includes('href="#sense"'))
    assert.ok(output.includes('href="https://example.com/a.mp3"'))
  }
  for (const output of [single, desktop]) {
    assert.ok(output.includes('href="snd://dictionary-7.dictol/a%23b.mp3"'))
    assert.doesNotMatch(output, /data-dictol-audio/)
  }
  assert.ok(web.includes('href="/api/dict/7/a%23b.mp3" data-dictol-audio="1"'))
  assert.equal(web.match(/data-dictol-audio/g).length, 1)
})

test('createEntryDocument normalizes special characters in sound payloads', async () => {
  const { createEntryDocument } = await loadModules()

  const html =
    '<a href="sound://a:b.mp3">1</a>' +
    '<a href="sound://a@b.mp3">2</a>' +
    '<a href="sound://a#b.mp3">3</a>' +
    '<audio src="sound://a?b.mp3"></audio>'

  const output = createEntryDocument(html, '7')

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
      records: [
        {
          headword: 'word',
          html: '<a href="sound://a:b.mp3">play</a><audio src="sound://a#b.mp3"></audio>'
        }
      ]
    }
  ]

  const electronHtml = createConcatenatedEntryDocument(entries, 'vertical', { target: 'electron' })
  assert.doesNotMatch(electronHtml, /data-dictol-audio/)
  assert.match(electronHtml, /href="sound:\/\/dictionary-7\.dictol\/a%3Ab\.mp3"/)
  assert.match(electronHtml, /src="sound:\/\/dictionary-7\.dictol\/a%23b\.mp3"/)

  const webHtml = createConcatenatedEntryDocument(entries, 'vertical', { target: 'web' })
  assert.match(webHtml, /data-dictol-audio="1"/)
  assert.match(webHtml, /href="\/api\/dict\/7\/a%3Ab\.mp3"/)
  assert.match(webHtml, /src="\/api\/dict\/7\/a%23b\.mp3"/)

  entries[0].records[0].html = '<a href="sound://a.mp3" data-dictol-audio="custom">play</a>'
  const original = createConcatenatedEntryDocument(entries, 'vertical', { target: 'electron' })
  assert.match(original, /data-dictol-audio="custom"/)
})

test('audio payloads preserve literal percent signs alongside encoded characters', async () => {
  const { parseDictionaryAudioUrl } = await loadModules()
  assert.equal(parseDictionaryAudioUrl('sound://100%%20good.mp3').encodedPath, '100%25%20good.mp3')
  assert.equal(parseDictionaryAudioUrl('sound://100%/%2e%2e/x.mp3').encodedPath, null)
  assert.equal(parseDictionaryAudioUrl('sound://100%%5cx.mp3').encodedPath, null)
  assert.equal(parseDictionaryAudioUrl('sound://100%%2520.mp3').encodedPath, '100%25%2520.mp3')
})

test('aggregate media sources retain directories and use their own dictionary', async () => {
  const { createConcatenatedEntryDocument } = await loadModules()
  const entries = [
    {
      dictionaryId: 12,
      dictionaryName: 'Media',
      records: [
        {
          headword: 'word',
          html: '<audio><source src="snd://Hwd/bre/2/x.mp3"></audio><video src="audio://100%%20good.mp3"></video><audio src="sound://dir/../x.mp3"></audio>'
        }
      ]
    }
  ]
  for (const target of ['electron', 'web']) {
    const html = createConcatenatedEntryDocument(entries, 'vertical', { target })
    assert.ok(html.includes('src="sound://dir/../x.mp3"'))
    const prefix = target === 'web' ? '/api/dict/12/' : 'dictionary-12.dictol/'
    assert.ok(html.includes(`src="${target === 'web' ? '' : 'snd://'}${prefix}Hwd/bre/2/x.mp3"`))
    assert.ok(
      html.includes(`src="${target === 'web' ? '' : 'audio://'}${prefix}100%25%20good.mp3"`)
    )
  }
})

test('aggregate documents wrap only explicit head and body elements', async () => {
  const { createConcatenatedEntryDocument, createEntryDocument, createWebEntryDocument } =
    await loadModules()
  const full =
    '<html class="original"><head data-label="A &amp; B"><link href="file://theme.css" rel="stylesheet">' +
    '<style>body.oxford > .word {color:red}</style><script src="dict.js"></script></head>' +
    '<body class="oxford" id="main" lang="en" style="height: 50vh"><p class="word">word</p></body></html>'
  const single = createEntryDocument(full, '7')
  assert.ok(single.includes('<body class="oxford" id="main" lang="en" style="height: 50vh">'))
  assert.doesNotMatch(single, /<dictol-(head|body)|dictol-body-7/)

  for (const target of ['electron', 'web']) {
    const render = (html) => {
      const content = createConcatenatedEntryDocument(
        [{ dictionaryId: 7, dictionaryName: 'Test', records: [{ headword: 'word', html }] }],
        'vertical',
        { target }
      )
      return target === 'web'
        ? createWebEntryDocument(content)
        : createEntryDocument(content, 'aggregate')
    }
    const doc = render(full)
    assert.ok(doc.includes('dictol-dictionary-section-7 original'))
    assert.ok(doc.includes('class="dictol-dictionary-entry dictol-dictionary-7"'))
    assert.ok(doc.includes('<dictol-head data-label="A &amp; B"><link'))
    assert.ok(doc.includes('theme.css?dictol-aggregate=1&amp;'))
    assert.ok(doc.includes('.dictol-body-7.oxford > .word'))
    assert.ok(
      doc.includes(
        '</script></dictol-head><dictol-body class="dictol-body-7 oxford" id="main" lang="en"'
      )
    )
    assert.ok(doc.includes('<p class="word">word</p></dictol-body>'))
    assert.ok(
      doc.includes(target === 'web' ? 'height: calc(50 * var(--dictol-vh, 8px))' : 'height: 50vh')
    )

    const fragment = render('<style>.word{color:red}</style><!-- <body> --><p>word</p>')
    assert.doesNotMatch(fragment, /<dictol-(head|body)/)
    assert.ok(
      fragment.includes('class="dictol-dictionary-entry dictol-dictionary-7 dictol-body-7"')
    )
    assert.ok(fragment.includes('<p>word</p>'))

    const headOnly = render('<HEAD><title>Title</title></HEAD><p>word</p>')
    assert.ok(headOnly.includes('<dictol-head><title>Title</title></dictol-head><p>word</p>'))
    assert.doesNotMatch(headOnly, /<dictol-body/)
    assert.ok(headOnly.includes('dictol-dictionary-7 dictol-body-7'))

    const bodyOnly = render('<body><p>word</p></body>')
    assert.ok(bodyOnly.includes('<dictol-body class="dictol-body-7"><p>word</p></dictol-body>'))
    assert.doesNotMatch(bodyOnly, /<dictol-head/)
  }
})

test('external CSS scopes body independently of entry structure', async () => {
  const { rewriteDictionaryCss } = await loadModules()
  for (const target of ['electron', 'web']) {
    const css = rewriteDictionaryCss(
      'html body > .word, :root .title, body#main, .word {color:red}',
      8,
      { target }
    )
    assert.ok(css.includes('.dictol-dictionary-section-8 .dictol-body-8 > .word'))
    assert.ok(css.includes('.dictol-dictionary-section-8 .title'))
    assert.ok(css.includes('.dictol-body-8#main'))
    assert.match(css, /\.dictol-dictionary-8\s+\.word/)
  }
})

test('rewriteAnchorHrefGroup rewrites a and area hrefs but leaves link elements alone', async () => {
  const { applyElementRules, rewriteAnchorHrefGroup } = await loadModules()
  const document = parse5.parse(
    '<link href="entry://word"><a href="entry://word">word</a><area href="entry://word">'
  )
  applyElementRules(document, [rewriteAnchorHrefGroup], { dictionaryId: 7, target: 'electron' })
  const html = parse5.serialize(document)
  assert.ok(html.includes('<a href="entry://dictionary-7/word">'))
  assert.ok(html.includes('<area href="entry://dictionary-7/word">'))
  assert.ok(html.includes('<link href="entry://word">'))
})

test('applyElementRules and ruleGroup gate transforms and support firstMatch', async () => {
  const { applyElementRules, ruleGroup, getAttr } = await loadModules()
  const document = parse5.parse('<a href="one">1</a><p>skip</p>')
  const log = []

  const linkGroup = ruleGroup(
    (_element, { tagName }) => tagName === 'a',
    [
      {
        match: (element) => getAttr(element, 'href')?.value === 'one',
        transform: (element) => {
          log.push('first')
          getAttr(element, 'href').value = 'two'
        }
      },
      {
        match: () => true,
        transform: () => {
          log.push('second')
        }
      }
    ],
    { firstMatch: true }
  )

  applyElementRules(document, [linkGroup], { dictionaryId: 1, target: 'electron' })
  assert.deepEqual(log, ['first'])
  assert.match(parse5.serialize(document), /<a href="two">1<\/a><p>skip<\/p>/)
})

test('records are rewritten independently and joined only at the document boundary', async () => {
  const { createEntryDocument, createConcatenatedEntryDocument } = await loadModules()
  const records = [
    { headword: 'go', html: '<html class="first"><body class="verb"><div>one' },
    { headword: 'went', html: '<p>two</p>' },
    {
      headword: 'go',
      html: '<html class="last"><body class="noun"><img src="file://pic.png">three</body></html>'
    }
  ]
  const single = createEntryDocument(records, '7', '', { markHeadwords: true })
  const ordinary = createEntryDocument(records.slice(0, 2), '7')
  assert.match(
    ordinary,
    /one<\/div>.*<hr class="dictol-entry-separator" data-headword-change="">.*<p>two<\/p>/
  )
  const aggregate = (target) =>
    createConcatenatedEntryDocument(
      [
        {
          dictionaryId: 7,
          dictionaryName: 'Test',
          records,
          markHeadwords: true,
          customCss: '.word{color:red}'
        }
      ],
      'vertical',
      { target }
    )
  for (const html of [single, aggregate('electron'), aggregate('web')]) {
    assert.deepEqual(
      [...html.matchAll(/data-dictol-headword="([^"]+)"/g)].map((m) => m[1]),
      ['go', 'went', 'go']
    )
    assert.equal(html.match(/dictol-entry-separator/g)?.length, 2)
    assert.match(html, /first.*verb.*one<\/div>.*two.*last.*noun.*three/)
    assert.doesNotMatch(html, /file:\/\/pic/)
    assert.equal(html.match(/<html\b/g)?.length ?? 0, html === single ? 1 : 0)
  }
  assert.equal(aggregate('web').match(/data-dictionary-custom-css=/g)?.length, 1)
})

test('single marked document preserves native root attributes, scripts and body children', async () => {
  const { createEntryDocument } = await loadModules()
  const html = createEntryDocument(
    [
      {
        headword: 'a"b',
        html: '<html lang="en"><head><script src="dict.js"></script></head><body data-dictol-headword="wrong" class="sense"><p>one</p></body></html>'
      }
    ],
    '7',
    'body.sense > p { color: red }',
    { markHeadwords: true }
  )
  assert.match(html, /<html lang="en">/)
  assert.match(html, /<body class="sense" data-dictol-headword="a&quot;b"><p>one<\/p><\/body>/)
  assert.match(html, /body\.sense > p/)
  assert.equal(html.match(/src="dict.js"/g)?.length, 1)
  assert.doesNotMatch(html, /dictol-html|dictol-body|dictol-entry-separator/)
})

test('plain fragments retain direct children and use the same scoped external stylesheet URL', async () => {
  const { createEntryDocument, createConcatenatedEntryDocument } = await loadModules()
  const records = ['one', 'two'].map((headword) => ({
    headword,
    html: '<link rel="stylesheet" href="css/main.css"><p>' + headword + '</p>'
  }))
  const standalone = createEntryDocument(records, '7')
  assert.match(
    standalone,
    /<body class="dictol-dictionary-7 dictol-body-7"><link[^>]+><p>one<\/p><hr/
  )
  for (const html of [
    standalone,
    createEntryDocument(records, '7', '', { markHeadwords: true }),
    createConcatenatedEntryDocument([{ dictionaryId: 7, dictionaryName: 'Seven', records }])
  ]) {
    assert.doesNotMatch(html, /<dictol-(html|body)/)
    assert.equal(
      html.match(
        /href="dictol-entry:\/\/dictionary-7.dictol\/css\/main.css\?dictol-aggregate=1&amp;dictol-css=5"/g
      )?.length,
      2
    )
  }
})

test('CSS rewriting preserves unparsable stylesheets and skips individual invalid selectors', async (t) => {
  const { rewriteDictionaryCss } = await loadModules()
  t.mock.method(console, 'warn', () => undefined)
  const malformed = '.word{color:red} .broken {'
  assert.equal(rewriteDictionaryCss(malformed, 7), malformed)
  const partial = rewriteDictionaryCss('.word{color:red} .broken]{color:blue}', 7)
  assert.match(partial, /\.dictol-dictionary-7 .word/)
  assert.doesNotMatch(partial, /blue/)
})
