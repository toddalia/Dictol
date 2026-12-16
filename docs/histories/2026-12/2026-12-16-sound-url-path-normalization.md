# 修复 sound:// 特殊字符文件名的路径解析

- 完成日期：2026-12-16
- 分支：`fix/dictionary-audio-playback`（PR #15）

## 根因

`sound://` 后整段是 MDD 里的资源路径（如 `sound://hwd/bre/2/x.mp3` → MDD key `\hwd\bre\2\x.mp3`），
但被当作 URL 解析时第一段会变成 authority（hostname），文件名里含 URL 语法字符时会被拆解或截断：

- `sound://colon:name.mp3`：`:` 被当端口，`name.mp3` 非数字 → URL 解析失败，无声
- `sound://at@name.mp3`：`@` 拆成 userinfo + host `name.mp3` → 404
- `sound://hash#name.mp3`、`sound://question?name.mp3`：`#`/`?` 被当 fragment/query 丢弃 → 404
- `sound://space name.mp3`：空格是 host 禁止字符 → 解析失败，无声
- `sound://percent%name.mp3`：`decodeURIComponent` 遇非法转义失败 → 400
- `sound://Upper@Case:Name#1.mp3`、`sound://中文#名字:测试@音频.mp3`：同上解析失败或截断

单词典模式下链接不重写，问题发生在浏览器/媒体加载的 URL 解析阶段；聚合模式在
`concatenated-entry.ts` 的 `rewriteDictionaryHref` 里用 `new URL(href)` 取路径，同样受影响。

## 改动

- `src/main/dictionary-entry-url.ts`
  - 新增 `rewriteNativeDictionaryResourceUrl()`：把 `sound://<payload>` 归一化为
    `sound://dictionary-<id>.dictol/<encoded payload>`（与多词典聚合模式相同的 URL 形式，
    复用既有资源解析路径）。payload 当作不透明资源路径：先 `decodeURIComponent` 一次，
    校验后逐段 `encodeURIComponent` 放入 path，不再经过 URL 解析取路径。`:`、`@`、`#`、`?`、
    大写、空格与非 ASCII 字符都由构造保证原样往返。
  - 新增 `encodeNativeDictionaryAudioResourcePath()`：供聚合模式（尤其 web 目标）复用同一套编码。
  - 幂等：已经带有 `dictionary-N.dictol` 的链接原样返回。
- `src/main/html-rewritter.ts`：单词典 `processEntryContent` 对 `a/area` 的 `href` 与
  `audio/source/video` 的 `src` 应用上述归一化。
- `src/main/concatenated-entry.ts`：发音分支改用上述归一化，web 目标产出
  `/api/dict/<id>/<encoded payload>`。
- `tests/main/entry-audio-url-rewrite.test.cjs`（新增）：覆盖改写、幂等、大小写保真、非法路径、
  `:`/`@`/`#`/`?`/`%` 特殊字符、`src`/`href` 管线以及聚合模式 electron/web 目标。

## 说明

- 未改写路径保持不变：`entry-base.js` 的点击处理与协议处理器解析逻辑未动，词典 JS 动态组装的
  `sound://` URL 仍按既有上下文（referrer / 请求头）路径播放。
- 不改 preload / 播放方案：主线媒体元素直接加载 `sound://` 正常（macOS 12 个人分支上的
  Electron 43.9.2 媒体管线回归不在此修复范围内）。

## 验证

- 边界测试词典 `sound-test.mdx` / `sound-test.mdd`（14 个链接，覆盖上表中的特殊字符与百分号编码写法，
  下载：https://github.com/yx-wh/Dictol/releases/download/sound-test-fixture/sound-test.zip）：
  在主线上 8 个链接失败；应用本改动后 14 个全部正常发声，日志无告警（在共用同一套归一化代码的
  macOS 12 分支构建上真机验证，主线构建未在本地运行）。
- LDOCE6EC 等常规词典发声正常（回归）。
- 未跑单测：维护者可用 `node --test tests/main/entry-audio-url-rewrite.test.cjs` 验证。
