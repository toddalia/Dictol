const q = (x) => document.querySelector(x),
  all = (x) => Array.from(document.querySelectorAll(x)),
  words = all('.sentence button'),
  sentence = q('.sentence').textContent.trim().replace(/\s+/g, ' ')
const data = [
  ['/ˈsɪŋɡəl/', '仅仅一个', '修饰 sentence，强调哪怕只有一句话，也可能让人久久难忘。'],
  [
    '/ˈlɪŋɡər/',
    '萦绕，久久不散',
    '与 in your mind 连用，表示一句话在脑海中停留了很久，读完后仍不时想起。'
  ],
  [
    '/tɜːnd/',
    '翻过（书页）',
    'turn 的过去分词。has been turned 表示最后一页已经翻过，整本书已读完。'
  ]
]

const entries = [
  [
    ['adj.', 'only one　单一的，唯一的', 'A single light shone in the distance.'],
    ['用法', '放在可数名词的单数形式前，强调数量只有一个。', 'Not a single word was spoken.'],
    ['例句', 'She read the book in a single sitting.', '她一口气读完了这本书。']
  ],
  [
    [
      'verb　[ I ]',
      'to stay longer than expected　逗留；徘徊',
      'We lingered over coffee until noon.'
    ],
    [
      '用法　linger on',
      '指声音、记忆或气味在事情结束后仍未消散。',
      'The melody lingered on after the concert.'
    ],
    ['例句', 'The scent of tea lingered in the room.', '房间里还萦绕着淡淡的茶香。']
  ],
  [
    [
      'verb　turn 的过去式及过去分词',
      'to move a page over　翻动书页',
      'She turned the page slowly.'
    ],
    ['用法　turn to', '翻到某一页时，用 turn to 加页码。', 'He turned to page twelve.'],
    ['例句', 'He turned the map over.', '他把地图翻了过来。']
  ]
]
const extra = [
  ['to remain for a time　持续，久久不消失', 'A smile lingered on her face.'],
  ['linger over something　慢慢享用，细细品味', 'They lingered over dinner.'],
  ['We lingered at the door, reluctant to leave.', '我们在门边流连，迟迟不愿离去。']
]
function def(i, d, full = false) {
  const [type, meaning, ex] = entries[i][d]
  return (
    '<div class="def d' +
    d +
    '"><strong>' +
    words[i].textContent +
    '</strong><small>' +
    data[i][0] +
    '</small><i>' +
    type +
    '</i><p>' +
    meaning +
    '</p><p class=example>' +
    ex +
    '</p>' +
    (full
      ? '<hr style="border:0;border-top:1px solid #eee;margin:19px 0"><p>' +
        extra[d][0] +
        '</p><p class=example>' +
        extra[d][1] +
        '</p>'
      : '') +
    '</div>'
  )
}
const mark = (list, i) =>
  list.forEach((b, j) => {
    b.classList.toggle('on', i === j)
    b.setAttribute('aria-pressed', i === j)
  })
let current = 1,
  dic = 0,
  pinned = false
