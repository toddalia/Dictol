# 排除安装包中的冗余依赖文件

- 完成日期：2026-12-12

## 结果与改动

- `electron-builder.yml`：基础、macOS 和 Windows 文件规则均排除 `node_modules/**/*.{ts,tsx,mts,cts}` 及 `node_modules/eld/**`。语言检测使用的 `eld/medium` 已编入主进程，无需重复分发原始依赖及其他模型。
- `docs/building.md`：说明安装包的依赖文件排除范围。
- macOS arm64 0.4.5 重新打包：ASAR 从 52610868 降至 30943264 字节（50.17 → 29.51 MiB）；DMG 从 145886425 降至 141139847 字节（139.13 → 134.60 MiB）；ZIP 从 144989102 降至 140213178 字节（138.27 → 133.72 MiB）。

## 验证与剩余事项

- `npm run build:electron -- --platform mac --arch arm64 -- --publish never`：通过，包含主进程及 renderer 类型检查、生产构建、原生模块架构校验和签名。
- `node --test tests/build/build-pipeline.test.mjs tests/main/translation-language.test.cjs`：27 项通过，未新增测试。
- 检查 ASAR 清单确认冗余目录与 TS 文件均不存在、语言模型仍编入主进程；在打包后的 Electron Node 模式中隔离工作区依赖，17 个外部依赖均可解析，16 个可在 Node 模式运行的依赖加载成功。`@electron-toolkit/utils` 依赖 Electron GUI API，仅验证解析；Node 模式无法加载该 GUI 依赖，不代表打包缺失。
- `hdiutil verify`、`unzip -tq`、`codesign --verify --deep --strict`：通过；更新元数据的版本、大小和 SHA-512 均匹配。`npx prettier --check` 和 `git diff --check`：通过。
- 未实测 GUI 功能，未重新构建 Windows 或 macOS x64 安装包。
