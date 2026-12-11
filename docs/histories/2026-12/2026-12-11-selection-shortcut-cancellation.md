# 修复划词查词快捷键偶发取消自身查询

- 完成日期：2026-12-11
- Electron 启动快捷键查词后，selection-hook 可能才派发同一次按键。旧的键盘监听会取消正在等待上下文的请求，导致词典查询没有开始。
- [划词工具栏控制器](../../../src/main/controller/selection-toolbar.ts)删除了查词期间的临时键盘监听及其退订逻辑。工具栏按钮和快捷键都使用触发时取得的选区查词。
- [回归测试](../../../tests/main/selection-toolbar-lifecycle.test.cjs)覆盖两个入口等待上下文期间按键后继续查词，以及连续查词时只有最新查询生效。
- 划词工具栏、弹窗上下文、选区查词及双按复制的 42 项相关 Node 测试通过。`npm run typecheck`、ESLint、Prettier 和 `git diff --check` 通过。尚未在第三方应用中用实体键盘验证。
