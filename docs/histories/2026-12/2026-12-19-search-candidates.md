# PR #8 搜索候选与多词头释义

- 完成日期：2026-12-20
- [PR #8](https://github.com/toddalia/Dictol/pull/8) · [执行计划](../../exec-plans/completed/2026-12/2026-12-19-search-candidates.md)

## 结果与改动

- `SearchPanel` 和 `SearchPopoverApp` 在防抖和等待 IPC 更新时保留同组候选，避免列表闪烁。用户仍可点击或用方向键选择可见候选。切换词典组时清除旧候选。
- 两种模式的搜索结果和历史记录均默认高亮首项，按索引循环选择。主动选词后按回车打开所选词条。有输入且未主动选词时，回车优先查询输入词及其原形。
- `CompactTitleBarSearch` 通过 preload 向弹窗传递 `isBaseForm` 和 `searchPending`。弹窗在词旁显示「原形」并保留来源说明，查询完成时重置高亮，调整窗口尺寸时保留选择。
- `resource-protocol-handlers.ts` 移除额外生成的 `<h2>`，保留词典原文及摘抄来源标记。相邻词头之间复用 `mdict-resource-manager.ts` 的 `ENTRY_SEPARATOR`，与同一词头下的多条 MDX 记录使用相同分隔线。

## 验证与剩余事项

- `npm run typecheck`、业务代码 ESLint 和 `git diff --check` 通过。
- 搜索交互相关测试 `hunspell-renderer`、`dictionary-entry-search-cancellation`、`dictionary-mouse-navigation` 共 8 项通过。另用 Node 验证了方向键循环、等长结果刷新、切组、候选数量变化及重复更新。
- 词头与摘抄相关测试 `hunspell-lookup`、`hunspell-note-source` 共 13 项通过，覆盖分隔线位置、样式类和词头标记。
- `hunspell-renderer.test.cjs` 首行已有一条未使用的 ESLint 禁用指令警告。尚未在 Electron 中手测搜索交互和多词头释义。
