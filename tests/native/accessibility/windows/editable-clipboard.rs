use super::*;

// Opt-in desktop test: copy disposable text first; restore all readable formats.
// Applications can attach non-serializable OLE metadata even to a plain text copy.
// Run alone with --ignored --test-threads=1 --nocapture.
struct DesktopClipboardBackup {
    backup: ClipboardBackup,
    sequence: u32,
}

impl DesktopClipboardBackup {
    fn capture() -> Self {
        let owner = ClipboardOwnerWindow::create().unwrap();
        let _guard = open_clipboard_with_retry(&owner).unwrap();
        let mut backup = capture_open_clipboard_backup().unwrap();
        let mut format = 0;
        loop {
            format = unsafe { EnumClipboardFormats(format) };
            if format == 0 {
                break;
            }
            let saved = backup.entries.iter().any(|entry| match entry {
                SavedClipboardFormat::HGlobal(id, _) => *id == format,
                SavedClipboardFormat::EnhMetaFile(_) => format == CF_ENHMETAFILE_ID,
            });
            if saved {
                continue;
            }
            if matches!(format, CF_TEXT_ID | CF_OEMTEXT_ID | CF_LOCALE_ID) {
                if let Some(bytes) = read_format_bytes_while_open(format) {
                    backup
                        .entries
                        .push(SavedClipboardFormat::HGlobal(format, bytes));
                }
            }
        }
        assert!(
            backup
                .entries
                .iter()
                .any(|entry| matches!(entry, SavedClipboardFormat::HGlobal(CF_UNICODETEXT_ID, _))),
            "copy disposable plain text before running this desktop test"
        );
        drop(_guard);
        Self {
            backup,
            sequence: unsafe { GetClipboardSequenceNumber() },
        }
    }

    fn track_own_write(&mut self) {
        self.sequence = unsafe { GetClipboardSequenceNumber() };
    }
}

impl Drop for DesktopClipboardBackup {
    fn drop(&mut self) {
        let owner = ClipboardOwnerWindow::create().unwrap();
        let _guard = open_clipboard_with_retry(&owner).unwrap();
        if unsafe { GetClipboardSequenceNumber() } == self.sequence {
            unsafe { EmptyClipboard() }.unwrap();
            write_backup_entries_while_open(&self.backup.entries);
        }
    }
}

fn set_data_while_open(format: u32, bytes: &[u8]) {
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, bytes.len()).unwrap();
        let dest = GlobalLock(memory);
        assert!(!dest.is_null());
        ptr::copy_nonoverlapping(bytes.as_ptr(), dest.cast::<u8>(), bytes.len());
        let _ = GlobalUnlock(memory);
        SetClipboardData(format, Some(HANDLE(memory.0))).unwrap();
    }
}

fn set_text_while_open(text: &str) {
    let bytes: Vec<u8> = text
        .encode_utf16()
        .chain(Some(0))
        .flat_map(u16::to_le_bytes)
        .collect();
    set_data_while_open(CF_UNICODETEXT_ID, &bytes);
}

fn read_text() -> Option<String> {
    let owner = ClipboardOwnerWindow::create().unwrap();
    let _guard = open_clipboard_with_retry(&owner).unwrap();
    read_unicode_text_while_open()
}

fn copy_text(owner: &ClipboardOwnerWindow, text: &str) {
    let _guard = open_clipboard_with_retry(owner).unwrap();
    unsafe { EmptyClipboard() }.unwrap();
    set_text_while_open(text);
}

