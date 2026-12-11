# 置顶查词弹窗跟随选区更新

- 完成日期：2026-12-11
- 关联计划：[执行计划](../../exec-plans/completed/2026-12/2026-12-11-pinned-selection-lookup.md)

## 结果与改动

- `src/main/controller/selection-toolbar.ts`：置顶且可见的查词弹窗直接接收外部选区更新，读取新上下文；跳过工具栏，保留应用内部选择过滤。
- `src/main/action/selection-explanation.ts`：跟随查询保留词典、AI、语境模式，沿用窗口位置；新选区无上下文时语境模式明确报错；AI 查询返回词典时使用新词和新上下文。
- `src/main/app-runtime.ts`：置顶临时启用实时 selection-hook，取消置顶或关闭恢复原设置，保留排除应用规则，不修改持久配置。
- 取消置顶同时取消对应的跟随更新及 AI 请求，旧响应不能覆盖当前状态；不取消后来主动发起的查询。AI 已返回部分内容时也明确显示取消状态。
- 补充 `tests/main/popup-context-lookup.test.cjs`、`selection-toolbar-lifecycle.test.cjs`、`double-copy-runtime.test.cjs`，并更新 `explanation-movement.test.cjs` 的运行时替身。
- 原因：原有选区事件仅显示工具栏，查词入口固定进入词典模式，监听启停也未考虑置顶状态。本次复用现有选区上下文捕获和查询版本机制接通这些环节。

## 验证与剩余事项

- `npm run typecheck`：通过。
- 计划中记录的 9 组 `node --test` 回归：80 项通过，0 失败；覆盖三种模式、同词不同语境、取消与重新置顶、迟到结果、主动查询隔离及监听设置恢复。
- 改动源文件及测试文件的 `npx eslint`、`npx prettier --check`：通过。
- 独立只读检查发现的流式 AI 取消状态问题已修复，定向复核通过。
- 未实测 macOS / Windows 外部应用中的原生事件、焦点和权限；测试在系统和服务边界使用替身。
