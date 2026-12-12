# Windows 选区弹窗改用 Acrylic

- 完成日期：2026-12-12
- 关联计划：[Windows 选区弹窗改用 Acrylic](../../exec-plans/completed/2026-12/2026-12-12-windows-popup-acrylic.md)

## 结果与改动

- Windows 11 22H2 及以上的查词和翻译弹窗使用系统 Acrylic，主窗口仍使用 Mica。旧版 Windows 沿用纯色背景。
- 两个弹窗共用近白和深灰底色，查词的 OCR 上下文模式也使用该配色。根据实窗反馈，浅色和深色底色的不透明度均从 80% 调到 75%。

## 验证与剩余事项

- `npm run build`、七组平台和版本断言、Prettier 和 Git 差异检查均通过。Windows 实窗的模糊强度和文字对比度未验证。
- 75% 底色调整通过 Prettier 和 Git 差异检查。
