# 修复搜索弹窗切换历史与候选词时的闪烁

- 完成日期：2026-12-23
- [执行计划](../../exec-plans/completed/2026-12/2026-12-23-search-popover-transition-flicker.md)

## 结果与改动

输入变化时，本地文本与弹窗收到的查询短暂不同，导致列表提前隐藏。防抖期间发送空列表还会使原生视图先收缩再展开。

- use-dictionary-entries.ts 使用 keepPreviousData，普通搜索和弹窗切组期间仍可选择可见词条，新结果返回后直接替换。
- SearchPopoverApp 按收到的内容展示列表，查询文本或词典组变化时重置主动选择。保留 Hunspell 选词和回车提交行为。
- CompactTitleBarSearch 在等待查询时保留已有列表，只记录可见行数以同步窗口尺寸。清空输入显示历史。弹窗打开且搜索可用时，按防抖和实际请求判断加载状态。无匹配时显示「查询原词及词形」，弹窗 IPC 只传递加载或错误状态。

## 验证与剩余事项

- 独立 Electron 窗口使用模拟查询逐帧验证，首字符、连续输入、清空及重新输入期间均保持 10 行和 509 像素。已验证无匹配、慢查询和键盘选择。切组时的候选保留和替换由 QueryObserver 测试验证，未在 Electron 中复测切组点击。未使用实际用户词典验证完整应用。
- `node --test tests/main/{hunspell-renderer,dictionary-entry-search-cancellation,hunspell-lookup}.test.cjs` 共 15 项通过。`npm run typecheck`、相关文件 ESLint 和 `git diff --check` 通过。
