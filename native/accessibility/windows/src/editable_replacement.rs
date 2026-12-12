#[derive(Clone, Debug)]
pub struct EditableSelectionAnchor {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug)]
pub struct EditableSelectionCapture {
    pub session_id: String,
    pub text: String,
    pub anchor: Option<EditableSelectionAnchor>,
    pub program_name: Option<String>,
}

#[derive(Clone, Debug)]
pub struct EditableSelectionCaptureResult {
    pub result: Option<EditableSelectionCapture>,
    pub failure: Option<String>,
}

#[derive(Clone, Debug)]
pub struct EditableSelectionReplaceResult {
    pub status: String,
    pub failure: Option<String>,
}

const CF_TEXT_ID: u32 = 1;
const CF_BITMAP_ID: u32 = 2;
const CF_METAFILEPICT_ID: u32 = 3;
const CF_OEMTEXT_ID: u32 = 7;
const CF_PALETTE_ID: u32 = 9;
const CF_UNICODETEXT_ID: u32 = 13;
const CF_ENHMETAFILE_ID: u32 = 14;
const CF_LOCALE_ID: u32 = 16;
const CF_OWNERDISPLAY_ID: u32 = 0x0080;
const CF_DSPTEXT_ID: u32 = 0x0081;
const CF_DSPBITMAP_ID: u32 = 0x0082;
const CF_DSPMETAFILEPICT_ID: u32 = 0x0083;
const CF_DSPENHMETAFILE_ID: u32 = 0x008E;
const CF_PRIVATEFIRST_ID: u32 = 0x0200;
const CF_PRIVATELAST_ID: u32 = 0x02FF;
const CF_GDIOBJFIRST_ID: u32 = 0x0300;
const CF_GDIOBJLAST_ID: u32 = 0x03FF;

/// Formats that Windows auto-synthesizes or whose handles are private/GDI-owned rather than HGLOBAL.
/// Skipping these during clipboard backup avoids false failures when OLE/Office/Chromium data is on the clipboard.
pub fn is_skipped_clipboard_format(fmt: u32) -> bool {
    matches!(
        fmt,
        CF_TEXT_ID
            | CF_OEMTEXT_ID
            | CF_LOCALE_ID
            | CF_BITMAP_ID
            | CF_PALETTE_ID
            | CF_METAFILEPICT_ID
            | CF_OWNERDISPLAY_ID
            | CF_DSPTEXT_ID
            | CF_DSPBITMAP_ID
            | CF_DSPMETAFILEPICT_ID
            | CF_DSPENHMETAFILE_ID
    ) || (CF_PRIVATEFIRST_ID..=CF_PRIVATELAST_ID).contains(&fmt)
        || (CF_GDIOBJFIRST_ID..=CF_GDIOBJLAST_ID).contains(&fmt)
}

/// Remove embedded object replacement markers (U+FFFC) emitted by UIA/Chromium providers.
pub fn clean_selected_text(raw: &str) -> String {
    if !raw.contains('\u{fffc}') {
        return raw.to_owned();
    }
    raw.replace('\u{fffc}', "")
}

