# 语境查词弹窗接入词典查词

- 状态：completed
- 创建日期：2026-12-09

## 目标与范围

- 语境查词弹窗的标题栏提供词典查词按钮。独立语境查词识别到词后可打开当前词的词典结果，再切回语境。
- 沿用弹窗已有的请求版本校验和词典恢复机制。词典页发起的语境查词仍可恢复原词典和词条视图。

## 步骤与进度

- [x] 接通弹窗主进程切换与标题栏按钮。
- [x] 验证独立语境、词典发起的语境及过期请求行为。

## 关键决策

- 复用书本图标与现有切换 IPC。已有词典视图时恢复该视图。独立语境查词从当前词和本次语境发起词典查询，后续仍可查同一语境。
- 词典入口在识别出可查询的词后出现，切换时取消进行中的 AI 请求。请求版本校验防止重复点击和迟到结果覆盖当前视图。

## 验证

- `node --test tests/main/{popup-context-lookup,selection-lookup,explanation-movement,ocr-routing,hover-word-anchor}.test.cjs` 通过 40 项。类型检查、改动文件 ESLint 和 Prettier 检查、`git diff --check` 通过。
- 使用 electron-vite 配置构建主进程、preload 和 renderer，通过。在 macOS Electron 的 360 × 300 测试窗口中，用实际 renderer 和 sandboxed preload 验证标题栏按钮、识别中无词时隐藏入口，以及双向切换的 IPC。弹窗测试使用替代数据，真实应用取词、AI 服务和 Windows 窗口未验收。
