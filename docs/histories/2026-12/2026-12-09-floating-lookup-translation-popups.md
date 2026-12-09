# 查词和翻译弹窗统一使用 floating 级别

- 完成日期：2026-12-09

## 结果与改动

- [窗口管理器](../../../src/main/window-manager.ts)在创建查词和翻译弹窗时显式设置 `floating`。macOS 在原生桥接配置完 Spaces 行为后设置级别。工具条和 OCR 高亮继续使用原有级别。

## 验证与剩余事项

- macOS Electron 测试通过 Core Graphics 读取实际窗口层级。查词和翻译弹窗均为 `3`，选区工具条仍为 `1000`。
- 53 项查词、翻译和工具条相关测试通过。类型、ESLint、Prettier 和补丁空白检查通过。
- 模拟 Windows 窗口验证了两个弹窗的 `floating` 参数和工具条的 `screen-saver` 参数。Windows 未实机验证。
