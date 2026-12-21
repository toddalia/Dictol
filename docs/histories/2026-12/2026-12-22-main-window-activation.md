# 修复 macOS 从划词弹窗打开主窗口时无法聚焦的问题

- 完成日期：2026-12-22

## 结果与改动

- 主窗口被其他应用遮挡时，点击「在主窗口中打开」会先关闭查词弹窗。原有关闭逻辑为防止主窗口意外前置，会让其他可聚焦的可见窗口在 50 毫秒内无法聚焦，导致随后的主窗口聚焦请求失效。强制激活应用未解决问题，已撤回。
- 在 `selection-toolbar.ts`、`translation.ts` 和 `selection-explanation.ts` 中分别改为直接隐藏 macOS 浮窗，保留 Windows 工具栏的透明和鼠标穿透逻辑。在 `selection-window-behavior.ts` 中删除 `hideSelectionWindow()` 及定时器，工具栏和查词弹窗也无需再区分是否要打开主窗口。
- 更新查词、工具栏和词典导航测试，覆盖普通关闭、切回主窗口时传递词条与词典，以及翻译弹窗关闭时取消请求和清除置顶状态。

## 验证与剩余事项

- 用户在 macOS 上依次实机验证了划词工具栏、翻译弹窗和查词弹窗，移除保护后均未发现异常。
- `node --test tests/main/{dictionary-mouse-navigation,translation-position,selection-toolbar-lifecycle,popup-context-lookup}.test.cjs` 全部 62 项通过。`npm run typecheck:node` 和 `git diff --check` 通过。
- 排查期间运行的旧测试 `tests/hover-window.test.cjs` 因调用已不存在的 `handleOcrShortcut` 和 `updateExplanation` 失败，本次未修复该脚本。
