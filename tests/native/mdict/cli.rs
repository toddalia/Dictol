use std::process::Command;

use adler2::adler32_slice;

// 生成只有一个 key block 和一个 record block 的无压缩 MDX v1。
fn dictionary(entries: &[(&str, &str)]) -> Vec<u8> {
    fn block(data: &[u8]) -> Vec<u8> {
        [&[0u8; 4], &adler32_slice(data).to_be_bytes(), data].concat()
    }

    let header: Vec<u8> =
        r#"<Dictionary GeneratedByEngineVersion="1.2" Encoding="UTF-8" Encrypted="No"
            StyleSheet="1&#10;&lt;b&gt;&#10;&lt;/b&gt;"/>"#
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
    let mut file = (header.len() as u32).to_be_bytes().to_vec();
    file.extend(&header);
    file.extend(adler32_slice(&header).to_le_bytes());

    let mut keys = Vec::new();
    let mut records = Vec::new();
    for (key, text) in entries {
        keys.extend((records.len() as u32).to_be_bytes());
        keys.extend(key.as_bytes());
        keys.push(0);
        records.extend(text.as_bytes());
    }
    let count = entries.len() as u32;
    let mut index = count.to_be_bytes().to_vec();
    for key in [entries[0].0, entries.last().unwrap().0] {
        index.push(key.len() as u8);
        index.extend(key.as_bytes());
    }
    let key_block = block(&keys);
    index.extend((key_block.len() as u32).to_be_bytes());
    index.extend((keys.len() as u32).to_be_bytes());
    for n in [1, count, index.len() as u32, key_block.len() as u32] {
        file.extend(n.to_be_bytes());
    }
    file.extend(index);
    file.extend(key_block);

    let record_block = block(&records);
    let size = record_block.len() as u32;
    for n in [1, count, 8, size, size, records.len() as u32] {
        file.extend(n.to_be_bytes());
    }
    file.extend(record_block);
    file
}

#[test]
fn lookup_can_preserve_link_records() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("links.mdx");
    let data = dictionary(&[
        ("alias", "@@@LINK=middle\r\n"),
        ("alias", "`1`附注"),
        ("broken", "@@@LINK=missing"),
        ("middle", "@@@LINK=target"),
        ("target", "释义"),
    ]);
    std::fs::write(&path, data).unwrap();
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_mdict"))
            .args(args)
            .arg(&path)
            .output()
            .unwrap()
    };
    let check = |args: &[&str], expected: &str| {
        let output = run(args);
        assert!(output.status.success(), "{args:?}: {output:?}");
        assert_eq!(output.stdout, expected.as_bytes(), "{args:?}");
    };
    check(&["-l", "alias"], "释义");
    check(&["-L", "alias"], "释义<b>附注</b>");
    check(&["--no-follow", "-l", "alias"], "@@@LINK=middle\r\n");
    check(
        &["-L", "alias", "--no-follow"],
        "@@@LINK=middle\r\n<b>附注</b>",
    );
    check(&["--lookup", "broken", "--no-follow"], "@@@LINK=missing");
    check(&["--lookup-all", "missing", "--no-follow"], "");
    assert_eq!(run(&["-l", "broken"]).status.code(), Some(1));
    assert_eq!(run(&["--no-follow", "-k", "alias"]).status.code(), Some(2));
}

fn fixture(entries: &[(&str, &str)]) -> (tempfile::TempDir, mdict::Mdx, mdict::DidxIndex) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("records.mdx");
    let index_path = dir.path().join("records.didx");
    std::fs::write(&path, dictionary(entries)).unwrap();
    let mdx = mdict::Mdx::open(path).unwrap();
    mdict::DidxIndex::build(&mdict::MdxIndexSource(mdx.as_mdict()), &index_path).unwrap();
    let index = mdict::DidxIndex::open(index_path).unwrap();
    (dir, mdx, index)
}

fn requests(index: &mdict::DidxIndex, words: &[&str]) -> Vec<mdict::RecordRequest> {
    words
        .iter()
        .flat_map(|word| index.exact(word, None).unwrap())
        .map(|hit| mdict::RecordRequest {
            headword: hit.key_text,
            locator: hit.locator,
        })
        .collect()
}

#[test]
fn batch_preserves_request_order_and_deduplicates_final_ranges_only() {
    let first = r#"<html><body class="leaf">树叶</body></html>"#;
    let own = r#"<html><body class="leaves">自身释义</body></html>"#;
    let (_dir, mdx, index) = fixture(&[
        ("leaf", first),
        ("leaf", "`1`书页"),
        ("leave", "相同内容"),
        ("leave", "相同内容"),
        ("leaves", "@@@LINK=middle"),
        ("leaves", own),
        ("middle", "@@@LINK=leaf"),
    ]);
    let hits = index.exact("leaves", None).unwrap();
    assert_eq!(
        hits.iter().map(|m| m.key_ordinal).collect::<Vec<_>>(),
        [4, 5]
    );
    let batch = requests(&index, &["leaves", "leaf", "leave", "middle", "leaf"]);
    let records = mdx.read_records(batch).unwrap();
    let actual: Vec<_> = records
        .iter()
        .map(|r| (r.headword.as_str(), r.html.as_str()))
        .collect();
    assert_eq!(
        actual,
        [
            ("leaf", first),
            ("leaves", own),
            ("leaf", "<b>书页</b>"),
            ("leave", "相同内容"),
            ("leave", "相同内容"),
        ]
    );
    // 先直接命中再经多级 LINK 到达同一位置，去重状态仅在本批有效。
    let direct = mdx
        .read_records(requests(&index, &["leaf", "middle"]))
        .unwrap();
    assert_eq!(direct.len(), 2);
    assert_eq!(direct[0], records[0]);
    assert_eq!(direct[1], records[2]);
    assert!(mdx.read_records(vec![]).unwrap().is_empty());
}

#[test]
fn batch_reports_link_errors_and_invalid_locators() {
    use mdict::{Error, LinkError};
    let (_dir, mdx, index) = fixture(&[
        ("a", "@@@LINK=b"),
        ("b", "@@@LINK=a"),
        ("broken", "@@@LINK=missing"),
        ("ok", "ok"),
    ]);
    assert!(matches!(
        mdx.read_records(requests(&index, &["ok", "a"])),
        Err(Error::Link(LinkError::Cycle { .. }))
    ));
    assert!(matches!(
        mdx.read_records(requests(&index, &["broken"])),
        Err(Error::Link(LinkError::Missing { .. }))
    ));
    let mut bad = requests(&index, &["ok"]);
    bad[0].locator.push(0);
    assert!(mdx.read_records(bad).is_err());
}

#[test]
fn batch_observes_link_depth_limit_even_when_target_was_already_read() {
    use mdict::{Error, LinkError};
    let mut chain: Vec<_> = (0..17)
        .map(|n| (format!("key{n:02}"), format!("@@@LINK=key{:02}", n + 1)))
        .collect();
    chain.push(("key17".into(), "end".into()));
    let entries: Vec<_> = chain
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let (_dir, mdx, index) = fixture(&entries);
    let records = mdx.read_records(requests(&index, &["key01"])).unwrap();
    assert_eq!(records[0].headword, "key17");
    assert!(matches!(
        mdx.read_records(requests(&index, &["key17", "key00"])),
        Err(Error::Link(LinkError::TooDeep { maximum: 16 }))
    ));
}
