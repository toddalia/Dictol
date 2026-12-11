#import <ApplicationServices/ApplicationServices.h>
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#include <dispatch/dispatch.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <unistd.h>

#import "double_copy.h"

static const uint64_t DICTOL_DOUBLE_COPY_INTERVAL_NS = 300000000ULL;
static const int64_t DICTOL_DOUBLE_COPY_SYNTHETIC_MARKER = 0x444943544F4CLL;
static const CGKeyCode DICTOL_VK_ANSI_C = 0x08;

static const CGEventFlags DICTOL_DISALLOWED_MODIFIERS =
    kCGEventFlagMaskControl | kCGEventFlagMaskAlternate |
    kCGEventFlagMaskShift | kCGEventFlagMaskSecondaryFn;

static const CGEventFlags DICTOL_COPY_MODIFIER_MASK =
    kCGEventFlagMaskCommand | DICTOL_DISALLOWED_MODIFIERS;

typedef struct {
    bool copy_key_down;
    bool has_first;
    DictolCopyState first;
    uint64_t first_timestamp_ns;
    bool has_completed;
    DictolCopyState completed;
} DictolDoubleCopyDetector;

static void dictol_detector_reset_gesture(DictolDoubleCopyDetector *detector) {
    detector->has_first = false;
    detector->has_completed = false;
}

static void dictol_detector_reset_all(DictolDoubleCopyDetector *detector) {
    detector->copy_key_down = false;
    detector->has_first = false;
    detector->has_completed = false;
}

static void dictol_detector_on_mouse_down(DictolDoubleCopyDetector *detector) {
    dictol_detector_reset_gesture(detector);
}

static void dictol_detector_on_flags_changed(DictolDoubleCopyDetector *detector,
                                             CGEventFlags flags) {
    if ((flags & DICTOL_DISALLOWED_MODIFIERS) != 0) {
        dictol_detector_reset_gesture(detector);
    }
}

static void dictol_detector_on_key_down(DictolDoubleCopyDetector *detector,
                                        CGKeyCode key_code,
                                        CGEventFlags flags,
                                        bool is_autorepeat,
                                        uint64_t timestamp_ns,
                                        bool has_copy_state,
                                        DictolCopyState current_state) {
    if (key_code != DICTOL_VK_ANSI_C) {
        dictol_detector_reset_gesture(detector);
        return;
    }
    if (is_autorepeat || detector->copy_key_down) {
        return;
    }
    detector->copy_key_down = true;

    if ((flags & DICTOL_COPY_MODIFIER_MASK) != kCGEventFlagMaskCommand ||
        !has_copy_state || current_state.source_pid <= 0 || current_state.sequence < 0) {
        dictol_detector_reset_gesture(detector);
        return;
    }

    if (detector->has_first &&
        detector->first.source_pid == current_state.source_pid &&
        timestamp_ns >= detector->first_timestamp_ns &&
        (timestamp_ns - detector->first_timestamp_ns) <= DICTOL_DOUBLE_COPY_INTERVAL_NS) {
        detector->completed = detector->first;
        detector->has_completed = true;
        detector->has_first = false;
        return;
    }

    detector->first = current_state;
    detector->first_timestamp_ns = timestamp_ns;
    detector->has_first = true;
    detector->has_completed = false;
}

static bool dictol_detector_on_key_up(DictolDoubleCopyDetector *detector,
                                      CGKeyCode key_code,
                                      DictolCopyState *out_sample) {
    if (key_code != DICTOL_VK_ANSI_C) {
        return false;
    }
    detector->copy_key_down = false;
    if (!detector->has_completed) {
        return false;
    }
    *out_sample = detector->completed;
    detector->has_completed = false;
    return true;
}

// Electron's main thread runs the AppKit run loop, which keeps frontmostApplication current.
static bool read_current_copy_state(DictolCopyState *out_state) {
    if (!out_state) return false;
    @autoreleasepool {
        pid_t pid = [NSWorkspace sharedWorkspace].frontmostApplication.processIdentifier;
        NSInteger change_count = [NSPasteboard generalPasteboard].changeCount;
        if (pid <= 0 || change_count < 0) {
            return false;
        }
        out_state->source_pid = (int32_t)pid;
        out_state->sequence = (int64_t)change_count;
        return true;
    }
}

bool dictol_mac_get_copy_state(DictolCopyState *out_state) {
    return read_current_copy_state(out_state);
}

typedef struct {
    pthread_t thread;
    CFRunLoopRef run_loop;
    CFMachPortRef event_tap;
    dispatch_semaphore_t ready_semaphore;
    atomic_bool stopping;
    bool started_ok;
    pid_t self_pid;
    DictolDoubleCopyCallback callback;
    void *callback_context;
    DictolDoubleCopyDetector detector;
} DictolMonitorSession;

static pthread_mutex_t g_monitor_mutex = PTHREAD_MUTEX_INITIALIZER;
static DictolMonitorSession *g_active_session = NULL;

