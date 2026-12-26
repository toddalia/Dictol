# 采用 AGPL-3.0-only 开源协议与独立商标政策

- 完成日期：2026-12-26

## 结果与改动

- 新增 [LICENSE](../../../LICENSE)：从 FSF 官方地址原样拉取 GNU Affero General Public License v3.0（AGPL-3.0）逐字文本。
- 新增 [TRADEMARK.md](../../../TRADEMARK.md)：依据 AGPL-3.0 第 7(c)、7(e) 条制定中英双语品牌与更名政策，明确协议不授予 `Dictol` 名称、图标及官方标识（`com.dictol.app`、`dictol://`）使用权，公开分发的修改版或第三方构建版须更名并标明来源。
- 同步元数据：
  - `package.json` 新增 `"license": "AGPL-3.0-only"`（保留 `"private": true`）。
  - `native/mdict/Cargo.toml` 将 `license = "MIT"` 改为 `license = "AGPL-3.0-only"`。
  - `native/accessibility/windows/Cargo.toml` 与 `native/ocr/windows/Cargo.toml` 补充 `license = "AGPL-3.0-only"`。
  - `.gitattributes` 追加 `LICENSE -whitespace`，`.prettierignore` 追加 `LICENSE`，防止原版协议排版被改写。
- 更新 `README.md`：保留现有内容，在末尾追加「开源协议与商标声明」章节并链接至 `LICENSE` 与 `TRADEMARK.md`。
- 关键决策：不修改 AGPL-3.0 协议正文，通过独立的 `TRADEMARK.md` 援引第 7 条实现「允许修改与发布，但公开发布须更名并履行源码公开义务」；保持 `native/hunspell/licenses/NOTICE.md` 不变（其描述的是上游 Hunspell 1.7.6 许可来源）。

## 验证与剩余事项

- 验证官方 `LICENSE` 首部、第 7/13 条及行数，验证 `package.json` 与 `native/` 下各 `Cargo.toml` 的 `license` 字段一致，检查链接目标、`git status -s` 与 `git diff --stat`。
- 未执行 `git commit`（工作区原本包含用户对 `README.md` 的改动，按需由用户审阅后提交）。
- 后续若希望在接收外部 PR 后仍保留单方面商业双许可或调整协议的权力，建议在开放 PR 前引入 CLA。
