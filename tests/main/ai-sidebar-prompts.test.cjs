const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')

const root = path.resolve(__dirname, '../..')

function loadModule(entry, mocks = {}) {
  const result = esbuild.buildSync({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    write: false
  })
  const compiled = new Module(path.join(root, `${path.basename(entry)}.test.cjs`), module)
  compiled.filename = path.join(root, `${path.basename(entry)}.test.cjs`)
  compiled.paths = module.paths
  const originalLoad = Module._load
  Module._load = (request, parent, isMain) => {
    if (request in mocks) return mocks[request]
    return originalLoad(request, parent, isMain)
  }
  try {
    compiled._compile(result.outputFiles[0].text, compiled.filename)
  } finally {
    Module._load = originalLoad
  }
  return compiled.exports
}

test('defines the five sidebar quick actions in order and validates ids strictly', () => {
  const { AI_SIDEBAR_QUICK_ACTIONS, isAiSidebarQuickActionId } = loadModule(
    'src/shared/ai-quick-actions.ts'
  )

  assert.deepEqual(
    AI_SIDEBAR_QUICK_ACTIONS.map((action) => ({
      id: action.id,
      label: action.label,
      bubbleText: action.bubbleText
    })),
    [
      { id: 'synonyms', label: '近义词辨析', bubbleText: '近义词辨析' },
      { id: 'etymology', label: '词根词缀', bubbleText: '词根词缀记忆法' },
      { id: 'collocations', label: '地道搭配', bubbleText: '地道搭配与避坑' },
      { id: 'examples', label: '多语境例句', bubbleText: '多语境例句' },
      { id: 'confusables', label: '形近易混', bubbleText: '形近易混词对比' }
    ]
  )

  for (const action of AI_SIDEBAR_QUICK_ACTIONS) {
    assert.equal(isAiSidebarQuickActionId(action.id), true)
  }
  for (const invalid of ['', 'unknown', 'SYNONYMS', null, undefined, 123, {}]) {
    assert.equal(isAiSidebarQuickActionId(invalid), false)
  }
})

test('shares the initial lookup prompt between selection and sidebar', () => {
  const { getSelectionLookupSystemPrompt, getSidebarLookupSystemPrompt } = loadModule(
    'src/main/language-task-prompts.ts'
  )

  const selectionPrompt = getSelectionLookupSystemPrompt()
  const sidebarInitialPrompt = getSidebarLookupSystemPrompt(false)
  const sidebarFollowUpPrompt = getSidebarLookupSystemPrompt(true)

  assert.equal(selectionPrompt, sidebarInitialPrompt)
  assert.match(sidebarInitialPrompt, /语义概览.*按语义归类.*常用义在前[\s\S]*核心意象/)
  assert.doesNotMatch(sidebarInitialPrompt, /近义词速辨|记忆锚点|补充本地词典/)

  assert.match(sidebarFollowUpPrompt, /继续上一轮对话/)
  assert.doesNotMatch(sidebarFollowUpPrompt, /语义概览|核心意象|补充本地词典/)
})

test('injects distinct prompt instructions for every quick action', () => {
  const { AI_SIDEBAR_QUICK_ACTIONS } = loadModule('src/shared/ai-quick-actions.ts')
  const { getSidebarLookupSystemPrompt } = loadModule('src/main/language-task-prompts.ts')

  const expectedPhrases = {
    synonyms: /近义词深度辨析/,
    etymology: /词根词缀与词源记忆法/,
    collocations: /地道搭配与避坑/,
    examples: /多语境例句对比/,
    confusables: /形近与易混词对比/
  }

  for (const action of AI_SIDEBAR_QUICK_ACTIONS) {
    const prompt = getSidebarLookupSystemPrompt(true, action.id)
    assert.match(prompt, expectedPhrases[action.id])
    assert.match(prompt, /继续上一轮对话/)
  }
})

