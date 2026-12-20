# Hunspell 短语逐词词形还原

- 完成日期：2026-12-21

## 结果与改动

- `src/shared/hunspell.ts`：新增 `MAX_HUNSPELL_PHRASE_WORDS = 5`、`isHunspellPhrase`（2–5 个合法词、总长不超过 80、每个词仍满足 `isHunspellWord`）和 `isHunspellQuery`；`isHunspellWord` 保持单词语义。
- `src/main/hunspell-engine.ts`：`HunspellLexicon.lookup` 遇到短语走 `lookupPhrase`，按空白拆词，每个 token 复用 `lookupSingle` 取原形（保留多词典、`gd:direct`、多级 stem、俄语重音和 CJK 逐字组合），候选为原词 + 原形，过滤含空格或超长的原形，做笛卡尔积组合。
  - 组合上限 32，结果沿用 `MAX_HUNSPELL_FORMS = 16` 截断，排除与原句仅大小写不同的结果；所有 token 都无词干变化时直接返回 `[]`。
  - `went on` → `go on`；`went saw on` → `went see on`、`go saw on`、`go see on`。
- `src/main/hunspell-service.ts`、`src/main/lookup-dictionary-headwords.ts`：入口校验由 `isHunspellWord` 改为 `isHunspellQuery`，短语可到达 worker 与 DIDX 查询。
- `tests/main/hunspell-engine.test.cjs`、`tests/main/hunspell-lookup.test.cjs`：新增短语还原、多 token 组合、无效短语和短语 headword 查询用例；service 用例补充 `went on`。
- 设计参考：Ciyue `lib/services/hunspell.dart` 的 `doStems` / `_phraseStems`（按空白拆词，每词自身与原形做笛卡尔积，最多 5 词、组合上限 32）和 GoldenDict-ng `src/dict/hunspell.cc` 的 `getSuggestionsForExpression`（逐词 `analyze` 后组合，最多 4 词、遇标点放弃）。本项目沿用逐词组合思路，边界按自身校验收紧：2–5 词、总长不超过 80、每个 token 必须通过 `isHunspellWord`（含标点的短语不进入），每个 token 复用 `lookupSingle`（多词典、`gd:direct`、多级 stem、俄语重音、CJK 逐字组合）。

## 验证与剩余事项

- 改动文件 ESLint 无告警；`node --test tests/main/hunspell-engine.test.cjs tests/main/hunspell-lookup.test.cjs` 21/21 通过；连同 `tests/build/build-pipeline.test.mjs` 共 44/44 通过。
- 超过 5 个词或含标点的短语不进入短语还原，保持与单词字符集一致的保守边界。
- 本地 `npm run typecheck` 在 `src/main/lib/clipboard.ts` 与 `src/main/window-manager.ts` 报 Electron 44 类型差异（本地 `node_modules` 仍是 Electron 43.9.2，main 的 `package.json` 要求 `^44.9.3`），与本次改动无关。
- 已在 macOS 12 实机验证 `went on` 可带出 `go on`。
