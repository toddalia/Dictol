# 恢复词典 CSS 重写失败时的原文回退

- 完成日期：2026-12-26

## 结果与改动

- 188bb29 将整表重写异常的返回值改为空字符串，导致有效样式一并丢失。entry-css-rewriter.ts 恢复返回原始 CSS，单个无效选择器仍跳过。
- dictionary-entry-url.ts 将 CSS 缓存版本升至 5，避免复用旧的空响应。

## 验证与剩余事项

- `node --test tests/main/entry-audio-url-rewrite.test.cjs tests/main/web-server.test.cjs` 27 项通过。
- 未用实际词典验证显示效果。聚合页回退的原始 CSS 可能影响其他词典。