#[test]
#[ignore = "uses the desktop clipboard with backup/restore; run alone with --ignored --test-threads=1 --nocapture"]
fn clipboard_transaction_regression() {
    let mut original = DesktopClipboardBackup::capture();
    let owner = ClipboardOwnerWindow::create().unwrap();
    unsafe { OpenClipboard(Some(owner.hwnd)) }.unwrap();
    unsafe { EmptyClipboard() }.unwrap();
    set_text_while_open("clipboard-sequence-probe");
    let before_close = unsafe { GetClipboardSequenceNumber() };
    unsafe { CloseClipboard() }.unwrap();
    let after_close = unsafe { GetClipboardSequenceNumber() };
    let owner_alive = unsafe { GetClipboardOwner() }.unwrap();
    drop(owner);
    let after_destroy = unsafe { GetClipboardSequenceNumber() };
    let owner_destroyed = unsafe { GetClipboardOwner() }.unwrap_or_default();
    original.track_own_write();
    println!(
        "sequence before_close={before_close}, after_close={after_close}, after_destroy={after_destroy}; owner alive={owner_alive:?}, destroyed={owner_destroyed:?}"
    );

    // Regression: a lease returned by production code must survive its own cleanup.
    let transaction = backup_and_write_clipboard("translated-text").unwrap();
    let lease_seq = transaction.lease_seq.unwrap();
    let observed_seq = unsafe { GetClipboardSequenceNumber() };
    let unchanged = transaction.is_unchanged();
    let live_owner = unsafe { GetClipboardOwner() }.unwrap();
    let expected_owner = transaction.owner.hwnd;
    drop(transaction);
    original.track_own_write();
    assert_eq!(
        observed_seq, lease_seq,
        "the transaction invalidated its own clipboard lease"
    );
    assert!(unchanged);
    assert_eq!(live_owner, expected_owner);
    assert_eq!(read_text().as_deref(), Some("clipboard-sequence-probe"));

    // Preserve both text and an application-registered format on normal/early return.
    let fixture_owner = ClipboardOwnerWindow::create().unwrap();
    let fixture_format =
        unsafe { RegisterClipboardFormatW(windows::core::w!("Dictol.ClipboardTestFixture")) };
    let fixture_bytes = b"registered-format-payload\0";
    {
        let _guard = open_clipboard_with_retry(&fixture_owner).unwrap();
        unsafe { EmptyClipboard() }.unwrap();
        set_text_while_open("original-text");
        set_data_while_open(fixture_format, fixture_bytes);
    }
    original.track_own_write();
    let transaction = backup_and_write_clipboard("translated-text").unwrap();
    let marker_format = transaction.marker_format;
    let intact = transaction.is_unchanged();
    drop(transaction);
    original.track_own_write();
    assert!(intact);
    {
        let _guard = open_clipboard_with_retry(&fixture_owner).unwrap();
        assert_eq!(
            read_unicode_text_while_open().as_deref(),
            Some("original-text")
        );
        assert!(
            read_format_bytes_while_open(fixture_format)
                .unwrap()
                .starts_with(fixture_bytes)
        );
        assert!(read_format_bytes_while_open(marker_format).is_none());
    }

    // A fresh copy must invalidate the lease even if its text equals the translation.
    for copied_text in ["new-user-copy", "translated-text"] {
        let transaction = backup_and_write_clipboard("translated-text").unwrap();
        copy_text(&fixture_owner, copied_text);
        let changed = !transaction.is_unchanged();
        drop(transaction);
        original.track_own_write();
        assert!(changed);
        assert_eq!(read_text().as_deref(), Some(copied_text));
    }

    // Simulate a takeover between initial close and lease establishment. Even a copy
    // carrying our text AND token cannot be adopted when it has another owner.
    let mut transaction = backup_and_write_clipboard("translated-text").unwrap();
    transaction.lease_seq = None;
    {
        let _guard = open_clipboard_with_retry(&fixture_owner).unwrap();
        unsafe { EmptyClipboard() }.unwrap();
        set_text_while_open("translated-text");
        set_data_while_open(transaction.marker_format, &transaction.marker);
    }
    let result = transaction.establish_lease();
    drop(transaction);
    original.track_own_write();
    assert_eq!(result, Err("clipboard-changed"));
    assert_eq!(read_text().as_deref(), Some("translated-text"));

    // Owner alone is insufficient: missing token or changed text also rejects a lease.
    for retain_marker in [false, true] {
        let mut transaction = backup_and_write_clipboard("translated-text").unwrap();
        transaction.lease_seq = None;
        let current_text = if retain_marker {
            "changed-text"
        } else {
            "translated-text"
        };
        {
            let _guard = open_clipboard_with_retry(&transaction.owner).unwrap();
            unsafe { EmptyClipboard() }.unwrap();
            set_text_while_open(current_text);
            if retain_marker {
                set_data_while_open(transaction.marker_format, &transaction.marker);
            }
        }
        let result = transaction.establish_lease();
        drop(transaction);
        original.track_own_write();
        assert_eq!(result, Err("clipboard-changed"));
        assert_eq!(read_text().as_deref(), Some(current_text));
    }

    // Failure to reacquire the clipboard must still restore our own pending write
    // when the read-only holder releases it; this covers the constructor error path.
    copy_text(&fixture_owner, "before-lock-contention");
    original.track_own_write();
    let mut transaction = backup_and_write_clipboard("translated-text").unwrap();
    transaction.lease_seq = None;
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let (unlock_tx, unlock_rx) = std::sync::mpsc::channel();
    let holder = thread::spawn(move || {
        let owner = ClipboardOwnerWindow::create().unwrap();
        let _guard = open_clipboard_with_retry(&owner).unwrap();
        locked_tx.send(()).unwrap();
        unlock_rx.recv().unwrap();
    });
    locked_rx.recv().unwrap();
    let result = transaction.establish_lease();
    unlock_tx.send(()).unwrap();
    holder.join().unwrap();
    drop(transaction);
    original.track_own_write();
    assert_eq!(result, Err("clipboard-backup-failed"));
    assert_eq!(read_text().as_deref(), Some("before-lock-contention"));

    // Empty clipboard is also a valid backup and must be restored as empty.
    {
        let _guard = open_clipboard_with_retry(&fixture_owner).unwrap();
        unsafe { EmptyClipboard() }.unwrap();
    }
    let transaction = backup_and_write_clipboard("translated-text").unwrap();
    drop(transaction);
    original.track_own_write();
    assert_eq!(unsafe { CountClipboardFormats() }, 0);
    println!(
        "stable lease, registered-format restore, external copies, takeover rejection, lock-error cleanup and empty backup passed"
    );
}
