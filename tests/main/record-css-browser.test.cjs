const { test } = require('node:test')
const assert = require('node:assert/strict')
const { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { execFileSync } = require('node:child_process')
const esbuild = require('esbuild')

const chrome =
  process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

test(
  'Chromium applies scoped document selectors without leaking between dictionaries',
  {
    skip: !existsSync(chrome) && 'Set CHROME_BIN to run the browser check'
  },
  () => {
    const root = resolve(__dirname, '../..')
    const build = esbuild.buildSync({
      stdin: {
        contents: [
          "export { createEntryDocument } from './src/main/entry-document'",
          "export { createConcatenatedEntryDocument } from './src/main/aggregate-entry-rewriter'"
        ].join('\n'),
        resolveDir: root
      },
      platform: 'node',
      bundle: true,
      write: false,
      packages: 'external'
    })
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', build.outputFiles[0].text)(
      mod,
      mod.exports,
      require
    )
    const { createEntryDocument, createConcatenatedEntryDocument } = mod.exports
    const records = [
      {
        headword: 'go',
        html: `<html class="first" lang="en"><head data-test="a">
        <style>html.first[lang=en] > body.verb > .word { --verb: yes }
        body > .word { --direct: yes } .word { --local: yes }</style></head>
        <body class="verb"><p class="word">A</p><script>window.order = ['A']</script></body></html>`
      },
      { headword: 'go', html: '<script>window.order.push("B")</script><p class="word">B</p>' },
      {
        headword: 'went',
        html: `<html id="last"><head><style>:root#last > body.noun > .word { --noun: yes }</style></head>
        <body class="noun"><p class="word">C</p><script>window.order.push("C")</script></body></html>`
      }
    ]
    const customCss = 'body.noun > .word { --custom: yes }'
    const entries = [
      { dictionaryId: 7, dictionaryName: 'One', records, markHeadwords: true, customCss },
      {
        dictionaryId: 8,
        dictionaryName: 'Two',
        records: [{ headword: 'go', html: '<p class="word">D</p>' }]
      }
    ]
    const dir = mkdtempSync(join(tmpdir(), 'dictol-record-css-'))
    try {
      const css = readFileSync(join(root, 'resources/dictionary-entry.css'), 'utf8')
      for (const mode of ['single', 'electron', 'web']) {
        const html =
          mode === 'single'
            ? createEntryDocument(records, '7', customCss, { markHeadwords: true })
            : createConcatenatedEntryDocument(entries, 'vertical', { target: mode })
        const file = join(dir, mode + '.html')
        const check = `<script>
        const rows = [...document.querySelectorAll('.word')].map(el => {
          const style = getComputedStyle(el)
          return ['verb','noun','direct','local','custom'].filter(k => style.getPropertyValue('--'+k).trim()).join('+')
        })
        const [line, divider] = document.querySelectorAll('hr.dictol-entry-separator')
        const styles = ['light', 'dark'].map(scheme => {
          document.documentElement.style.colorScheme = scheme
          const a = getComputedStyle(line)
          const b = getComputedStyle(divider)
          const dot = getComputedStyle(divider, '::before')
          return [a.height, a.backgroundImage.includes('linear-gradient'), b.backgroundSize,
            b.justifyItems, b.marginTop, dot.content === '""', dot.width, dot.height, dot.borderRadius,
            dot.boxShadow.includes('-12px 0px') && dot.boxShadow.includes(' 12px 0px'), dot.backgroundColor,
            divider.offsetWidth < line.offsetWidth].join('/')
        })
        document.body.dataset.separators = styles.join('|')
        document.body.dataset.result = rows.join(',') + ':' + window.order.join('')
      </script>`
        writeFileSync(
          file,
          (mode === 'single'
            ? html.replace('</head>', '<style>' + css + '</style></head>')
            : '<!doctype html><style>' + css + '</style>' + html
          ).replace('</body>', check + '</body>')
        )
        const rendered = execFileSync(
          chrome,
          [
            '--headless',
            '--disable-background-networking',
            '--no-first-run',
            '--user-data-dir=' + dir,
            '--dump-dom',
            file
          ],
          { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }
        )
        assert.equal(
          rendered.match(/data-separators="([^"]*)"/)?.[1],
          ['rgb(152, 162, 147)', 'rgb(164, 175, 158)']
            .map((color) => `1px/true/100% 1px/center/12px/true/4px/4px/50%/true/${color}/true`)
            .join('|'),
          mode
        )
        const expected = ['verb+direct+local', 'direct+local', 'noun+direct+local+custom']
        if (mode !== 'single') expected.push('') // The second dictionary uses the same .word class.
        assert.equal(
          rendered.match(/data-result="([^"]*)"/)?.[1],
          expected.join(',') + ':ABC',
          mode
        )
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
