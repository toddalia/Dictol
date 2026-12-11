//! Passive double `Ctrl+C` detection.
//!
//! The gesture state machine runs on the low-level keyboard hook thread, so ordinary
//! typing never crosses into JavaScript. Only a completed double press emits the
//! clipboard baseline captured at the first press.

pub const DOUBLE_COPY_INTERVAL_MS: u32 = 300;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CopyStateRaw {
    pub source: isize,
    pub sequence: u32,
}

#[derive(Default)]
pub struct DoubleCopyDetector {
    copy_key_down: bool,
    first: Option<(CopyStateRaw, u32)>,
    completed: Option<CopyStateRaw>,
}

impl DoubleCopyDetector {
    pub fn reset(&mut self) {
        self.first = None;
        self.completed = None;
    }

    /// `sample` is present only for a clean copy chord whose source and clipboard
    /// sequence could be read at key-down time.
    pub fn copy_down(&mut self, time_ms: u32, sample: Option<CopyStateRaw>) {
        if self.copy_key_down {
            return;
        }
        self.copy_key_down = true;
        let Some(sample) = sample else {
            self.reset();
            return;
        };
        if let Some((first, first_time)) = self.first
            && first.source == sample.source
            && time_ms.wrapping_sub(first_time) <= DOUBLE_COPY_INTERVAL_MS
        {
            self.first = None;
            self.completed = Some(first);
            return;
        }
        self.first = Some((sample, time_ms));
        self.completed = None;
    }

    /// Returns the first press baseline when the second `C` key is released.
    pub fn copy_up(&mut self) -> Option<CopyStateRaw> {
        self.copy_key_down = false;
        self.completed.take()
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::cell::RefCell;
    use std::sync::Mutex;
    use std::sync::mpsc;
    use std::thread::{self, JoinHandle};

    use napi::{CleanupEnvHook, Env, Result, Status};
    use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_LCONTROL, VK_LWIN, VK_MENU, VK_RCONTROL, VK_RWIN,
        VK_SHIFT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetForegroundWindow, GetMessageW, HC_ACTION, KBDLLHOOKSTRUCT,
        LLKHF_INJECTED, MSG, PM_NOREMOVE, PeekMessageW, PostThreadMessageW, SetWindowsHookExW,
        UnhookWindowsHookEx, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN,
        WM_SYSKEYUP, WM_USER,
    };

    use crate::CopyState;

    pub type DoubleCopyListener =
        ThreadsafeFunction<CopyState, (), CopyState, Status, false, true>;

    const VK_C: u32 = 0x43;

    struct HookState {
        detector: DoubleCopyDetector,
        listener: DoubleCopyListener,
    }

    struct Monitor {
        thread_id: u32,
        handle: JoinHandle<()>,
    }

    thread_local! {
        static CLEANUP_HOOK: RefCell<Option<CleanupEnvHook<()>>> = const { RefCell::new(None) };
        static HOOK_STATE: RefCell<Option<HookState>> = const { RefCell::new(None) };
    }

    static MONITOR: Mutex<Option<Monitor>> = Mutex::new(None);

    fn is_pressed(key: u16) -> bool {
        (unsafe { GetAsyncKeyState(key as i32) } as u16 & 0x8000) != 0
    }

    pub fn read_copy_state() -> Option<CopyStateRaw> {
        let window: HWND = unsafe { GetForegroundWindow() };
        let sequence = unsafe { GetClipboardSequenceNumber() };
        if window.0.is_null() || sequence == 0 {
            return None;
        }
        Some(CopyStateRaw { source: window.0 as isize, sequence })
    }

    pub fn to_js(state: CopyStateRaw) -> CopyState {
        CopyState {
            source: state.source.to_string(),
            sequence: state.sequence as f64,
        }
    }

