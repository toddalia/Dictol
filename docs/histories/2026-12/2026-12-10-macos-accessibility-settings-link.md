# 适配 macOS 27.3 辅助功能权限页

- 完成日期：2026-12-10

## 结果与改动

- “开启辅助功能”原先只触发 Electron 的系统授权提示。macOS 27.3 调整权限面板后，Dictol 在该版本及后续版本中使用 `Privacy_Accessibility` 链接直接打开对应设置页。较早的 macOS 版本继续使用系统授权提示。
- 扩充 `tests/main/macos-permissions-settings.test.mjs`，覆盖版本边界、已授权状态和 Windows。

## 验证与剩余事项

- 权限设置、悬停快捷键和划词工具栏相关的 29 项测试通过。`npm run typecheck` 和改动文件的 ESLint、Prettier 检查通过。
- 在 macOS 27.3（26C60）上确认该链接打开“系统与 App 保护覆盖”面板。较早版本使用模拟验证，实机检查限于页面跳转。
