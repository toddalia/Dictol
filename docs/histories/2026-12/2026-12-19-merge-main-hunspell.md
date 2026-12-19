# PR #8 同步主线

- 完成日期：2026-12-19
- [执行计划](../../exec-plans/completed/2026-12/2026-12-19-merge-main-hunspell.md)
- 合入 main f8a0d5e。主线已将单词典重写移入 createEntryDocument，协议层直接传递组装后的多词头内容，保留新资源路径解析和摘抄标记。
- npm run typecheck、协议文件 ESLint 和 node --test 覆盖的 Hunspell、资源重写、查询取消、划词及构建流程共 95 项测试通过。未实测 Electron UI，多词头包装仍可能丢失显式 body 属性。
