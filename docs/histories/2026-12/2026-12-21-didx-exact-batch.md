# DIDX 两轮批量精确查询

- 完成日期：2026-12-21
- [执行计划](../../exec-plans/completed/2026-12/2026-12-21-didx-exact-batch.md)

## 结果与改动

在 native/mdict 的 N-API 绑定新增 exactBatch，同一任务串行执行各词的精确查询，按输入顺序返回分组。更新三平台预构建。主进程选词后先解析原形，再按词典提交批次。释义加载时重新批量获取 locator，沿用每词排序和截断。候选生成、UI 和 MDX 读取流程不变。

## 验证与剩余事项

Node 26 定向测试 41 项通过，覆盖 20 部词典、三个词头的两轮调用次数、排序、取消、错误及截断。主进程类型检查与 git diff --check 通过。rustfmt 检查报告原有 QueryDidxTask 的格式差异。macOS x64 已运行，macOS ARM64 和 Windows x64 仅验证构建和接口标识。真实词典对照测试共 11,340 组，结果一致。解析出额外原形时收益明显，未解析出额外原形时耗时增加，详见执行计划。未实测 Electron UI。
