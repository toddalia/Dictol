# Hunspell 查词与搜索回归修订

- 状态：completed
- 创建日期：2026-12-14
- 关联 PR：[Dictol #8](https://github.com/toddalia/Dictol/pull/8)

## 目标与范围

修复多词头遗漏、摘抄关联、规则状态与搜索竞态，兼容主线搜索和自动发音。验收以真实 DIDX、公开规则及现有查词入口为准。

## 步骤与进度

- [x] 合入主线，校验构建目标与许可说明。
- [x] 修正词头匹配、聚合与摘抄，处理搜索状态、规则导入和加载错误。
- [x] 验证公开词典、组合包、构建与工作线程，记录验证范围。

## 关键决策

让 Hunspell 按原始大小写分析。精确查词使用 DIDX 的命中记录判重，保留重音与标点不同的词头。

## 验证

- `node --test` 通过构建、原生模块、词形、查词、划词与自动发音相关的 105 项回归。主进程全量测试与 `f74ec6f` 的失败项相同，均为 15 项。改动的脚本和源文件通过 ESLint，全仓 ESLint 与主线各有 97 个错误。
- `node --expose-gc tests/hunspell/verify.cjs --libreoffice <目录>` 通过 99 对、768 个输入及两组各 174 个真实 DIDX 查词样本。本地两套组合包另行验证。两份上游词典的原生加载警告见[测试说明](../../../tests/hunspell/README.md)。
- `npm run build:electron -- --platform mac --arch arm64 --dir -- --publish never` 完成类型检查与组装。`codesign --verify --deep --strict` 通过，包内 Electron 通过工作线程测试，并复跑公开语料。此轮未重新构建 Intel Mac 与 Windows x64。
