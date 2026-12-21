# Hunspell 中文繁简与异体逐字组合

## 结果与改动

- `src/main/hunspell-engine.ts`：`HunspellLexicon.lookup` 在整词 `getRuleForms` 之后增加 `getCharVariantForms`，参照 Ciyue 的实现对含宽字符（≥ U+2E80）的多字词逐字取单字映射（`readStems`）并做笛卡尔积组合。
  - 组合按替换字数**降序**输出（优先全简/全繁），同代价按字典序；整词 `st:` 结果仍在 `preferred` 中排最前。排序调整见 [2026-12-21-hunspell-batch-exact](./2026-12-21-hunspell-batch-exact.md)。
  - 限制：输入 64 字以内、组合数 4096 以内，超出直接放弃；过滤含空格的多词 stem（`复/Xx call st:復 call` 这类会经 `analyze` 混入的条目）。
  - 最终候选受 `MAX_HUNSPELL_FORMS` 截断；该常量现已从 16 提高到 64，查询改用 DIDX 批量 `exactMany`，见 [2026-12-21-hunspell-batch-exact](./2026-12-21-hunspell-batch-exact.md)。
- `tests/main/hunspell-engine.test.cjs`：新增 2 个测试，覆盖 `闲适`/`电脑`/`发`/`复` 的逐字组合与词级映射优先。

## 验证与剩余事项

- 本机（Linux）编译了 `native/hunspell` 原生扩展用于真实测试；`node --test tests/main/hunspell-engine.test.cjs` 10/10 通过，`npm run typecheck` 通过。
- 用 `/home/yx/git/hunspell_zh_CN/zh_CN.aff` + `zh_CN.dic` 实测：
  - `闲适` → `閑適`（词级优先）+ `閑适`/`閒适`/`闲適`/`𫔮适`/`閒適`/`𫔮適`
  - `电脑` → `电腦`/`電脑`/`電腦`
  - `复制` → `復制`（词级优先）+ `复製`/`複制`/`復製`/`複製`
  - `繁體` → `繁体`；`頭髮` → `头髮`/`頭发`/`头发`；`发展` → `發展`/`髮展`
  - 80 字长词返回 `[]`
- 空格短语、`/Xx` flag、含斜杠词头等边界沿用上游 Hunspell 行为。
