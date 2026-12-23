# AI 查词共用默认 Prompt、侧边栏快捷追问与列表编号修复

- 完成日期：2026-12-25

## 结果与改动

- [AI 解释弹窗](../../../src/main/action/selection-explanation.ts)与侧边栏在 [AI 服务](../../../src/main/ai-service.ts)中保留独立入口，共用[首轮查词 Prompt](../../../src/main/language-task-prompts.ts)。原先假定用户已读过本地词典，容易跳过基本含义。现在按语义归纳常用义，配以典型搭配或短例句，有自然联系时再解释核心意象。普通追问也移除了本地词典假设。
- [侧边栏](../../../src/renderer/src/components/AiLookupSidebar.tsx)在输入框上方新增[五个快捷追问](../../../src/shared/ai-quick-actions.ts)，包括近义词辨析、词根词缀、地道搭配、多语境例句和形近易混。点击后显示简短消息，并通过 `runConfig.custom.quickAction` 选择专项 Prompt。同一会话切换词条时，按最新原文判断首轮查询和后续追问。
- [IPC 类型](../../../src/shared/ai-ipc.ts)和[预加载声明](../../../src/preload/index.d.ts)支持可选的 `lookupContext.quickAction`。[主进程控制器](../../../src/main/controller/ai.ts)使用 `isAiSidebarQuickActionId` 校验，非法值抛出错误。
- 快捷按钮支持单行横向滚动，两端根据滚动位置和可用宽度显示 20px 渐隐。底部输入区独立布局，消息区底部保留 12px 渐隐，避免多行输入和按钮遮挡最后一条回复。
- 引用块将有序列表分隔后，[AiRichText](../../../src/renderer/src/components/AiRichText.tsx) 曾丢弃各列表的 `start` 属性，导致编号反复从 1 开始。现在保留原始起始编号，并在 `.gitignore` 中允许跟踪渲染回归测试。

## 验证与剩余事项

- `node --test tests/main/ai-sidebar-prompts.test.cjs tests/renderer/ai-rich-text.test.cjs` 6 项通过，覆盖首查 Prompt 全文一致性、快捷追问、切换词条、IPC 校验和列表编号。编号用例修复前为 1、1、1，修复后为 1、2、3。
- `git diff --check` 通过。初版侧边栏已通过 `npm run typecheck`、`npm run build` 及当时涉及的 9 个文件的 ESLint 和 Prettier 检查。
- 尚未在 Electron 中连接模型验证实际回复、流式对话及快捷动作透传，也未实测弹窗、窄栏滚动、边缘渐隐及明暗和 Moss 主题效果。