const stars = new Set()
const tabs = all('.dictpane button')
function silentPreview(b) {
  b.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 240 })
}
function icon(name) {
  return `<svg width="16" height="16" aria-hidden="true"><use href="./assets/icons.svg#${name}"></use></svg>`
}
function toolbar(context, word) {
  const button = (label, name, highlight = false) =>
    `<button class="${highlight ? 'scan' : ''}" title="${label}">${icon(name)}</button>`
  return [
    context ? icon('scan-search') + '<b>语境查词</b>' : `<b>${word}</b>`,
    button('朗读', 'volume-2'),
    context
      ? button('返回词典', 'book-open', true)
      : '<button style="font:bold 11px Arial" title="AI 解释">AI</button>' +
        button('AI 语境查词', 'scan-text', true),
    button('收藏', 'star'),
    context ? '' : button('查看词典', 'external-link'),
    button('置顶', 'pin'),
    button('关闭', 'x')
  ].join('')
}
function render(context = false) {
  const w = words[current].textContent
  q('.window').hidden = false
  words.forEach((b, j) => b.classList.toggle('active', j === current))
  q('#head').innerHTML = toolbar(context, w)
  q('.dictpane').hidden = context
  q('#meaning').hidden = !context
  mark(tabs, dic)
  q('#lookup').innerHTML = def(current, dic)
  q('.word').textContent = w
  ;['.ipa', '.meaning', '.usage'].forEach((x, j) => (q(x).textContent = data[current][j]))
  q('blockquote').innerHTML = sentence.replace(w, '<mark>' + w + '</mark>')
  q('.hint').textContent = context
    ? '点击书本图标，返回当前词典'
    : '点扫描图标查看语境，或切换词典读释义'
  all('#head button').forEach((b) => {
    const t = b.title
    b.classList.toggle('on', t === '置顶' ? pinned : t === '收藏' && stars.has(current))
    b.onclick = () => {
      if (t === '关闭') {
        q('.window').hidden = true
        q('.hint').textContent = '点选单词重新查词'
        return
      }
      if (t === '收藏') {
        stars.has(current) ? stars.delete(current) : stars.add(current)
        b.classList.toggle('on', stars.has(current))
        return
      }
      if (t === '置顶') {
        pinned = !pinned
        b.classList.toggle('on', pinned)
        return
      }
      if (t === '朗读') return silentPreview(b)
      if (t === '查看词典') {
        q('#library').scrollIntoView()
        return
      }
      if (t === 'AI 解释') {
        q('.hint').textContent = '本页演示语境查询，请点击 AI 右侧的扫描图标。'
        return
      }
      if (t === '返回词典') render(false)
      if (t === 'AI 语境查词') render(true)
    }
  })
}
words.forEach((b, j) => {
  b.onclick = () => {
    current = j
    render(false)
  }
  b.onpointerenter = (e) => {
    if (e.pointerType === 'mouse' && !pinned && current !== j) b.click()
  }
})
tabs.forEach(
  (b, j) =>
    (b.onclick = () => {
      dic = j
      render(false)
    })
)
q('.context button').onclick = (e) => silentPreview(e.currentTarget)
render(false)
const views = all('#layouts button'),
  books = all('.pages button'),
  stack = q('.stack')
let view = 0,
  book = 0
function layout(i) {
  view = i
  mark(views, i)
  mark(books, book)
  stack.className = 'stack ' + ['vertical', 'wide', 'solo'][i]
  q('#layout').innerHTML = icon(i === 1 ? 'rows-2' : 'columns-2')
  q('#layout').hidden = i === 2
  stack.innerHTML =
    i === 2
      ? def(1, book, true)
      : books
          .map(
            (b, j) =>
              '<details class=panel open><summary><svg width="14" height="14" aria-hidden="true"><use href="./assets/icons.svg#chevron-down"></use></svg>' +
              b.innerHTML +
              '</summary>' +
              def(1, j, i === 1) +
              '</details>'
          )
          .join('')
  stack.scrollTop = stack.scrollLeft = 0
}
views.forEach(
  (b, j) =>
    (b.onclick = () => {
      book = 0
      layout(j)
    })
)
books.forEach(
  (b, j) =>
    (b.onclick = () => {
      book = j
      mark(books, j)
      if (view === 2) return layout(2)
      const el = stack.children[j]
      el.open = true
      stack.scrollTo({
        top: view === 0 ? el.offsetTop - stack.children[0].offsetTop : 0,
        left: view === 1 ? el.offsetLeft - stack.children[0].offsetLeft : 0,
        behavior: 'smooth'
      })
    })
)
q('#layout').onclick = () => layout(view === 1 ? 0 : 1)
layout(0)
const imageDialog = q('#imageDialog')
all('.inspect,.preview').forEach(
  (b) =>
    (b.onclick = () => {
      const src = (b.matches('.preview') ? b : b.closest('section')).querySelector('img'),
        img = q('#imageDialog img')
      img.src = src.dataset.full ?? src.src
      img.alt = src.alt
      imageDialog.showModal()
    })
)
imageDialog.onclick = () => imageDialog.close()
const translations = [
  sentence,
  '有时，翻完最后一页很久了，某句话仍萦绕在脑海里。',
  '有时候，即使已读完全书，一句话也会让你久久难忘。',
  '有时，书页早已翻完，某句话却还在心头回响。'
]
all('.box p').forEach((p, j) => (p.textContent = translations[j]))
q('.mini button').onclick = () => {
  q('#source').hidden = !q('#source').hidden
  q('.mini button').style.transform = q('#source').hidden ? 'rotate(180deg)' : ''
}
