# 添加 macOS 与 Windows 自动编译及 GitHub Releases 发布 workflow

- 完成日期：2026-12-24

## 结果与改动

- 新增 [`.github/workflows/release.yml`](../../../.github/workflows/release.yml)：
  - 支持推送 `v*` 标签自动发布与 `workflow_dispatch` 手动触发（默认 `publish: false` 干跑编译，开启 `publish: true` 时默认创建 `draft: true` Release）。
  - 前置 `prepare` job 校验 `package.json` 版本号与推送标签完全一致，并自动识别含 `-` 的预发布版本（`--prerelease`）。
  - 并行 `build` 矩阵在 `macos-26` 上编译 `mac-arm64` 与 `mac-x64`（覆盖 macOS 26 SDK Liquid Glass 与 Swift 6.2 系统翻译），在 `windows-2025` 上编译 `win-x64`；统一调用 `build:native` 与 `build:electron -- ... --publish never`，避免 macOS x64 无用的宿主 `adblock-rs` 恢复编译与 `electron-builder` 抢先发布。
  - 在 `npm ci` 之前安装 Rust stable toolchain 与目标 target，并设置 `RUSTUP_TOOLCHAIN=stable` 和官方 `ELECTRON_MIRROR`；Windows 默认使用 `pwsh` 保证 `hunspell` 解压调用系统原生 `tar.exe`。
  - Windows 支持必需 Secret `WIN_CSC_PASSWORD` 与可选 Secret `WIN_CSC_FILE_BASE64`（缺省回退至仓库内 `build/codesign.pfx`），前置校验凭据并在 `always()` 步骤清理临时证书文件。
  - 构建后对 macOS 产物执行 `hdiutil verify` 与 `unzip -tq`，对 Windows 安装包校验 Authenticode 签名与时间戳；三平台均通过后由最小权限的 `release` job（`contents: write`）汇总 5 个安装包与 `SHA256SUMS.txt` 并通过 `gh release` 幂等创建或更新 GitHub Release。
- 新增 [`tests/build/release-workflow.test.mjs`](../../../tests/build/release-workflow.test.mjs) 验证 workflow 触发策略、权限、矩阵目标、构建顺序、签名清理和产物命名与 `electron-builder.yml` 的一致性。
- 更新 [`docs/building.md`](../../building.md)，补充 GitHub Releases 自动发布流程、Secrets 与产物清单说明。

## 验证与剩余事项

- 通过 Ruby `YAML.load_file` 校验 `.github/workflows/release.yml` 语法及解析结构，确认无语法错误。
- 在主工作区运行 `node --test tests/build/build-pipeline.test.mjs tests/build/release-workflow.test.mjs`：31/31 项全部通过。
- 对 4 个改动文件运行 `npx prettier --check`，并对 `tests/build/release-workflow.test.mjs` 运行 `npx eslint --max-warnings 0` 与 `git diff --check`：全部通过。
- 尚未在真实 GitHub Actions runner 上执行端到端构建与发布。首次使用前需在仓库 Secrets 配置 `WIN_CSC_PASSWORD`，建议先用 `workflow_dispatch`（`publish: false`）完成三平台首次干跑验收。
