# Hunspell 词形还原

- 完成日期：2026-12-12
- 关联计划：[Hunspell 词形还原](../../exec-plans/completed/2026-12/2026-12-12-hunspell-morphology.md)

## 结果与改动

- `native/hunspell` 封装固定版本的 Hunspell 1.7.6。原生模块保留词典编码，后台工作线程负责加载规则和查询。
- 词典库可管理 `.aff/.dic` 和经过文件校验的多成员清单。规则保存在应用配置，释义沿用现有 MDX/DIDX 索引。
- 主窗口单词典、聚合页和划词弹窗按当前词典组查询。原词命中排在派生词头之前。摘抄使用文本选区或图片所在的词头。
- 为三个发布目标接入原生构建和应用组装。应用包附 Hunspell 的 MPL 1.1 许可和源码来源，仓库记录 GoldenDict-ng 的 GPLv3+ 许可原文。

## 验证与剩余事项

- `npm run build` 通过。`node --test` 运行 Hunspell、打包、候选查询、索引和划词相关的 87 项回归，全部通过。全量主进程套件和 ESLint 在上游基线上有同样的失败。
- `node --expose-gc tests/hunspell/verify.cjs --libreoffice <语料目录>` 与官方库对照通过 99 对、768 个输入。本地俄英两个组合包也通过。两份上游规则的加载警告以及派生样本覆盖范围见[语料说明](../../../tests/hunspell/README.md)。
- macOS ARM64 与 x64 应用目录通过 `codesign --verify --deep --strict`，包内运行官方语料和工作线程测试。macOS ARM64 上另以真实 Electron 和合成 MDX 验证单词典、聚合及划词正文。
- Windows x64 在 GitHub Actions 通过原生编译、37 项回归和 99 对官方词典。无签名应用目录通过 `afterPack` 原生模块检查，包内工作线程可还原词形。正式签名安装包未验证。