/// Detect Monaco/VS Code empty-selection whole-line copy metadata in UTF-8 or UTF-16LE (Chromium Pickle) bytes.
pub fn bytes_indicate_empty_selection_copy(bytes: &[u8]) -> bool {
    const NEEDLES: [&[u8]; 2] = [
        b"\"isFromEmptySelection\":true",
        b"\"isFromEmptySelection\": true",
    ];
    for needle in NEEDLES {
        if bytes.windows(needle.len()).any(|w| w == needle) {
            return true;
        }
        let u16_len = needle.len() * 2;
        if bytes.len() >= u16_len {
            for start in 0..=(bytes.len() - u16_len) {
                let matched = needle
                    .iter()
                    .enumerate()
                    .all(|(idx, &ch)| bytes[start + idx * 2] == ch && bytes[start + idx * 2 + 1] == 0);
                if matched {
                    return true;
                }
            }
        }
    }
    false
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;
    use std::thread;
    use std::time::Duration;

    use windows::core::{BSTR, Interface, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{
        CloseHandle, ERROR_ACCESS_DENIED, GetLastError, GlobalFree, HANDLE, HGLOBAL, HWND, LPARAM,
        WPARAM,
    };
    use windows::Win32::Graphics::Gdi::{
        DeleteEnhMetaFile, GetEnhMetaFileBits, HENHMETAFILE, SetEnhMetaFileBits,
    };
    use windows::Win32::Security::{
        GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL,
        TOKEN_QUERY, TokenIntegrityLevel,
    };
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize,
    };
    use windows::Win32::System::DataExchange::{
        CloseClipboard, CountClipboardFormats, EmptyClipboard, EnumClipboardFormats,
        GetClipboardData, GetClipboardOwner, GetClipboardSequenceNumber, OpenClipboard,
        RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock,
    };
    use windows::Win32::System::Ole::{
        SafeArrayDestroy, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };
    use windows::Win32::System::Variant::{
        VARIANT, VT_ARRAY, VT_BSTR, VT_DISPATCH, VT_I4, VT_UNKNOWN, VariantClear,
    };
    use windows::Win32::UI::Accessibility::{
        AccessibleObjectFromWindow, CUIAutomation, IAccessible, IUIAutomation,
        IUIAutomationElement, IUIAutomationLegacyIAccessiblePattern, IUIAutomationTextPattern,
        IUIAutomationTextRange, IUIAutomationValuePattern, ROLE_SYSTEM_OUTLINEBUTTON,
        ROLE_SYSTEM_TEXT, ROLE_SYSTEM_TITLEBAR, UIA_DataItemControlTypeId,
        UIA_LegacyIAccessiblePatternId, UIA_ListItemControlTypeId, UIA_TextPatternId,
        UIA_TreeItemControlTypeId, UIA_ValuePatternId,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, SendInput, VIRTUAL_KEY, VK_CONTROL, VK_INSERT,
        VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT,
        VK_RWIN, VK_SHIFT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GWL_STYLE, GetClassNameW, GetForegroundWindow,
        GetWindowLongW, GetWindowThreadProcessId, HWND_MESSAGE, OBJID_CLIENT, SendMessageW,
        WINDOW_EX_STYLE, WINDOW_STYLE,
    };

    const EM_GETSEL: u32 = 0x00B0;
    const EM_REPLACESEL: u32 = 0x00C2;

    const MAX_TEXT_LENGTH: usize = 10_000;
    const MAX_CLIPBOARD_BACKUP_BYTES: usize = 32 * 1024 * 1024;
    const PASTE_CONSUME_DELAY_MS: u64 = 280;
    const ES_READONLY_FLAG: i32 = 0x0800;

    static SESSION_COUNTER: AtomicU64 = AtomicU64::new(1);
    static ACTIVE_SESSION: Mutex<Option<EditableSession>> = Mutex::new(None);

    #[derive(Clone)]
    struct LegacyEditTarget {
        hwnd: isize,
        runtime_id: Vec<i32>,
        value_snapshot: String,
        range: (usize, usize),
    }

    #[derive(Clone)]
    struct EditableSession {
        session_id: String,
        pid: u32,
        foreground_hwnd: isize,
        legacy_edit: Option<LegacyEditTarget>,
    }

    struct ComApartment;
    impl Drop for ComApartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    fn init_com() -> Result<ComApartment, String> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
            .ok()
            .map_err(|err| err.to_string())?;
        Ok(ComApartment)
    }

    fn next_session_id() -> String {
        let count = SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = unsafe { GetCurrentProcessId() };
        format!("win-{pid}-{count}")
    }

    fn token_integrity_rid(token: HANDLE) -> Result<u32, String> {
        let mut needed = 0u32;
        let _ = unsafe { GetTokenInformation(token, TokenIntegrityLevel, None, 0, &mut needed) };
        if needed == 0 {
            return Err("integrity-query-failed".to_owned());
        }
        let mut buffer = vec![0u8; needed as usize];
        unsafe {
            GetTokenInformation(
                token,
                TokenIntegrityLevel,
                Some(buffer.as_mut_ptr().cast()),
                needed,
                &mut needed,
            )
            .map_err(|_| "integrity-query-failed".to_owned())?;
            let label = &*(buffer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>());
            let count_ptr = GetSidSubAuthorityCount(label.Label.Sid);
            if count_ptr.is_null() || *count_ptr == 0 {
                return Err("integrity-sid-invalid".to_owned());
            }
            let rid_ptr = GetSidSubAuthority(label.Label.Sid, (*count_ptr - 1) as u32);
            if rid_ptr.is_null() {
                return Err("integrity-rid-invalid".to_owned());
            }
            Ok(*rid_ptr)
        }
    }

    /// Independent UIPI check: compare target process Integrity Level against current process.
    fn check_target_not_elevated(target_pid: u32) -> Result<(), &'static str> {
        let mut self_token = HANDLE::default();
        unsafe {
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut self_token)
                .map_err(|_| "focus-unavailable")?;
        }
        let self_rid = token_integrity_rid(self_token);
        let _ = unsafe { CloseHandle(self_token) };
        let Ok(self_rid) = self_rid else {
            return Err("focus-unavailable");
        };

        let target_proc =
            match unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, target_pid) } {
                Ok(handle) => handle,
                Err(_) => {
                    let err = unsafe { GetLastError() };
                    return if err == ERROR_ACCESS_DENIED {
                        Err("elevated-target")
                    } else {
                        Err("focus-unavailable")
                    };
                }
            };

        let mut target_token = HANDLE::default();
        let token_res = unsafe { OpenProcessToken(target_proc, TOKEN_QUERY, &mut target_token) };
        let _ = unsafe { CloseHandle(target_proc) };
        if token_res.is_err() {
            let err = unsafe { GetLastError() };
            return if err == ERROR_ACCESS_DENIED {
                Err("elevated-target")
            } else {
                Err("focus-unavailable")
            };
        }

        let target_rid = token_integrity_rid(target_token);
        let _ = unsafe { CloseHandle(target_token) };
        match target_rid {
            Ok(rid) if rid > self_rid => Err("elevated-target"),
            Ok(_) => Ok(()),
            Err(_) => Err("focus-unavailable"),
        }
    }

    fn query_program_name(pid: u32) -> Option<String> {
        let process =
            unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
        let mut path = [0u16; 4096];
        let mut length = path.len() as u32;
        let result = unsafe {
            QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(path.as_mut_ptr()),
                &mut length,
            )
        };
        let _ = unsafe { CloseHandle(process) };
        result.ok()?;
        let full = String::from_utf16_lossy(&path[..length as usize]);
        Some(full.rsplit('\\').next().unwrap_or(&full).to_owned())
    }

    fn read_runtime_id(element: &IUIAutomationElement) -> Option<Vec<i32>> {
        let array = unsafe { element.GetRuntimeId() }.ok()?;
        if array.is_null() {
            return None;
        }
        let read = (|| -> windows::core::Result<Vec<i32>> {
            let lower = unsafe { SafeArrayGetLBound(array, 1)? };
            let upper = unsafe { SafeArrayGetUBound(array, 1)? };
            let mut ids = Vec::with_capacity((upper - lower + 1).max(0) as usize);
            for idx in lower..=upper {
                let mut value = 0i32;
                unsafe { SafeArrayGetElement(array, &idx, (&mut value as *mut i32).cast())? };
                ids.push(value);
            }
            Ok(ids)
        })();
        let _ = unsafe { SafeArrayDestroy(array) };
        read.ok().filter(|ids| !ids.is_empty())
    }

    fn first_bounding_rect(range: &IUIAutomationTextRange) -> Option<EditableSelectionAnchor> {
        let array = unsafe { range.GetBoundingRectangles() }.ok()?;
        if array.is_null() {
            return None;
        }
        let read = (|| -> windows::core::Result<Option<EditableSelectionAnchor>> {
            let lower = unsafe { SafeArrayGetLBound(array, 1)? };
            let upper = unsafe { SafeArrayGetUBound(array, 1)? };
            if upper - lower < 3 {
                return Ok(None);
            }
            let rect_count = ((upper - lower + 1) / 4).max(0);
            for r in 0..rect_count {
                let base = lower + r * 4;
                let mut rect = [0.0f64; 4];
                for (i, slot) in rect.iter_mut().enumerate() {
                    unsafe {
                        SafeArrayGetElement(array, &(base + i as i32), (slot as *mut f64).cast())?
                    };
                }
                if rect[2] > 0.0 && rect[3] > 0.0 && rect[2] < 10000.0 && rect[3] < 1000.0 {
                    return Ok(Some(EditableSelectionAnchor {
                        x: rect[0],
                        y: rect[1],
                        width: rect[2],
                        height: rect[3],
                    }));
                }
            }
            Ok(None)
        })();
        let _ = unsafe { SafeArrayDestroy(array) };
        read.ok().flatten()
    }

    fn small_element_anchor(element: &IUIAutomationElement) -> Option<EditableSelectionAnchor> {
        let rect = unsafe { element.CurrentBoundingRectangle() }.ok()?;
        let width = (rect.right - rect.left) as f64;
        let height = (rect.bottom - rect.top) as f64;
        if width > 0.0 && height > 0.0 && height <= 320.0 {
            Some(EditableSelectionAnchor {
                x: rect.left as f64,
                y: rect.top as f64,
                width,
                height,
            })
        } else {
            None
        }
    }

    fn window_class_name(hwnd: HWND) -> Option<String> {
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, &mut buf) };
        if len <= 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }

    fn is_win32_edit_readonly(hwnd: HWND) -> bool {
        let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) };
        (style & ES_READONLY_FLAG) != 0
    }

    fn is_legacy_win32_edit(hwnd: HWND) -> bool {
        window_class_name(hwnd).is_some_and(|name| name.eq_ignore_ascii_case("Edit"))
    }

    enum AccessibleQueryOutcome {
        Text(String),
        NonTextObject,
        Unavailable,
    }

    fn classify_accessible_role(accessible: &IAccessible, child: &VARIANT) -> AccessibleQueryOutcome {
        let Ok(role_var) = (unsafe { accessible.get_accRole(child) }) else {
            return AccessibleQueryOutcome::Unavailable;
        };
        let mut outcome = AccessibleQueryOutcome::Unavailable;
        unsafe {
            if role_var.Anonymous.Anonymous.vt == VT_I4 {
                let role_val = role_var.Anonymous.Anonymous.Anonymous.lVal as u32;
                if role_val != ROLE_SYSTEM_TEXT
                    && (ROLE_SYSTEM_TITLEBAR..=ROLE_SYSTEM_OUTLINEBUTTON).contains(&role_val)
                {
                    outcome = AccessibleQueryOutcome::NonTextObject;
                }
            }
        }
        let mut role_var = role_var;
        let _ = unsafe { VariantClear(&mut role_var) };
        outcome
    }

    fn read_accessible_selection(accessible: &IAccessible) -> AccessibleQueryOutcome {
        let Ok(mut selection) = (unsafe { accessible.accSelection() }) else {
            return AccessibleQueryOutcome::Unavailable;
        };
        let outcome = unsafe {
            let vt = selection.Anonymous.Anonymous.vt;
            if vt == VT_BSTR {
                let bstr: &BSTR = &selection.Anonymous.Anonymous.Anonymous.bstrVal;
                let cleaned = clean_selected_text(&bstr.to_string());
                if !cleaned.trim().is_empty() {
                    AccessibleQueryOutcome::Text(cleaned)
                } else {
                    AccessibleQueryOutcome::Unavailable
                }
            } else if vt == VT_UNKNOWN || (vt.0 & VT_ARRAY.0) != 0 {
                AccessibleQueryOutcome::NonTextObject
            } else if vt == VT_I4 {
                classify_accessible_role(accessible, &selection)
            } else if vt == VT_DISPATCH {
                if let Some(disp) = selection.Anonymous.Anonymous.Anonymous.pdispVal.as_ref() {
                    if let Ok(child_acc) = disp.cast::<IAccessible>() {
                        let mut self_var = VARIANT::default();
                        (*self_var.Anonymous.Anonymous).vt = VT_I4;
                        (*self_var.Anonymous.Anonymous).Anonymous.lVal = 0; // CHILDID_SELF
                        classify_accessible_role(&child_acc, &self_var)
                    } else {
                        AccessibleQueryOutcome::Unavailable
                    }
                } else {
                    AccessibleQueryOutcome::Unavailable
                }
            } else {
                AccessibleQueryOutcome::Unavailable
            }
        };
        let _ = unsafe { VariantClear(&mut selection) };
        outcome
    }

    fn try_read_uia_selection(
        automation: &IUIAutomation,
        focused: &IUIAutomationElement,
        pid: u32,
    ) -> Result<Option<(String, Option<EditableSelectionAnchor>)>, &'static str> {
        let Ok(walker) = (unsafe { automation.ControlViewWalker() }) else {
            return Ok(None);
        };
        let mut current = focused.clone();
        for depth in 0..10 {
            if depth > 0 {
                let Ok(parent) = (unsafe { walker.GetParentElement(&current) }) else {
                    break;
                };
                if unsafe { parent.CurrentProcessId() }.ok().map(|p| p as u32) != Some(pid) {
                    break;
                }
                if unsafe { parent.CurrentIsPassword() }.is_ok_and(|b| b.as_bool()) {
                    return Err("read-only");
                }
                current = parent;
            }
            if let Ok(pattern) =
                unsafe { current.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) }
            {
                if let Ok(ranges) = unsafe { pattern.GetSelection() } {
                    let count = unsafe { ranges.Length() }.unwrap_or(0);
                    if count > 1 {
                        return Err("multi-selection");
                    }
                    if count == 1 {
                        if let Ok(range) = unsafe { ranges.GetElement(0) } {
                            if let Ok(raw) =
                                unsafe { range.GetText((MAX_TEXT_LENGTH + 1024) as i32) }
                            {
                                let cleaned = clean_selected_text(&raw.to_string());
                                if !cleaned.trim().is_empty() {
                                    let anchor = first_bounding_rect(&range)
                                        .or_else(|| small_element_anchor(focused));
                                    return Ok(Some((cleaned, anchor)));
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(None)
    }

    fn is_key_down(vk: VIRTUAL_KEY) -> bool {
        (unsafe { GetAsyncKeyState(vk.0 as i32) } as u16 & 0x8000) != 0
    }

    fn make_key_input(vk: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn wait_and_release_modifiers() {
        for _ in 0..40 {
            if !is_key_down(VK_CONTROL)
                && !is_key_down(VK_MENU)
                && !is_key_down(VK_SHIFT)
                && !is_key_down(VK_LWIN)
                && !is_key_down(VK_RWIN)
            {
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }

        let mut releases = Vec::new();
        for (vk, extended) in [
            (VK_LMENU, false),
            (VK_RMENU, true),
            (VK_LSHIFT, false),
            (VK_RSHIFT, true),
            (VK_LWIN, true),
            (VK_RWIN, true),
            (VK_LCONTROL, false),
            (VK_RCONTROL, true),
        ] {
            if is_key_down(vk) {
                let flags = if extended {
                    KEYEVENTF_KEYUP | KEYEVENTF_EXTENDEDKEY
                } else {
                    KEYEVENTF_KEYUP
                };
                releases.push(make_key_input(vk, flags));
            }
        }
        if !releases.is_empty() {
            let _ = unsafe { SendInput(&releases, std::mem::size_of::<INPUT>() as i32) };
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn send_ctrl_combo(vk_code: u16, extended: bool) -> bool {
        let key = VIRTUAL_KEY(vk_code);
        let down_flags = if extended {
            KEYEVENTF_EXTENDEDKEY
        } else {
            KEYBD_EVENT_FLAGS(0)
        };
        let up_flags = if extended {
            KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP
        } else {
            KEYEVENTF_KEYUP
        };
        let inputs = [
            make_key_input(VK_CONTROL, KEYBD_EVENT_FLAGS(0)),
            make_key_input(key, down_flags),
            make_key_input(key, up_flags),
            make_key_input(VK_CONTROL, KEYEVENTF_KEYUP),
        ];
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent != inputs.len() as u32 {
            let cleanup = [make_key_input(VK_CONTROL, KEYEVENTF_KEYUP)];
            let _ = unsafe { SendInput(&cleanup, std::mem::size_of::<INPUT>() as i32) };
            return false;
        }
        true
    }

    struct ClipboardOwnerWindow {
        hwnd: HWND,
    }

    impl ClipboardOwnerWindow {
        fn create() -> Result<Self, &'static str> {
            let class_name: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let hwnd = unsafe {
                CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    PCWSTR(class_name.as_ptr()),
                    None,
                    WINDOW_STYLE(0),
                    0,
                    0,
                    0,
                    0,
                    Some(HWND_MESSAGE),
                    None,
                    None,
                    None,
                )
            }
            .map_err(|_| "clipboard-backup-failed")?;
            if hwnd.0.is_null() {
                return Err("clipboard-backup-failed");
            }
            Ok(Self { hwnd })
        }
    }

    impl Drop for ClipboardOwnerWindow {
        fn drop(&mut self) {
            let _ = unsafe { DestroyWindow(self.hwnd) };
        }
    }

    struct ClipboardGuard<'a> {
        _owner: &'a ClipboardOwnerWindow,
    }
    impl Drop for ClipboardGuard<'_> {
        fn drop(&mut self) {
            let _ = unsafe { CloseClipboard() };
        }
    }

    fn open_clipboard_with_retry(
        owner: &ClipboardOwnerWindow,
    ) -> Result<ClipboardGuard<'_>, &'static str> {
        for _ in 0..10 {
            if unsafe { OpenClipboard(Some(owner.hwnd)) }.is_ok() {
                return Ok(ClipboardGuard { _owner: owner });
            }
            thread::sleep(Duration::from_millis(10));
        }
        Err("clipboard-backup-failed")
    }

    enum SavedClipboardFormat {
        HGlobal(u32, Vec<u8>),
        EnhMetaFile(Vec<u8>),
    }

    struct ClipboardBackup {
        entries: Vec<SavedClipboardFormat>,
    }

    struct ClipboardTransaction {
        owner: ClipboardOwnerWindow,
        backup: ClipboardBackup,
        marker_format: u32,
        marker: Vec<u8>,
        translated: String,
        lease_seq: Option<u32>,
    }

    impl ClipboardTransaction {
        fn owns_open_clipboard(&self) -> bool {
            unsafe { GetClipboardOwner() }.ok() == Some(self.owner.hwnd)
                && read_format_bytes_while_open(self.marker_format)
                    .is_some_and(|bytes| bytes.starts_with(&self.marker))
                && read_unicode_text_while_open().as_deref() == Some(self.translated.as_str())
        }

        fn establish_lease(&mut self) -> Result<(), &'static str> {
            let _guard = open_clipboard_with_retry(&self.owner)?;
            if !self.owns_open_clipboard() {
                return Err("clipboard-changed");
            }
            self.lease_seq = Some(unsafe { GetClipboardSequenceNumber() });
            Ok(())
        }

        fn is_unchanged(&self) -> bool {
            self.lease_seq == Some(unsafe { GetClipboardSequenceNumber() })
        }
    }

    impl Drop for ClipboardTransaction {
        fn drop(&mut self) {
            if self.lease_seq.is_some() && !self.is_unchanged() {
                return;
            }
            let Ok(_guard) = open_clipboard_with_retry(&self.owner) else {
                return;
            };
            if (self.lease_seq.is_some() && !self.is_unchanged()) || !self.owns_open_clipboard() {
                return;
            }
            if unsafe { EmptyClipboard() }.is_ok() {
                write_backup_entries_while_open(&self.backup.entries);
            }
        }
    }

    fn capture_open_clipboard_backup() -> Result<ClipboardBackup, &'static str> {
        if unsafe { CountClipboardFormats() } <= 0 {
            return Ok(ClipboardBackup {
                entries: Vec::new(),
            });
        }
        let mut entries = Vec::new();
        let mut total_bytes = 0usize;
        let mut fmt = 0u32;
        loop {
            fmt = unsafe { EnumClipboardFormats(fmt) };
            if fmt == 0 {
                break;
            }
            if is_skipped_clipboard_format(fmt) {
                continue;
            }
            if fmt == CF_ENHMETAFILE_ID {
                let Ok(handle) = (unsafe { GetClipboardData(CF_ENHMETAFILE_ID) }) else {
                    continue;
                };
                if handle.is_invalid() {
                    continue;
                }
                let hemf = HENHMETAFILE(handle.0);
                let emf_size = unsafe { GetEnhMetaFileBits(hemf, None) } as usize;
                if emf_size == 0 {
                    continue;
                }
                total_bytes = total_bytes.saturating_add(emf_size);
                if total_bytes > MAX_CLIPBOARD_BACKUP_BYTES {
                    return Err("clipboard-backup-failed");
                }
                let mut buf = vec![0u8; emf_size];
                let copied = unsafe { GetEnhMetaFileBits(hemf, Some(&mut buf)) } as usize;
                if copied == emf_size {
                    entries.push(SavedClipboardFormat::EnhMetaFile(buf));
                }
                continue;
            }

            let Ok(handle) = (unsafe { GetClipboardData(fmt) }) else {
                continue;
            };
            if handle.is_invalid() {
                continue;
            }
            let hglobal = HGLOBAL(handle.0);
            let size = unsafe { GlobalSize(hglobal) };
            if size == 0 {
                // Non-HGLOBAL or unresolvable handle: skip safely rather than aborting.
                continue;
            }
            total_bytes = total_bytes.saturating_add(size);
            if total_bytes > MAX_CLIPBOARD_BACKUP_BYTES {
                return Err("clipboard-backup-failed");
            }
            let ptr = unsafe { GlobalLock(hglobal) };
            if ptr.is_null() {
                continue;
            }
            let mut bytes = vec![0u8; size];
            unsafe {
                ptr::copy_nonoverlapping(ptr.cast::<u8>(), bytes.as_mut_ptr(), size);
                let _ = GlobalUnlock(hglobal);
            }
            entries.push(SavedClipboardFormat::HGlobal(fmt, bytes));
        }
        Ok(ClipboardBackup { entries })
    }

    fn write_backup_entries_while_open(entries: &[SavedClipboardFormat]) {
        for entry in entries {
            match entry {
                SavedClipboardFormat::EnhMetaFile(bytes) => {
                    let hemf = unsafe { SetEnhMetaFileBits(bytes) };
                    if !hemf.is_invalid() {
                        if unsafe { SetClipboardData(CF_ENHMETAFILE_ID, Some(HANDLE(hemf.0))) }
                            .is_err()
                        {
                            let _ = unsafe { DeleteEnhMetaFile(Some(hemf)) };
                        }
                    }
                }
                SavedClipboardFormat::HGlobal(fmt, bytes) => {
                    if let Ok(hmem) = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) } {
                        let dest = unsafe { GlobalLock(hmem) };
                        if !dest.is_null() {
                            unsafe {
                                ptr::copy_nonoverlapping(
                                    bytes.as_ptr(),
                                    dest.cast::<u8>(),
                                    bytes.len(),
                                );
                                let _ = GlobalUnlock(hmem);
                                if SetClipboardData(*fmt, Some(HANDLE(hmem.0))).is_err() {
                                    let _ = GlobalFree(Some(hmem));
                                }
                            }
                        } else {
                            let _ = unsafe { GlobalFree(Some(hmem)) };
                        }
                    }
                }
            }
        }
    }

    fn write_history_exclusion_markers_while_open() {
        for marker_name in [
            "ExcludeClipboardContentFromMonitorProcessing\0",
            "CanIncludeInClipboardHistory\0",
        ] {
            let wide: Vec<u16> = marker_name.encode_utf16().collect();
            let marker_fmt = unsafe { RegisterClipboardFormatW(PCWSTR(wide.as_ptr())) };
            if marker_fmt != 0 {
                if let Ok(marker_mem) = unsafe { GlobalAlloc(GMEM_MOVEABLE, 4) } {
                    let marker_ptr = unsafe { GlobalLock(marker_mem) };
                    if !marker_ptr.is_null() {
                        unsafe {
                            ptr::write_bytes(marker_ptr.cast::<u8>(), 0, 4);
                            let _ = GlobalUnlock(marker_mem);
                            if SetClipboardData(marker_fmt, Some(HANDLE(marker_mem.0))).is_err() {
                                let _ = GlobalFree(Some(marker_mem));
                            }
                        }
                    } else {
                        let _ = unsafe { GlobalFree(Some(marker_mem)) };
                    }
                }
            }
        }
    }

    fn write_clipboard_bytes_while_open(format: u32, bytes: &[u8]) -> Result<(), &'static str> {
        let hmem =
            unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) }.map_err(|_| "write-failed")?;
        let dest = unsafe { GlobalLock(hmem) };
        if dest.is_null() {
            let _ = unsafe { GlobalFree(Some(hmem)) };
            return Err("write-failed");
        }
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), dest.cast::<u8>(), bytes.len());
            let _ = GlobalUnlock(hmem);
            if SetClipboardData(format, Some(HANDLE(hmem.0))).is_err() {
                let _ = GlobalFree(Some(hmem));
                return Err("write-failed");
            }
        }
        Ok(())
    }

    fn backup_and_write_clipboard(translated: &str) -> Result<ClipboardTransaction, &'static str> {
        let owner = ClipboardOwnerWindow::create()?;
        let marker_format = unsafe {
            RegisterClipboardFormatW(windows::core::w!(
                "Dictol.EditableReplacement.ClipboardLease"
            ))
        };
        if marker_format == 0 {
            return Err("write-failed");
        }
        let mut marker = next_session_id().into_bytes();
        marker.push(0);
        let _guard = open_clipboard_with_retry(&owner)?;
        let backup = capture_open_clipboard_backup()?;

        unsafe { EmptyClipboard() }.map_err(|_| "write-failed")?;

        let bytes: Vec<u8> = translated
            .encode_utf16()
            .chain(Some(0))
            .flat_map(u16::to_le_bytes)
            .collect();
        let write_result = write_clipboard_bytes_while_open(CF_UNICODETEXT_ID, &bytes)
            .and_then(|_| write_clipboard_bytes_while_open(marker_format, &marker));
        if let Err(code) = write_result {
            let _ = unsafe { EmptyClipboard() };
            write_backup_entries_while_open(&backup.entries);
            return Err(code);
        }

        write_history_exclusion_markers_while_open();

        // CloseClipboard can synthesize text formats and advance the sequence itself.
        // Keep the owner alive, then verify our token and text under a new lock before
        // recording the stable sequence; never adopt another application's copy.
        drop(_guard);
        let mut transaction = ClipboardTransaction {
            owner,
            backup,
            marker_format,
            marker,
            translated: translated.to_owned(),
            lease_seq: None,
        };
        transaction.establish_lease()?;
        Ok(transaction)
    }

    fn read_format_bytes_while_open(fmt: u32) -> Option<Vec<u8>> {
        if fmt == 0 {
            return None;
        }
        let handle = unsafe { GetClipboardData(fmt) }.ok()?;
        if handle.is_invalid() {
            return None;
        }
        let hglobal = HGLOBAL(handle.0);
        let size = unsafe { GlobalSize(hglobal) };
        if size == 0 || size > 2 * 1024 * 1024 {
            return None;
        }
        let ptr = unsafe { GlobalLock(hglobal) };
        if ptr.is_null() {
            return None;
        }
        let mut bytes = vec![0u8; size];
        unsafe {
            ptr::copy_nonoverlapping(ptr.cast::<u8>(), bytes.as_mut_ptr(), size);
            let _ = GlobalUnlock(hglobal);
        }
        Some(bytes)
    }

    fn is_empty_selection_clipboard_while_open() -> bool {
        for format_name in [
            "vscode-editor-data\0",
            "Chromium Web Custom MIME Data Format\0",
        ] {
            let wide: Vec<u16> = format_name.encode_utf16().collect();
            let fmt = unsafe { RegisterClipboardFormatW(PCWSTR(wide.as_ptr())) };
            if let Some(bytes) = read_format_bytes_while_open(fmt) {
                if bytes_indicate_empty_selection_copy(&bytes) {
                    return true;
                }
            }
        }
        false
    }

    fn read_unicode_text_while_open() -> Option<String> {
        let handle = unsafe { GetClipboardData(CF_UNICODETEXT_ID) }.ok()?;
        if handle.is_invalid() {
            return None;
        }
        let hglobal = HGLOBAL(handle.0);
        let size_bytes = unsafe { GlobalSize(hglobal) };
        if size_bytes < 2 {
            return None;
        }
        let ptr = unsafe { GlobalLock(hglobal) }.cast::<u16>();
        if ptr.is_null() {
            return None;
        }
        let max_u16 = size_bytes / 2;
        let mut len = 0usize;
        unsafe {
            while len < max_u16 && *ptr.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            let text = String::from_utf16_lossy(slice);
            let _ = GlobalUnlock(hglobal);
            Some(text)
        }
    }

    fn check_foreground_target_safe(
        automation: &IUIAutomation,
        expected_hwnd: isize,
        expected_pid: u32,
    ) -> Result<Option<IUIAutomationElement>, &'static str> {
        let fg_hwnd = unsafe { GetForegroundWindow() };
        if fg_hwnd.0 as isize != expected_hwnd {
            return Err("focus-changed");
        }
        let mut fg_pid = 0u32;
        let _ = unsafe { GetWindowThreadProcessId(fg_hwnd, Some(&mut fg_pid)) };
        if fg_pid != expected_pid {
            return Err("focus-changed");
        }
        if let Ok(focused) = unsafe { automation.GetFocusedElement() } {
            if unsafe { focused.CurrentProcessId() }.ok().map(|p| p as u32) == Some(expected_pid) {
                if unsafe { focused.CurrentIsPassword() }.is_ok_and(|b| b.as_bool()) {
                    return Err("read-only");
                }
                return Ok(Some(focused));
            }
        }
        Ok(None)
    }

    fn try_capture_clipboard_selection(
        automation: &IUIAutomation,
        fg_hwnd: isize,
        fg_pid: u32,
    ) -> Result<String, &'static str> {
        wait_and_release_modifiers();
        let _ = check_foreground_target_safe(automation, fg_hwnd, fg_pid)?;
        let owner = ClipboardOwnerWindow::create()?;

        let (backup, baseline_seq) = {
            let _guard = open_clipboard_with_retry(&owner)?;
            let backup = capture_open_clipboard_backup()?;
            let seq = unsafe { GetClipboardSequenceNumber() };
            (backup, seq)
        };

        let mut copied = false;

        // Try Ctrl+Insert first (safer for terminal-like hosts), then fall back to Ctrl+C.
        if send_ctrl_combo(VK_INSERT.0, true) {
            for _ in 0..16 {
                thread::sleep(Duration::from_millis(5));
                if unsafe { GetClipboardSequenceNumber() } != baseline_seq {
                    copied = true;
                    break;
                }
            }
        }

        if !copied {
            let _ = check_foreground_target_safe(automation, fg_hwnd, fg_pid)?;
            let retry_seq = unsafe { GetClipboardSequenceNumber() };
            if retry_seq != baseline_seq {
                copied = true;
            } else if send_ctrl_combo(b'C' as u16, false) {
                for _ in 0..32 {
                    thread::sleep(Duration::from_millis(5));
                    if unsafe { GetClipboardSequenceNumber() } != retry_seq {
                        copied = true;
                        break;
                    }
                }
            }
        }

        if !copied {
            // Clipboard was never touched when target had no selection.
            return Err("empty");
        }

        thread::sleep(Duration::from_millis(10));

        let (is_empty_line_copy, raw_text) = {
            let _guard = open_clipboard_with_retry(&owner)?;
            let empty_line = is_empty_selection_clipboard_while_open();
            let text = if empty_line {
                None
            } else {
                read_unicode_text_while_open()
            };
            if unsafe { EmptyClipboard() }.is_ok() {
                write_backup_entries_while_open(&backup.entries);
            }
            (empty_line, text)
        };

        if is_empty_line_copy {
            return Err("empty");
        }
        let cleaned = clean_selected_text(&raw_text.unwrap_or_default());
        if cleaned.trim().is_empty() {
            return Err("empty");
        }
        Ok(cleaned)
    }

    pub fn capture() -> EditableSelectionCaptureResult {
        let fail = |code: &str| EditableSelectionCaptureResult {
            result: None,
            failure: Some(code.to_owned()),
        };

        let fg_hwnd = unsafe { GetForegroundWindow() };
        if fg_hwnd.0.is_null() {
            return fail("focus-unavailable");
        }
        let mut fg_pid = 0u32;
        let _ = unsafe { GetWindowThreadProcessId(fg_hwnd, Some(&mut fg_pid)) };
        if fg_pid == 0 {
            return fail("focus-unavailable");
        }
        if fg_pid == unsafe { GetCurrentProcessId() } {
            return fail("own-process");
        }

        if let Err(code) = check_target_not_elevated(fg_pid) {
            return fail(code);
        }

        let Ok(_apartment) = init_com() else {
            return fail("unreadable");
        };
        let Ok(automation) =
            (unsafe { CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER) })
        else {
            return fail("unreadable");
        };

        let program_name = query_program_name(fg_pid);
        let focused = unsafe { automation.GetFocusedElement() }
            .ok()
            .filter(|el| unsafe { el.CurrentProcessId() }.ok().map(|p| p as u32) == Some(fg_pid));

        let mut has_non_text_object_selection = false;

        if let Some(ref focused_el) = focused {
            if unsafe { focused_el.CurrentIsPassword() }.is_ok_and(|b| b.as_bool()) {
                return fail("read-only");
            }
            if unsafe { focused_el.CurrentIsEnabled() }.is_ok_and(|b| !b.as_bool()) {
                return fail("read-only");
            }

            // 1. UIA TextPattern::GetSelection across focused element and up to 10 ancestors
            match try_read_uia_selection(&automation, focused_el, fg_pid) {
                Ok(Some((selected_text, anchor))) => {
                    if selected_text.encode_utf16().count() > MAX_TEXT_LENGTH {
                        return fail("too-long");
                    }
                    let session_id = next_session_id();
                    let session = EditableSession {
                        session_id: session_id.clone(),
                        pid: fg_pid,
                        foreground_hwnd: fg_hwnd.0 as isize,
                        legacy_edit: None,
                    };
                    if let Ok(mut slot) = ACTIVE_SESSION.lock() {
                        *slot = Some(session);
                    }
                    return EditableSelectionCaptureResult {
                        result: Some(EditableSelectionCapture {
                            session_id,
                            text: selected_text,
                            anchor,
                            program_name,
                        }),
                        failure: None,
                    };
                }
                Ok(None) => {}
                Err(code) => return fail(code),
            }

            // 2. Legacy single-line Win32 Edit control (EM_GETSEL + fast EM_REPLACESEL target)
            if let Ok(raw_hwnd) = unsafe { focused_el.CurrentNativeWindowHandle() } {
                let edit_hwnd = HWND(raw_hwnd.0);
                if !edit_hwnd.0.is_null() && is_legacy_win32_edit(edit_hwnd) {
                    if is_win32_edit_readonly(edit_hwnd) {
                        return fail("read-only");
                    }
                    if let Ok(vp) = unsafe {
                        focused_el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    } {
                        if unsafe { vp.CurrentIsReadOnly() }.is_ok_and(|b| b.as_bool()) {
                            return fail("read-only");
                        }
                        if let Ok(full_bstr) = unsafe { vp.CurrentValue() } {
                            let full_value = full_bstr.to_string();
                            let units: Vec<u16> = full_value.encode_utf16().collect();
                            let mut start = 0u32;
                            let mut end = 0u32;
                            let _ = unsafe {
                                SendMessageW(
                                    edit_hwnd,
                                    EM_GETSEL,
                                    Some(WPARAM(&mut start as *mut u32 as usize)),
                                    Some(LPARAM(&mut end as *mut u32 as isize)),
                                )
                            };
                            let start_idx = (start as usize).min(units.len());
                            let end_idx = (end as usize).min(units.len());
                            if start_idx == end_idx {
                                return fail("empty");
                            }
                            let selected_text = String::from_utf16_lossy(&units[start_idx..end_idx]);
                            if selected_text.trim().is_empty() {
                                return fail("empty");
                            }
                            if selected_text.encode_utf16().count() > MAX_TEXT_LENGTH {
                                return fail("too-long");
                            }
                            let anchor = small_element_anchor(focused_el);
                            let runtime_id = read_runtime_id(focused_el).unwrap_or_default();
                            let session_id = next_session_id();
                            let session = EditableSession {
                                session_id: session_id.clone(),
                                pid: fg_pid,
                                foreground_hwnd: fg_hwnd.0 as isize,
                                legacy_edit: Some(LegacyEditTarget {
                                    hwnd: edit_hwnd.0 as isize,
                                    runtime_id,
                                    value_snapshot: full_value,
                                    range: (start_idx, end_idx),
                                }),
                            };
                            if let Ok(mut slot) = ACTIVE_SESSION.lock() {
                                *slot = Some(session);
                            }
                            return EditableSelectionCaptureResult {
                                result: Some(EditableSelectionCapture {
                                    session_id,
                                    text: selected_text,
                                    anchor,
                                    program_name,
                                }),
                                failure: None,
                            };
                        }
                    }
                }
            }

            // 3. UIA LegacyIAccessible bridge (also detects non-text object selections like Explorer items)
            if let Ok(legacy_pattern) = unsafe {
                focused_el.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                    UIA_LegacyIAccessiblePatternId,
                )
            } {
                if let Ok(acc) = unsafe { legacy_pattern.GetIAccessible() } {
                    match read_accessible_selection(&acc) {
                        AccessibleQueryOutcome::Text(selected_text) => {
                            if selected_text.encode_utf16().count() > MAX_TEXT_LENGTH {
                                return fail("too-long");
                            }
                            let anchor = small_element_anchor(focused_el);
                            let session_id = next_session_id();
                            let session = EditableSession {
                                session_id: session_id.clone(),
                                pid: fg_pid,
                                foreground_hwnd: fg_hwnd.0 as isize,
                                legacy_edit: None,
                            };
                            if let Ok(mut slot) = ACTIVE_SESSION.lock() {
                                *slot = Some(session);
                            }
                            return EditableSelectionCaptureResult {
                                result: Some(EditableSelectionCapture {
                                    session_id,
                                    text: selected_text,
                                    anchor,
                                    program_name,
                                }),
                                failure: None,
                            };
                        }
                        AccessibleQueryOutcome::NonTextObject => {
                            has_non_text_object_selection = true;
                        }
                        AccessibleQueryOutcome::Unavailable => {}
                    }
                }
            }

            if let Ok(control_type) = unsafe { focused_el.CurrentControlType() } {
                if control_type == UIA_ListItemControlTypeId
                    || control_type == UIA_TreeItemControlTypeId
                    || control_type == UIA_DataItemControlTypeId
                {
                    has_non_text_object_selection = true;
                }
            }
        }

        // 4. Window-level MSAA AccessibleObjectFromWindow(OBJID_CLIENT)
        if !has_non_text_object_selection {
            let mut raw_acc: *mut c_void = ptr::null_mut();
            if unsafe {
                AccessibleObjectFromWindow(
                    fg_hwnd,
                    OBJID_CLIENT.0 as u32,
                    &IAccessible::IID,
                    &mut raw_acc,
                )
            }
            .is_ok()
                && !raw_acc.is_null()
            {
                let acc: IAccessible = unsafe { IAccessible::from_raw(raw_acc) };
                match read_accessible_selection(&acc) {
                    AccessibleQueryOutcome::Text(selected_text) => {
                        if selected_text.encode_utf16().count() > MAX_TEXT_LENGTH {
                            return fail("too-long");
                        }
                        let anchor = focused.as_ref().and_then(small_element_anchor);
                        let session_id = next_session_id();
                        let session = EditableSession {
                            session_id: session_id.clone(),
                            pid: fg_pid,
                            foreground_hwnd: fg_hwnd.0 as isize,
                            legacy_edit: None,
                        };
                        if let Ok(mut slot) = ACTIVE_SESSION.lock() {
                            *slot = Some(session);
                        }
                        return EditableSelectionCaptureResult {
                            result: Some(EditableSelectionCapture {
                                session_id,
                                text: selected_text,
                                anchor,
                                program_name,
                            }),
                            failure: None,
                        };
                    }
                    AccessibleQueryOutcome::NonTextObject => {
                        has_non_text_object_selection = true;
                    }
                    AccessibleQueryOutcome::Unavailable => {}
                }
            }
        }

        if has_non_text_object_selection {
            return fail("empty");
        }

        // 5. Universal clipboard copy fallback (Ctrl+Insert -> Ctrl+C)
        let selected_text =
            match try_capture_clipboard_selection(&automation, fg_hwnd.0 as isize, fg_pid) {
                Ok(txt) => txt,
                Err(code) => return fail(code),
            };

        if selected_text.encode_utf16().count() > MAX_TEXT_LENGTH {
            return fail("too-long");
        }

        let anchor = focused.as_ref().and_then(small_element_anchor);
        let session_id = next_session_id();
        let session = EditableSession {
            session_id: session_id.clone(),
            pid: fg_pid,
            foreground_hwnd: fg_hwnd.0 as isize,
            legacy_edit: None,
        };
        if let Ok(mut slot) = ACTIVE_SESSION.lock() {
            *slot = Some(session);
        }

        EditableSelectionCaptureResult {
            result: Some(EditableSelectionCapture {
                session_id,
                text: selected_text,
                anchor,
                program_name,
            }),
            failure: None,
        }
    }

    pub fn replace(session_id: &str, translated_text: &str) -> EditableSelectionReplaceResult {
        let reject = |code: &str| EditableSelectionReplaceResult {
            status: "rejected".to_owned(),
            failure: Some(code.to_owned()),
        };

        if session_id.is_empty() {
            return reject("session-invalid");
        }
        if translated_text.trim().is_empty() {
            return reject("empty");
        }

        let session = ACTIVE_SESSION.lock().ok().and_then(|mut slot| {
            if slot.as_ref().is_some_and(|s| s.session_id == session_id) {
                slot.take()
            } else {
                None
            }
        });
        let Some(session) = session else {
            return reject("session-invalid");
        };

        let Ok(_apartment) = init_com() else {
            return reject("unreadable");
        };
        let Ok(automation) =
            (unsafe { CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER) })
        else {
            return reject("unreadable");
        };

        let focused_before = match check_foreground_target_safe(
            &automation,
            session.foreground_hwnd,
            session.pid,
        ) {
            Ok(el) => el,
            Err(code) => return reject(code),
        };

        // Fast targeted write for legacy Win32 Edit via EM_REPLACESEL (wParam=1 preserves Undo).
        if let Some(ref edit_target) = session.legacy_edit {
            let Some(ref focused_el) = focused_before else {
                return reject("control-changed");
            };
            if !edit_target.runtime_id.is_empty()
                && read_runtime_id(focused_el).as_deref() != Some(edit_target.runtime_id.as_slice())
            {
                return reject("control-changed");
            }
            let current_val = unsafe {
                focused_el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            }
            .ok()
            .and_then(|vp| unsafe { vp.CurrentValue() }.ok())
            .map(|b| b.to_string());
            if current_val.as_deref() != Some(edit_target.value_snapshot.as_str()) {
                return reject("content-changed");
            }
            let hwnd = HWND(edit_target.hwnd as *mut c_void);
            let mut start = 0u32;
            let mut end = 0u32;
            let _ = unsafe {
                SendMessageW(
                    hwnd,
                    EM_GETSEL,
                    Some(WPARAM(&mut start as *mut u32 as usize)),
                    Some(LPARAM(&mut end as *mut u32 as isize)),
                )
            };
            if (start as usize, end as usize) != edit_target.range {
                return reject("selection-changed");
            }
            let mut utf16: Vec<u16> = translated_text.encode_utf16().collect();
            utf16.push(0);
            let _ = unsafe {
                SendMessageW(
                    hwnd,
                    EM_REPLACESEL,
                    Some(WPARAM(1)),
                    Some(LPARAM(utf16.as_ptr() as isize)),
                )
            };
            return EditableSelectionReplaceResult {
                status: "confirmed".to_owned(),
                failure: None,
            };
        }

        // Universal paste path: clear modifiers, tolerantly back up clipboard & write transient translation,
        // re-check foreground window + clipboard lease, inject Ctrl+V, and restore clipboard after consumption window.
        wait_and_release_modifiers();

        let clipboard = match backup_and_write_clipboard(translated_text) {
            Ok(transaction) => transaction,
            Err(code) => return reject(code),
        };

        if let Err(code) =
            check_foreground_target_safe(&automation, session.foreground_hwnd, session.pid)
        {
            return reject(code);
        }
        if !clipboard.is_unchanged() {
            return reject("clipboard-changed");
        }

        if !send_ctrl_combo(b'V' as u16, false) {
            return reject("write-failed");
        }

        thread::sleep(Duration::from_millis(PASTE_CONSUME_DELAY_MS));
        drop(clipboard);

        EditableSelectionReplaceResult {
            status: "confirmed".to_owned(),
            failure: None,
        }
    }

    pub fn release(session_id: &str) {
        if let Ok(mut slot) = ACTIVE_SESSION.lock() {
            if slot.as_ref().is_some_and(|s| s.session_id == session_id) {
                *slot = None;
            }
        }
    }

    #[cfg(test)]
    mod clipboard_tests {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../tests/native/accessibility/windows/editable-clipboard.rs"
        ));
    }
}