static CGEventRef double_copy_tap_callback(CGEventTapProxy proxy,
                                           CGEventType type,
                                           CGEventRef event,
                                           void *user_info) {
    (void)proxy;
    DictolMonitorSession *session = (DictolMonitorSession *)user_info;
    if (!session || atomic_load_explicit(&session->stopping, memory_order_relaxed)) {
        return event;
    }

    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
        if (session->event_tap) {
            CGEventTapEnable(session->event_tap, true);
        }
        dictol_detector_reset_all(&session->detector);
        return event;
    }

    if (type == kCGEventLeftMouseDown ||
        type == kCGEventRightMouseDown ||
        type == kCGEventOtherMouseDown) {
        dictol_detector_on_mouse_down(&session->detector);
        return event;
    }

    int64_t source_pid = CGEventGetIntegerValueField(event, kCGEventSourceUnixProcessID);
    int64_t user_data = CGEventGetIntegerValueField(event, kCGEventSourceUserData);
    if (source_pid == (int64_t)session->self_pid ||
        user_data == DICTOL_DOUBLE_COPY_SYNTHETIC_MARKER) {
        return event;
    }

    CGEventFlags flags = CGEventGetFlags(event);
    if (type == kCGEventFlagsChanged) {
        dictol_detector_on_flags_changed(&session->detector, flags);
        return event;
    }

    CGKeyCode key_code = (CGKeyCode)CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
    if (type == kCGEventKeyDown) {
        bool is_autorepeat = CGEventGetIntegerValueField(event, kCGKeyboardEventAutorepeat) != 0;
        DictolCopyState current_state = {0, -1};
        bool has_state = false;
        if (key_code == DICTOL_VK_ANSI_C &&
            !is_autorepeat &&
            !session->detector.copy_key_down &&
            (flags & DICTOL_COPY_MODIFIER_MASK) == kCGEventFlagMaskCommand) {
            has_state = read_current_copy_state(&current_state);
        }
        dictol_detector_on_key_down(&session->detector,
                                    key_code,
                                    flags,
                                    is_autorepeat,
                                    CGEventGetTimestamp(event),
                                    has_state,
                                    current_state);
        return event;
    }

    if (type == kCGEventKeyUp) {
        DictolCopyState completed = {0, -1};
        if (dictol_detector_on_key_up(&session->detector, key_code, &completed) &&
            session->callback) {
            session->callback(completed, session->callback_context);
        }
    }

    return event;
}

static void *double_copy_thread_main(void *arg) {
    DictolMonitorSession *session = (DictolMonitorSession *)arg;
    @autoreleasepool {
        CFRunLoopRef rl = CFRunLoopGetCurrent();
        CFRetain(rl);

        CGEventMask mask =
            CGEventMaskBit(kCGEventKeyDown) |
            CGEventMaskBit(kCGEventKeyUp) |
            CGEventMaskBit(kCGEventFlagsChanged) |
            CGEventMaskBit(kCGEventLeftMouseDown) |
            CGEventMaskBit(kCGEventRightMouseDown) |
            CGEventMaskBit(kCGEventOtherMouseDown);

        CFMachPortRef tap = CGEventTapCreate(kCGSessionEventTap,
                                             kCGTailAppendEventTap,
                                             kCGEventTapOptionListenOnly,
                                             mask,
                                             double_copy_tap_callback,
                                             session);
        if (!tap) {
            session->started_ok = false;
            CFRelease(rl);
            dispatch_semaphore_signal(session->ready_semaphore);
            return NULL;
        }

        CFRunLoopSourceRef source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0);
        if (!source) {
            CFMachPortInvalidate(tap);
            CFRelease(tap);
            session->started_ok = false;
            CFRelease(rl);
            dispatch_semaphore_signal(session->ready_semaphore);
            return NULL;
        }

        session->run_loop = rl;
        session->event_tap = tap;
        session->started_ok = true;

        CFRunLoopAddSource(rl, source, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, true);
        dispatch_semaphore_signal(session->ready_semaphore);

        CFRunLoopRun();

        CGEventTapEnable(tap, false);
        CFRunLoopRemoveSource(rl, source, kCFRunLoopCommonModes);
        CFMachPortInvalidate(tap);
        CFRelease(source);
        CFRelease(tap);
        session->event_tap = NULL;
    }
    return NULL;
}

static void stop_session_locked(void) {
    DictolMonitorSession *session = g_active_session;
    if (!session) return;
    g_active_session = NULL;

    atomic_store_explicit(&session->stopping, true, memory_order_release);
    if (session->run_loop) {
        CFRunLoopPerformBlock(session->run_loop, kCFRunLoopCommonModes, ^{
            CFRunLoopStop(CFRunLoopGetCurrent());
        });
        CFRunLoopWakeUp(session->run_loop);
    }
    pthread_join(session->thread, NULL);
    if (session->run_loop) {
        CFRelease(session->run_loop);
        session->run_loop = NULL;
    }
    session->ready_semaphore = nil;
    free(session);
}

bool dictol_mac_start_double_copy_monitor(DictolDoubleCopyCallback callback, void *context) {
    if (!callback) return false;

    pthread_mutex_lock(&g_monitor_mutex);
    stop_session_locked();

    DictolMonitorSession *session = (DictolMonitorSession *)calloc(1, sizeof(DictolMonitorSession));
    if (!session) {
        pthread_mutex_unlock(&g_monitor_mutex);
        return false;
    }
    session->ready_semaphore = dispatch_semaphore_create(0);
    atomic_init(&session->stopping, false);
    session->self_pid = getpid();
    session->callback = callback;
    session->callback_context = context;
    dictol_detector_reset_all(&session->detector);

    int create_rc = pthread_create(&session->thread, NULL, double_copy_thread_main, session);
    if (create_rc != 0) {
        session->ready_semaphore = nil;
        free(session);
        pthread_mutex_unlock(&g_monitor_mutex);
        return false;
    }

    dispatch_semaphore_wait(session->ready_semaphore, DISPATCH_TIME_FOREVER);
    if (!session->started_ok) {
        pthread_join(session->thread, NULL);
        session->ready_semaphore = nil;
        free(session);
        pthread_mutex_unlock(&g_monitor_mutex);
        return false;
    }

    g_active_session = session;
    pthread_mutex_unlock(&g_monitor_mutex);
    return true;
}

void dictol_mac_stop_double_copy_monitor(void) {
    pthread_mutex_lock(&g_monitor_mutex);
    stop_session_locked();
    pthread_mutex_unlock(&g_monitor_mutex);
}