    fn handle_key(state: &mut HookState, message: u32, info: &KBDLLHOOKSTRUCT) {
        let vk = info.vkCode;
        if vk == VK_CONTROL.0 as u32 || vk == VK_LCONTROL.0 as u32 || vk == VK_RCONTROL.0 as u32 {
            return;
        }
        match message {
            WM_KEYDOWN | WM_SYSKEYDOWN if vk == VK_C => {
                // Modifier state belongs to the input events that precede this key.
                let clean_chord = is_pressed(VK_CONTROL.0)
                    && !is_pressed(VK_SHIFT.0)
                    && !is_pressed(VK_MENU.0)
                    && !is_pressed(VK_LWIN.0)
                    && !is_pressed(VK_RWIN.0);
                let sample = if clean_chord { read_copy_state() } else { None };
                state.detector.copy_down(info.time, sample);
            }
            WM_KEYDOWN | WM_SYSKEYDOWN => state.detector.reset(),
            WM_KEYUP | WM_SYSKEYUP if vk == VK_C => {
                if let Some(first) = state.detector.copy_up() {
                    state
                        .listener
                        .call(to_js(first), ThreadsafeFunctionCallMode::NonBlocking);
                }
            }
            _ => {}
        }
    }

    unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            let info = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
            // Dictol's own SendInput copy/paste is injected and must not form a gesture.
            if (info.flags.0 & LLKHF_INJECTED.0) == 0 {
                HOOK_STATE.with(|cell| {
                    if let Some(state) = cell.borrow_mut().as_mut() {
                        handle_key(state, wparam.0 as u32, info);
                    }
                });
            }
        }
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }

    fn run_hook_thread(listener: DoubleCopyListener, ready: mpsc::Sender<Option<u32>>) {
        let mut msg = MSG::default();
        // Create this thread's message queue before stop can post WM_QUIT to it.
        unsafe {
            let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
        }
        HOOK_STATE.with(|cell| {
            *cell.borrow_mut() = Some(HookState {
                detector: DoubleCopyDetector::default(),
                listener,
            })
        });
        let hook = match unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), None, 0) } {
            Ok(hook) => hook,
            Err(_) => {
                HOOK_STATE.with(|cell| cell.borrow_mut().take());
                let _ = ready.send(None);
                return;
            }
        };
        let _ = ready.send(Some(unsafe { GetCurrentThreadId() }));

        while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {}

        unsafe {
            let _ = UnhookWindowsHookEx(hook);
        }
        HOOK_STATE.with(|cell| cell.borrow_mut().take());
    }

    fn stop_locked(monitor: &mut Option<Monitor>) {
        if let Some(Monitor { thread_id, handle }) = monitor.take() {
            unsafe {
                let _ = PostThreadMessageW(thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
            }
            let _ = handle.join();
        }
    }

    fn start_monitor(listener: DoubleCopyListener) -> bool {
        let mut monitor = MONITOR.lock().unwrap_or_else(|error| error.into_inner());
        stop_locked(&mut monitor);
        let (ready_tx, ready_rx) = mpsc::channel();
        let Ok(handle) = thread::Builder::new()
            .name("dictol-double-copy".into())
            .spawn(move || run_hook_thread(listener, ready_tx))
        else {
            return false;
        };
        match ready_rx.recv() {
            Ok(Some(thread_id)) => {
                *monitor = Some(Monitor { thread_id, handle });
                true
            }
            _ => {
                let _ = handle.join();
                false
            }
        }
    }

    fn stop_monitor() {
        let mut monitor = MONITOR.lock().unwrap_or_else(|error| error.into_inner());
        stop_locked(&mut monitor);
    }

    pub fn start(env: Env, listener: DoubleCopyListener) -> Result<bool> {
        stop(env)?;
        let cleanup = env.add_env_cleanup_hook((), |_| stop_monitor())?;
        if !start_monitor(listener) {
            env.remove_env_cleanup_hook(cleanup)?;
            return Ok(false);
        }
        CLEANUP_HOOK.with(|cell| *cell.borrow_mut() = Some(cleanup));
        Ok(true)
    }

    pub fn stop(env: Env) -> Result<()> {
        stop_monitor();
        if let Some(cleanup) = CLEANUP_HOOK.with(|cell| cell.borrow_mut().take()) {
            env.remove_env_cleanup_hook(cleanup)?;
        }
        Ok(())
    }

}

#[cfg(windows)]
pub use imp::*;
