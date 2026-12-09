# 调低 MDict 默认块缓存上限

- 完成日期：2026-12-08

## 结果与改动

- 将 `native/mdict/src/options.rs` 中 `CacheOptions::default()` 的默认解压块缓存上限调整为：`key_blocks_bytes` 由 `3 MiB` 降为 `1 MiB`，`record_blocks_bytes` 由 `5 MiB` 降为 `3 MiB`，以降低多词典常驻打开时的内存峰值占用。
- 重新编译并更新本机 `native/mdict/prebuilds/darwin-arm64/dictol-mdict-node.darwin-arm64.node`。

## 验证与剩余事项

- `cargo test --manifest-path native/mdict/Cargo.toml -- --skip block_queries_match_independent_oracles`：34 passed, 4 doc-tests passed。
- `cargo build --manifest-path native/mdict/Cargo.toml --release --features node --lib`：通过。
- `node --test tests/native/mdict/binding.test.mjs tests/native/mdict/didx-optimization.test.mjs`：4 passed, 0 failed。
- 未验证项：`darwin-x64` 与 `win32-x64` 跨平台原生 prebuild 未在本机重新编译；未对单本超大词典连续随机读取场景下的缓存命中率做专项对比测试。
