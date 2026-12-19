# Hunspell 多语言验收

2026-12-12 在 macOS ARM64 对照官方 Hunspell 1.7.6。LibreOffice 固定版本的 99 对词典均通过 Dictol 的 `.aff` 导入和原生对照，覆盖 297 个已知输入、297 个未知输入和 174 个具有不同词干的输入。测试逐项比对 `spell`、`stem` 和 `analyze`，并校验输入文件的 SHA-256。

| 词典编码   | 通过数 |
| ---------- | -----: |
| UTF-8      |     89 |
| ISO8859-1  |      5 |
| ISO8859-2  |      3 |
| ISO8859-7  |      1 |
| ISO8859-15 |      1 |

2026-12-14 在 macOS ARM64 复测以上语料，并对 174 个派生输入分别构建只收录原形、同时收录原词和原形的 DIDX。两组各 174 例通过，核对了左侧候选的原形标记、首项顺序和查词返回的词头集合。该步骤使用当前平台的 `native/mdict` 原生模块。

英语不规则变化取决于所加载规则的标注。`tests/main/hunspell-engine.test.cjs` 使用同时包含 `went` 和 `went st:go` 的自建词表复现同名记录遗漏，验证 `went`、`Went` 和 `WENT` 的原形。可用 `node --test tests/main/hunspell-*.test.cjs` 复跑。

另在 macOS 以本地规则验证两个俄英组合包。公开样本只从固定 LibreOffice 版本生成，组合包加载和直达映射使用自建词表测试。

87 对词典有派生样本。以下 12 对在取样中找不到符合条件的派生样本，分别通过了已知词与未知词检查。

- 规则文件没有 PFX/SFX，抽样词条也没有不同的词干。`as_IN/as_IN`、`gu_IN/gu_IN`、`gug/gug`、`lo_LA/lo_LA`、`or_IN/or_IN`、`pa_IN/pa_IN`、`te_IN/te_IN`、`th_TH/th_TH`、`vi/vi_VN`。
- 有 PFX/SFX，扫描前 50,000 行时没有找到由官方库确认的派生样本。`el_GR/el_GR`、`no/nb_NO`、`no/nn_NO`。

官方库和 Dictol 所用的同版本原生库对 `es/es_UY.aff`、`ta_IN/ta_IN.aff` 都输出 `Failure loading aff file`。两对仍返回与官方库一致的抽样结果，部分规则加载警告需要随结果保留。

## 在 macOS 和 Windows 复跑

使用 `.nvmrc` 中指定的 Node.js 版本和本机 C++ 构建工具。固定预期值由独立的官方动态库生成，复跑时直接使用项目构建的原生模块。`oracle-fixtures.jsonl` 包含公开词典的相对文件名、摘要和样本。

```sh
data_dir=/path/to/test-data
revision=79195b017e6d70151337856c59e7d13d311d6630
mkdir -p "$data_dir"
curl -fL "https://codeload.github.com/LibreOffice/dictionaries/tar.gz/$revision" \
  -o "$data_dir/dictionaries.tar.gz"
tar -xzf "$data_dir/dictionaries.tar.gz" -C "$data_dir"
npm ci
npm run hunspell:build
node --expose-gc tests/hunspell/verify.cjs \
  --libreoffice "$data_dir/dictionaries-$revision"
```

Windows 上可以用 `curl.exe` 和 `tar.exe` 下载、解包到仅含 ASCII 字符的目录，再用同一条 Node.js 命令传入 Windows 路径。原生模块测试会另外检查中文文件名和目录。

## 重新获取官方参考结果

使用 Python 3.11+ 和独立安装的官方 Hunspell 1.7.6 动态库。本次从 Homebrew 的 `libhunspell-1.7.dylib` 直接调用 C API。Linux 和 Windows 可分别传入对应的 `.so` 或 `.dll`。

```sh
python3 tests/hunspell/capture-oracle.py \
  --library /path/to/libhunspell-1.7.dylib \
  --libreoffice "$data_dir/dictionaries-$revision" \
  > "$data_dir/oracle-fixtures.jsonl"
```

脚本从 `.dic` 采样已知词，修改样本并由官方库确认未知词，用官方库的 `suffix_suggest` 与 `.aff` 的前缀规则生成派生候选，再保留官方库接受且能提取到不同词干的候选。
