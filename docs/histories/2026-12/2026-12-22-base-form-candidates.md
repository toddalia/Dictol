# 精简候选词并在原形首次命中时停止查询

- 完成日期：2026-12-22
- [执行计划](../../exec-plans/completed/2026-12/2026-12-22-base-form-candidates.md)

## 结果与改动

Electron 候选保留 word、normalizedWord 和可选的 isBaseForm。DIDX 候选去重时不再收集 dictionaryIds。每个 Hunspell 原形按词典顺序查询，首本命中即停止。正式查词仍收集全部词典，Web API 字段保持不变。

## 验证与剩余事项

类型检查、改动源码 ESLint、差异检查和 30 项相关测试通过。未测真实词典延迟，靠后命中或未命中时需逐本等待。
