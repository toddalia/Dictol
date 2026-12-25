# 统一 Windows 下翻译与查词弹窗的外框圆角策略

- 完成日期：2026-12-25

## 结果与改动

- 根因：Windows 10 不支持 DWM 原生无边框窗口圆角，而翻译和查词弹窗在 Windows 上为不透明无边框窗口。此前查词弹窗在非 macOS 下设置了 CSS `border-radius: 10px`，导致 Windows 10 上圆角弧线外侧四个角露出实色背景；Windows 11 也未被纳入 `nativeRoundedWindow`，会在 DWM 原生 8px 圆角内叠加 CSS 圆角与边框；翻译弹窗在 Windows 10 下则无外边框。
- [window-chrome.ts](../../../src/shared/window-chrome.ts)：新增 `hasNativeRoundedWindow(platform, systemVersion)`，统一判定 macOS 与 Windows 11（Build ≥ 22000）具备系统原生窗口圆角，Windows 10 及其他无原生圆角环境返回 `false`。
- [selection-explanation.ts](../../../src/preload/selection-explanation.ts)、[selection-translation.ts](../../../src/preload/selection-translation.ts)：统一通过 `hasNativeRoundedWindow` 暴露 `nativeRoundedWindow`。
- [selection-explanation.css](../../../src/renderer/src/selection-explanation/selection-explanation.css)：将非原生圆角态下的 `.selection-explanation-window` 由 `border-radius: 10px` 改为 `border-radius: 0`，保留 `1px solid var(--border)` 外边框，消除 Windows 10 四角露底。
- [selection-translation.css](../../../src/renderer/src/selection-translation/selection-translation.css)、[main.tsx](../../../src/renderer/src/selection-translation/main.tsx)、[SelectionTranslationWorkbench.tsx](../../../src/renderer/src/selection-translation/SelectionTranslationWorkbench.tsx)：在非原生圆角态下为翻译弹窗补齐 `1px solid var(--border)` 直角外边框并将高度测量的上下边距由 16px 调整为 18px，原生圆角态下保持无外边框（macOS 26+ Liquid Glass 保持 `18px` 圆角）。
- [window-manager.ts](../../../src/main/window-manager.ts)：查词弹窗内嵌 `WebContentsView` 的 `inset` 改为依据 `hasNativeRoundedWindow` 判定（无原生圆角、有 1px CSS 边框时缩进 1px；原生圆角、无边框时缩进 0px）。
- [window-chrome.test.cjs](../../../tests/main/window-chrome.test.cjs)：新增跨平台与 Windows 版本边界（19045 / 21999 / 22000 / 22621）单元测试。

## 验证与剩余事项

- `node --test tests/main/window-chrome.test.cjs tests/main/translation-position.test.cjs`：15 项测试全部通过。
- `npm run build`：主进程、预加载、渲染进程构建与 `typecheck` 全部通过。
- `npx eslint`、`npx prettier --check` 与 `git diff --check` 对本次改动文件全部通过。
- 未验证项与剩余风险：当前在 macOS 环境完成代码验证，尚未在 Windows 10 / Windows 11 实机上确认视觉效果；尤其需在 Windows 11 实测翻译弹窗在 `resizable: false` 下是否保留系统 DWM 圆角与阴影。

## 后续修订

- [window-manager.ts](../../../src/main/window-manager.ts) 将顶部外边框计入词典视图起点，避免遮挡标题栏或词典切换栏的分隔线。底部边距保持不变。
- 窗口外观、查词移动与单词定位测试共 18 项通过。直接调用布局计算验证了有无边框和切换栏的四种组合，均通过。尚未在 Windows 实机验证。
