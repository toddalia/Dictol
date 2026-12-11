# 置顶查词弹窗跟随选区更新

- 完成日期：2026-12-11
- 关联计划：[执行计划](../../exec-plans/completed/2026-12/2026-12-11-pinned-selection-lookup.md)

## 结果与改动

- `src/main/controller/selection-toolbar.ts`：外部选区更新直接进入可见的置顶查词弹窗，不显示划词工具栏；Dictol 自身窗口获得焦点时不触发自动查询。
- `src/main/action/selection-explanation.ts`：跟随查询保留当前词典、AI 或语境模式，保持置顶窗口的位置；语境模式无法取得新选区上下文时显示错误，返回词典时使用当前词和上下文。复用 `lookupVersion` 保证新查询替换旧查询。
- `src/main/app-runtime.ts`：根据划词设置和置顶状态配置 selection-hook。置顶期间临时启用实时选区监听，取消置顶或关闭后恢复原配置，保留排除应用规则，不修改持久设置。
- 取消置顶停止跟随后续选区，当前上下文读取、词典及 AI 查询继续完成；关闭弹窗仍结束当前查询。
- 相关测试覆盖模式与语境更新、迟到结果、选区路由、窗口移动及监听配置恢复。

## 验证与剩余事项

- `npm run typecheck:node`：通过。
- [执行计划](../../exec-plans/completed/2026-12/2026-12-11-pinned-selection-lookup.md)中列出的 4 组 `node --test` 回归：48 项通过，0 失败。
- 改动源文件及测试文件的 `npx eslint`、`npx prettier --check`：通过。
- `git diff --check`：通过。
- 未实测 macOS / Windows 外部应用中的原生事件、焦点和权限；测试在系统和服务边界使用替身。
