# 语境查词弹窗新增词典查词按钮

- 完成日期：2026-12-09
- [执行计划](../../exec-plans/completed/2026-12/2026-12-09-context-popup-dictionary-lookup.md)

## 结果与改动

- [语境查词标题栏](../../../src/renderer/src/selection-explanation/OcrAiExplanation.tsx)复用书本图标，按钮名称为「词典查词」。
- [弹窗切换逻辑](../../../src/main/action/selection-explanation.ts)在独立语境查词识别出词后启用词典入口。点击后在当前弹窗查询该词并保留本次语境。已有词典结果时直接恢复词典视图。

## 验证与剩余事项

- 40 项相关测试通过。类型、格式、构建和 macOS Electron 测试窗口的双向 IPC 验证通过。
- 真实应用取词、AI 服务和 Windows 客户端交互未验收。
