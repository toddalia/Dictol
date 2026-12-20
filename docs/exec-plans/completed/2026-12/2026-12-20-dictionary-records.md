# 词典 Record 批量读取、去重与独立 HTML 重写

- 状态：completed
- 完成日期：2026-12-20
- 创建日期：2026-12-20
- 关联 [PR #8](https://github.com/toddalia/Dictol/pull/8) 合并后的后续工作

## 目标与范围

原读取链路中，Rust 逐条返回 HTML，Node.js 按内容去重，先拼接再解析。这样会重复解码 LINK 目标，丢失实际来源词头，并可能让多个完整文档的 body 属性互相覆盖。

本次以单本词典的一次查询为批量读取边界。Node.js 决定展示顺序，格式解析器返回有序、已去重的独立 Record。上层逐条重写 HTML，再组装页面。覆盖 Electron 单词典、聚合页、划词窗口和 Web Server。保留现有单条读取接口、查询限制、词典分组和取消机制。无需修改数据库或 DIDX 格式。

## 步骤与进度

- [x] 确定扁平批量接口、排序规则、去重范围和来源语义。
- [x] 在 tests/ 下构造重复 Key、多级 LINK、独立完整文档等样例，核对 DIDX 的 keyOrdinal 与 MDX 原始 Key 顺序。
- [x] 在 native/mdict/src/mdx.rs 实现有序批量读取，在 binding.rs 和类型声明中接入 N-API。验证 LINK 解析、去重和错误处理。
- [x] 接入 mdict-resource-files.ts、mdict-resource-manager.ts、resource-protocol-handlers.ts 和 web-server-app.ts，移除对应路径的 HTML 字符串去重和提前拼接。
- [x] 逐条解析和重写 Record，验证单词典与聚合页的容器、CSS 选择器、资源路径和脚本兼容性。
- [x] 调整文字与图片摘抄的来源定位和合法词头校验，覆盖单词典、聚合和划词。
- [x] 运行回归测试、真实词典验证和性能对比，记录结果与剩余风险，验收后归档。

## 关键决策

### 1. 读取接口

```ts
interface DictionaryRecordRequest {
  headword: string
  locator: Buffer
}

interface DictionaryRecord {
  headword: string
  html: string
}

interface DictionaryReader {
  readRecords(requests: DictionaryRecordRequest[]): Promise<DictionaryRecord[]>
}
```

每个请求对应一个 DIDX 匹配项。输入 headword 取该项的实际 keyText，保留大小写和拼写。输出 headword 取最终提供释义的 Key，无重定向时沿用输入。原始查询词由上层单独保留。输入输出都是扁平有序数组，去重后长度可能不同，调用方不能按下标反推来源。

Locator 对 Node.js 保持不透明。MDX 的偏移量、LINK 规则和去重集合仅在 Rust 内部使用。其他格式可按自身的记录身份和重定向规则实现同一接口。

### 2. Node.js 按词头优先级组织 Locator

1. 沿用 lookup-dictionary-headwords.ts 的顺序。先放原词，再按 Hunspell 返回顺序追加去重后的原形。每本词典只处理本词典命中的词头，原词未命中时从第一个命中的原形开始。并发查询完成的先后不影响排列。
2. 对每个词头单独取得全部 DIDX 精确匹配，按 keyOrdinal 升序排列。它表示重定向前的原始 Key 顺序。保留该词头每个匹配项的 locator，不能仅取首个 Key，也不能用最小 ordinal 代替整组 Record。
3. 排序后按词头应用现有数量上限，保留截断信息。将各组依次展开，向同一本词典的 reader 发起一次调用。禁止跨词头按 ordinal、locator 或最终物理位置全局排序。
4. 收到结果后按返回顺序渲染，不再按实际词头分组。一个实际词头可出现在多个不连续的位置。

示例：输入 leaves，原形顺序为 leaf、leave。下表按 MDX 文件中的 Key 顺序列出。

| keyOrdinal | Key | Locator | 内容 |
|---:|---|---|---|
| 100 | leaf | A | 树叶 |
| 101 | leaf | B | 书页 |
| 200 | leave | C | 离开 |
| 201 | leave | D | 假期 |
| 300 | leaves | E | @@@LINK=leaf |
| 301 | leaves | F | leaves 自身释义 |

```ts
await reader.readRecords([
  { headword: 'leaves', locator: E },
  { headword: 'leaves', locator: F },
  { headword: 'leaf', locator: A },
  { headword: 'leaf', locator: B },
  { headword: 'leave', locator: C },
  { headword: 'leave', locator: D }
])
```

E 指向 A，后续直接命中的 A 跳过。最终顺序为 **A → F → B → C → D**，对应词头为 **leaf → leaves → leaf → leave → leave**。A 占用原词中 E 的展示位置，摘抄 A 时关联 leaves 和 leaf。

### 3. Rust 解析 LINK 与去重

- 按输入顺序处理。用 decode_mdx_locator 解出位置，沿用 find_key 的单目标选择规则。重复 Key 的直接命中仍分别读取，LINK 不自动展开为全部同名 Key。
- 单次调用内用 `HashSet<(u64, u64)>` 记录已输出的最终 Record 起止位置，用 Vec 保存首次出现的顺序。位置相同只展示一次，位置不同即使 HTML 完全相同也保留。
- 在读取直接目标及每次跳转前检查已输出位置，避免重复读取、解码、展开 StyleSheet 和跨语言传输。只有成功解析的最终 Record 才计入去重集合。
- 每条 LINK 链独立检测循环，保留现有深度限制、目标缺失与读取错误处理。批次去重不得掩盖 LINK 错误。不同词典和不同查询之间不共享集合。

### 4. HTML 重写与 CSS 隔离

- 单独解析每条 Record 的原始 HTML，复用 single-entry-rewriter.ts 和 aggregate-entry-rewriter.ts 的适用规则，处理图片、音频、链接和资源 URL，保留 Electron 与 Web 的目标差异。
- 完整文档先转换为可组合片段，再添加来源容器。分别保留原始 html、head、body 上影响样式和行为的属性，避免浏览器吞掉嵌套文档标签。普通 HTML 片段不得引入额外的样式层级变化。
- 维持词典级 CSS 命名空间和外部样式复用。用户自定义 CSS 每本词典注入一次，Dictol 公共资源每页注入一次。用真实样例确认容器和选择器映射，重点核对 body 类、直接子选择器、相对路径和词典脚本。单条完整文档应保留原有页面行为。
- 每条 Record 标记实际词头，沿用 data-dictol-headword。仅在相邻输出 Record 之间插入 ENTRY_SEPARATOR，不额外生成词头标题。

### 5. 摘抄来源

- dictionary-note-source.ts 从文本选区或图片点击位置定位所属 Record 和词典。同步检查 dictionary-view.ts 与 selection-explanation.ts 中的来源解析和校验。
- 用当前页面、当前词典实际返回的词头校验来源，覆盖未启用 Hunspell 时由 MDX LINK 引入的目标。避免只用查询阶段的 headwords 白名单，也不直接信任词典内容自行声明的属性。页面切换后不得沿用旧来源。
- 保留 dictionaryNoteTerms 的关联语义。查询 went 时，来自 went 自身的释义只关联 went，来自 go 的释义关联 went 和 go。

## 验证

### Rust 批量读取（2026-12-20）

- 在 `tests/native/mdict/cli.rs` 中生成 MDX v1 并构建 DIDX。验证原始 Key 序号、重复 Key、独立完整 HTML、多级 LINK 和直接命中指向同一记录时的顺序与实际词头。不同位置的相同内容均保留。
- `cd native/mdict && cargo test --locked --offline` 通过 31 项单元测试、4 项集成测试和 4 项文档测试。覆盖空请求、批次隔离、样式展开、无效 locator、缺失目标、循环、16 层成功与 17 层失败。
- 在 macOS ARM64 临时目录构建调试版 N-API 模块，使用 Node.js 读取生成的 MDX/DIDX，验证批量返回、单条接口、错误传播与任务执行期间关闭句柄。生成声明与 `native/mdict/index.d.ts` 一致。`npm run typecheck:node` 和相关文件差异检查通过。
- 原生接口的测试使用临时构建的调试模块。

### Node.js 读取层（2026-12-20）

- Electron 和 Web Server 通过 `collectRecordRequests` 按词头顺序收集请求，每组按 keyOrdinal 排序后最多取 10 条，保留各自 keyText。每本命中的词典调用一次 `Mdx.readRecords`。读取层不再按 HTML 内容去重或拼接。
- 页面组装直接接收 Record 数组。单词典合并重写后的 DOM，聚合页在每条释义独立重写之后加入分隔线。普通单条释义保留原有渲染路径。
- 本机重新构建 macOS ARM64 Release 模块。使用生成的 MDX/DIDX 验证 went、go 共 5 条输入，经多级 LINK 去重后返回 4 条；单词典、聚合和 Web 输出顺序一致、分隔线均为 3 条，两条内容相同但位置不同的记录均保留。
- `npm run typecheck`、相关 ESLint 和差异检查通过。词条重写、摘抄、索引重建、Web、词形、搜索取消、鼠标导航和 MDX 原生绑定等 48 项测试通过。
- 其他平台需重建原生模块。

### Record 级 HTML 重写与 CSS 隔离（2026-12-20）

- 单词典组合页和聚合页共用 entry-record-rewriter.ts，逐条映射文档节点并保留属性和脚本顺序。普通片段复用已有容器。单词典单条结果保留原生文档，按需在 body 上标记来源。
- CSS 按词典隔离，外部样式缓存版本更新为 4。跳过无法重写的选择器或无法解析的样式表，避免原样注入影响其他词典。
- 51 项相关测试、类型检查、ESLint 和生成的 MDX/DIDX 端到端组装检查通过。另用 node --test tests/main/record-css-browser.test.cjs 在 Chrome 检查单词典、Electron 聚合和 Web 聚合输出的计算样式、跨词典隔离及脚本顺序。

### MDX 重定向与摘抄来源（2026-12-20）

- Electron 单词典、聚合页和划词窗口按实际 Record 标记词头。每次加载通过内部请求头关联协议响应和 WebContents，主进程只保存每本词典的有序词头列表。锚点跳转沿用同一文档的列表。
- 文字使用选区锚点，图片使用点击位置。按当前页面、词典、Record 序号及词头校验。来源冲突、失效或图片转换期间切页时取消保存。聚合摘抄无需再次查询分组。
- 用生成的 MDX/DIDX 仅查询 went，原生返回 go、went，模拟定位后分别关联 [went, go] 和 [went]。同时查询 went、go 时返回 go、went、go、go。
- 115 项相关测试、npm run typecheck、相关 ESLint 和 git diff --check 通过。用 Electron 运行 tests/main/note-protocol-smoke.cjs，验证两个窗口同时加载相同 URL、锚点跳转、单条与多条、聚合页文字和图片定位及伪造词头。该测试使用模拟的词典读取结果。真实词典和数据库写入结果见下文。

### 整体验收

- [x] 原生测试覆盖单条、多条、同名 Key、同位置重复、不同位置相同 HTML、多级 LINK、循环、深度超限、缺失目标和示例顺序。
- [x] 统计重复目标的读取次数，确认最终 Record 在一批中只读取一次。
- [x] 主进程测试覆盖原词未命中、多个原形、词头内乱序、每词头截断、跨词典隔离和取消。检查单词典、聚合、划词及 Web 的输出顺序和分隔线数量。
- [x] 用带不同 html/body 类的完整文档及普通片段验证 DOM、CSS 隔离、资源路径与脚本顺序。
- [x] 在 Electron 中用真实词典验证资源加载、样式、脚本、文字及图片摘抄，检查开关 Hunspell 后的实际词头归属和 LINK 来源校验。
- [x] 执行 npm run typecheck、相关 ESLint、原生与 Node 测试及 git diff --check。记录真实词典、平台和未覆盖项。
- [x] 在相同词典和查询集上对比批量读取前后的原生调用次数、重复读取次数、耗时与峰值内存，分别检查普通单条和多词头 LINK 场景。

### 真实词典与回归验收

在 macOS 27.3 ARM64、Electron 44.9.3 下运行 [record-acceptance.cjs](../../../../tests/main/record-acceptance.cjs)。使用隐藏窗口、独立会话、临时 SQLite 和图片目录，只读打开本机词典及对应 DIDX。传入的参数依次为牛津 10 MDX、DIDX、Word Atlas MDX、DIDX。通过应用迁移初始化新库，无需修改已有数据库。

- 使用小型测试 aff/dic 和原生 Hunspell 引擎，分别关闭、开启词形还原。两种情况下牛津 10 的 went 均按 went、go 输出，只有一条分隔线。划词加载逻辑及聚合页的 leaves 均按 leaves、leaf、leave 输出，只有两条分隔线。
- 聚合页查询 belonging，检查 Word Atlas 的外部样式计算结果、脚本初始化和 MDD 图片解码。图片点击位置识别为 Word Atlas 的 belong，文本选区识别为牛津 10 的 belong。
- 两轮共保存 6 条文字摘抄、2 条图片摘抄。按 went、go、belonging、belong 查询，分别读回 4、2、4、4 条，其中 belong 包含两条带附件的摘抄。
- 运行 cargo test --offline --locked（native/mdict）、node --test 相关主进程和原生绑定用例、Chrome 渲染测试、npm run typecheck、相关 ESLint、git diff --check，分别通过 39、115、1 项测试及静态检查。Web 真实 HTTP 路由使用测试词典，真实 MDX 验收使用 Electron。未验证其他平台、可见窗口手动操作和第三方完整 Hunspell 规则集。隐藏窗口退出时 Chromium 打印 GPU mailbox 警告，断言通过。

### 读取性能对比

使用 [record-benchmark.cjs](../../../../tests/native/mdict/record-benchmark.cjs)，以 336334c 的 macOS ARM64 原生模块和旧 Node 逐词头并发读取、字符串去重、拼接逻辑为基准，对比当前 Release 模块和 collectRecordRequests。两侧使用相同的本机 MDX、DIDX 和词头顺序。每侧 5 个独立 Node 26.13.0 进程，交替先后顺序，每进程预热 30 次、测量 300 次，表中为各进程指标的中位数。七组样例按统一分隔线计算的输出摘要均一致。不同位置的相同 HTML 按新语义保留，另有功能测试覆盖。

计时包含 DIDX exact、请求组织、原生读取和 Node 结果处理，不含开库、Hunspell、HTML 重写与渲染。调用数只统计 MDX 读取接口。读取数来自独立的临时调试构建，在两版 mdict.rs 的 read_record 入口打印 READ、起始位置和结束位置，包括 LINK 本身。重复数按同批相同区间的额外读取计算，不代表磁盘 I/O。计时构建不含日志。峰值为进程 maxRSS，包含运行时和映射文件。

| 词典和词头 | 调用 | 读取 | 重复 | P50 微秒 | P95 微秒 | 峰值 MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 牛津 10 apple | 1→1 | 1→1 | 0→0 | 26.38→26.67 | 40.67→36.96 | 85.95→86.22 |
| 牛津 10 went + go | 3→1 | 4→3 | 1→0 | 1316.46→737.25 | 1471.79→825.54 | 132.69→91.75 |
| 牛津 10 leaves + leaf + leave | 5→1 | 7→5 | 2→0 | 717.25→537.17 | 803.67→610.54 | 90.73→90.36 |
| 牛津 10 belonging + belong | 2→1 | 3→2 | 1→0 | 257.87→227.54 | 296.63→263.00 | 86.39→86.19 |
| 牛津 10 better + good + well | 5→1 | 7→5 | 2→0 | 811.46→751.04 | 893.54→857.71 | 95.27→119.02 |
| OALDPEX went + go | 2→1 | 2→2 | 0→0 | 108.83→101.21 | 141.58→133.08 | 86.64→86.55 |
| OALDPEX leaves + leaf + leave | 3→1 | 3→3 | 0→0 | 114.29→102.92 | 145.00→129.33 | 86.94→87.09 |

单条 apple 的 P50 相差 0.29 微秒。多词头组的 P50 均降低。better 组的峰值增加约 24 MiB，额外三轮复测分别为 94.14→119.09、95.41→119.16、94.36→119.03 MiB。另用 --trace-gc 观察到批量版的回收频率较低、回收前 V8 堆较大，尚不能据此确定全部峰值差异的原因或推断长期泄漏。建议后续用实际连续查词负载检查长期驻留内存。

复现命令中 OLD 和 NEW 为两个独立的原生模块文件路径。计数时使用临时副本，在 read_record 入口增加下列日志并重新编译两版，位置参数保持不变，末尾追加 --trace。

```sh
node tests/native/mdict/record-benchmark.cjs "$MDX" "$DIDX" "$OLD" "$NEW" went go
node_modules/.bin/electron tests/main/record-acceptance.cjs "$OXFORD" "$OXFORD_INDEX" "$ATLAS" "$ATLAS_INDEX"
```

```rust
eprintln!("READ {record_start} {record_end}");
```
