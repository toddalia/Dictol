# 精简候选词并在原形首次命中时停止查询

- 状态：completed
- 创建日期：2026-12-22

## 目标与范围

Electron 候选保留 normalizedWord，去掉 dictionaryIds。每个原形只查到首本命中词典。正式查词和 Web API 保持原有行为。

## 步骤与进度

- [x] 更新候选查询、IPC 类型和测试工具。
- [x] 验证逐词停止、排序、取消、返回字段及正式查词。

## 关键决策

按词典顺序查找，保留首个命中的拼写。不同原形仍按批并行。

## 验证

npm run typecheck、改动源码 ESLint 和 git diff --check 通过。node --test 覆盖 Hunspell、搜索取消、索引、Web Server 和 DIDX 基准工具等 30 项，全部通过。未测真实词典延迟。