#[cfg(windows)]
pub use imp::{capture, release, replace};

#[cfg(not(windows))]
pub fn capture() -> EditableSelectionCaptureResult {
    EditableSelectionCaptureResult {
        result: None,
        failure: Some("unsupported-platform".to_owned()),
    }
}

#[cfg(not(windows))]
pub fn replace(_session_id: &str, _translated_text: &str) -> EditableSelectionReplaceResult {
    EditableSelectionReplaceResult {
        status: "rejected".to_owned(),
        failure: Some("unsupported-platform".to_owned()),
    }
}

#[cfg(not(windows))]
pub fn release(_session_id: &str) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_synthesized_ole_private_and_gdi_clipboard_formats_tolerantly() {
        assert!(is_skipped_clipboard_format(CF_TEXT_ID));
        assert!(is_skipped_clipboard_format(CF_BITMAP_ID));
        assert!(is_skipped_clipboard_format(CF_METAFILEPICT_ID));
        assert!(is_skipped_clipboard_format(CF_PRIVATEFIRST_ID));
        assert!(is_skipped_clipboard_format(0x0250));
        assert!(is_skipped_clipboard_format(CF_GDIOBJFIRST_ID));

        assert!(!is_skipped_clipboard_format(CF_UNICODETEXT_ID));
        assert!(!is_skipped_clipboard_format(CF_ENHMETAFILE_ID));
        assert!(!is_skipped_clipboard_format(8)); // CF_DIB
        assert!(!is_skipped_clipboard_format(15)); // CF_HDROP
        assert!(!is_skipped_clipboard_format(0xC042)); // Registered formats (HTML/RTF/etc.)
    }

    #[test]
    fn cleans_object_replacement_characters() {
        assert_eq!(clean_selected_text("Hello \u{fffc}world"), "Hello world");
        assert_eq!(clean_selected_text("Plain text"), "Plain text");
    }

    #[test]
    fn detects_monaco_empty_selection_metadata_in_utf8_and_utf16le() {
        let json_true = br#"{"version":1,"isFromEmptySelection":true,"multicursorText":null}"#;
        let json_false = br#"{"version":1,"isFromEmptySelection":false,"multicursorText":null}"#;
        assert!(bytes_indicate_empty_selection_copy(json_true));
        assert!(!bytes_indicate_empty_selection_copy(json_false));

        // Simulate Chromium Web Custom MIME Data Format Pickle (UTF-16LE embedded string)
        let mut pickle = vec![0x20, 0x00, 0x00, 0x00];
        for unit in "{\"version\":1,\"isFromEmptySelection\": true}".encode_utf16() {
            pickle.extend_from_slice(&unit.to_le_bytes());
        }
        assert!(bytes_indicate_empty_selection_copy(&pickle));
    }
}