test('detects initial lookup turns and wraps switched terms in place', () => {
  const { isInitialLookupTurn, prepareLookupMessages } = loadModule(
    'src/main/language-task-prompts.ts'
  )

  // First lookup turn
  const initialMessages = [{ role: 'user', content: 'machine' }]
  assert.equal(isInitialLookupTurn('machine', initialMessages), true)
  const wrappedInitial = prepareLookupMessages('machine', initialMessages)
  assert.equal(wrappedInitial.length, 2)
  assert.match(wrappedInitial[0].content, /"machine"/)
  assert.equal(wrappedInitial[1].content, '请处理上方提供的原文。')

  // Follow-up turn on same term
  const followUpMessages = [
    { role: 'user', content: 'machine' },
    { role: 'assistant', content: '核心意象...' },
    { role: 'user', content: '近义词辨析' }
  ]
  assert.equal(isInitialLookupTurn('machine', followUpMessages), false)
  const wrappedFollowUp = prepareLookupMessages('machine', followUpMessages)
  assert.equal(wrappedFollowUp.length, 4)
  assert.match(wrappedFollowUp[0].content, /"machine"/)
  assert.equal(wrappedFollowUp[3].content, '近义词辨析')

  // Switched term via follow-search in the same conversation
  const switchedMessages = [
    { role: 'user', content: 'machine' },
    { role: 'assistant', content: 'machine 解释...' },
    { role: 'user', content: 'device' }
  ]
  assert.equal(isInitialLookupTurn('device', switchedMessages), true)
  const wrappedSwitched = prepareLookupMessages('device', switchedMessages)
  assert.equal(wrappedSwitched.length, 3)
  assert.equal(wrappedSwitched[0].content, 'machine')
  assert.equal(wrappedSwitched[1].content, 'machine 解释...')
  assert.match(wrappedSwitched[2].content, /"device"/)

  // Follow-up turn after switching term
  const afterSwitchFollowUp = [
    ...switchedMessages,
    { role: 'assistant', content: 'device 解释...' },
    { role: 'user', content: '词根词缀记忆法' }
  ]
  assert.equal(isInitialLookupTurn('device', afterSwitchFollowUp), false)
  const wrappedAfterSwitch = prepareLookupMessages('device', afterSwitchFollowUp)
  assert.equal(wrappedAfterSwitch.length, 5)
  assert.equal(wrappedAfterSwitch[0].content, 'machine')
  assert.match(wrappedAfterSwitch[2].content, /"device"/)
  assert.equal(wrappedAfterSwitch[4].content, '词根词缀记忆法')

  // Excerpt style: source text is JSON metadata not matching user prompt
  const excerptSource = JSON.stringify({ 原句: 'Hello world.' })
  const excerptMessages = [{ role: 'user', content: '请解释整句话的意思。' }]
  const wrappedExcerpt = prepareLookupMessages(excerptSource, excerptMessages)
  assert.equal(wrappedExcerpt.length, 2)
  assert.match(wrappedExcerpt[0].content, /Hello world/)
  assert.equal(wrappedExcerpt[1].content, '请处理上方提供的原文。')
})

test('rejects invalid quickAction values in AiController start-chat IPC handler', () => {
  const handlers = new Map()
  const electronMock = {
    ipcMain: {
      handle: (channel, handler) => handlers.set(channel, handler),
      on: () => undefined
    }
  }
  const { AiController } = loadModule('src/main/controller/ai.ts', {
    electron: electronMock
  })

  const startedCalls = []
  const sender = { id: 1, isDestroyed: () => false, send: () => undefined }
  const runtime = {
    mainWindow: { isDestroyed: () => false, webContents: { id: 1 } },
    aiLookupService: {
      start: (...args) => startedCalls.push(args)
    }
  }
  const controller = new AiController(runtime)
  controller.mount()

  const startChat = handlers.get('ai-lookup:start-chat')
  assert.ok(startChat)

  // Valid quickAction passes
  const requestId = startChat(
    { sender },
    {
      messages: [{ role: 'user', content: '近义词辨析' }],
      promptTarget: 'sidebar',
      lookupContext: { sourceText: 'machine', quickAction: 'synonyms' }
    }
  )
  assert.equal(typeof requestId, 'string')
  assert.equal(startedCalls.length, 1)
  assert.equal(startedCalls[0][4].quickAction, 'synonyms')

  // Invalid quickAction throws
  assert.throws(
    () =>
      startChat(
        { sender },
        {
          messages: [{ role: 'user', content: 'test' }],
          promptTarget: 'sidebar',
          lookupContext: { sourceText: 'machine', quickAction: 'not-a-valid-action' }
        }
      ),
    /AI 请求格式无效/
  )
  assert.equal(startedCalls.length, 1)
})
