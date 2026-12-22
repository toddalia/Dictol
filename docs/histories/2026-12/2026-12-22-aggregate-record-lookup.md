# 聚合释义复用 DIDX 命中记录

- 完成日期：2026-12-22
- [执行计划](../../exec-plans/completed/2026-12/2026-12-22-aggregate-record-lookup.md)

## 结果与改动

lookupDictionaryMatches 保留每本词典的有序词头匹配组。聚合协议直接使用组内定位信息构造 Record 请求，复用词典名称和自定义 CSS，省去命中词典的二次索引查询。导航只返回原有元数据。单词典与 Web 仍按词头查询，三条路径共用排序与截断逻辑。

## 验证与剩余事项

类型检查、ESLint、差异检查、29 项 Node 测试和 Electron 摘抄来源测试通过。未测实际耗时。
