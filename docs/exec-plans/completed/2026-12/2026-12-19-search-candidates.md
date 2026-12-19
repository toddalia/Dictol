# PR #8 搜索候选与多词头释义

- 状态：completed
- 创建日期：2026-12-19
- 完成日期：2026-12-20
- 关联 [PR #8](https://github.com/toddalia/Dictol/pull/8)

## 目标与范围

解决连续输入时的候选闪烁，统一普通模式和紧凑模式的选词交互，改善多词头释义的展示并保留摘抄来源。

## 已完成工作

- [x] 防抖和等待查询结果期间保留同组候选，支持点击和方向键选择。切换词典组时清除旧候选，清空输入时显示历史。
- [x] 两种模式均默认高亮首项，按索引循环选择。紧凑弹窗通过 `searchPending` 在查询完成时重置选择，调整窗口尺寸时保留选择。
- [x] 主动选词后按回车打开所选词条。有输入且未主动选词时，按回车优先查询输入词及其原形。
- [x] 通过共享类型 `SearchPopoverItem` 传递并校验 `isBaseForm`，在紧凑弹窗中显示「原形」标签和来源说明。
- [x] 移除额外生成的词头标题，保留摘抄来源标记，在相邻词头之间复用 MDX 记录分隔线。

## 验证

- `npm run typecheck`、业务代码 ESLint 和 `git diff --check` 通过。
- 搜索交互相关测试 `hunspell-renderer`、`dictionary-entry-search-cancellation`、`dictionary-mouse-navigation` 共 8 项通过。另用 Node 验证了方向键循环、等长结果刷新、切组、候选数量变化及重复更新。
- 词头与摘抄相关测试 `hunspell-lookup`、`hunspell-note-source` 共 13 项通过，覆盖分隔线位置、样式类和词头标记。
- 尚未在 Electron 中手测搜索交互和多词头释义。
