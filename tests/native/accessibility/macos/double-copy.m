#import "../../../../native/accessibility/macos/src/double_copy.m"
#include <assert.h>
#include <stdio.h>

static const DictolCopyState EDITOR = {42, 100};
static const CGEventFlags CMD = kCGEventFlagMaskCommand;

static void down(DictolDoubleCopyDetector *detector, uint64_t ms, DictolCopyState state) {
    dictol_detector_on_key_down(detector, DICTOL_VK_ANSI_C, CMD, false,
                                ms * 1000000, true, state);
}

static bool up(DictolDoubleCopyDetector *detector, DictolCopyState *sample) {
    return dictol_detector_on_key_up(detector, DICTOL_VK_ANSI_C, sample);
}

static void test_pair_and_repeat(void) {
    DictolDoubleCopyDetector detector = {0};
    DictolCopyState result = {0};
    down(&detector, 1000, EDITOR);
    down(&detector, 1050, EDITOR); // Holding C cannot form a second press.
    assert(!up(&detector, &result));
    down(&detector, 1300, (DictolCopyState){42, 101});
    assert(up(&detector, &result));
    assert(result.source_pid == 42 && result.sequence == 100);
    assert(!up(&detector, &result));
    down(&detector, 1400, EDITOR); // A third copy starts the next pair.
    assert(!up(&detector, &result));
}

static void test_rejected_pairs(void) {
    DictolDoubleCopyDetector detector = {0};
    DictolCopyState result;
    down(&detector, 0, EDITOR);
    up(&detector, &result);
    down(&detector, 301, EDITOR);
    assert(!up(&detector, &result));
    down(&detector, 400, (DictolCopyState){99, 101});
    assert(!up(&detector, &result));
    down(&detector, 399, (DictolCopyState){99, 102}); // Backwards hardware time.
    assert(!up(&detector, &result));
}

static void test_interruptions(void) {
    const CGEventFlags extra_flags[] = {
        kCGEventFlagMaskShift, kCGEventFlagMaskControl,
        kCGEventFlagMaskAlternate, kCGEventFlagMaskSecondaryFn
    };
    DictolCopyState result;
    for (size_t i = 0; i < sizeof(extra_flags) / sizeof(extra_flags[0]); i++) {
        DictolDoubleCopyDetector detector = {0};
        down(&detector, 0, EDITOR);
        up(&detector, &result);
        dictol_detector_on_key_down(&detector, DICTOL_VK_ANSI_C, CMD | extra_flags[i],
                                    false, 100000000, true, EDITOR);
        assert(!up(&detector, &result));
    }
    for (int interruption = 0; interruption < 4; interruption++) {
        DictolDoubleCopyDetector detector = {0};
        down(&detector, 0, EDITOR);
        up(&detector, &result);
        if (interruption == 0) dictol_detector_on_mouse_down(&detector);
        if (interruption == 1) dictol_detector_on_flags_changed(&detector, CMD | kCGEventFlagMaskShift);
        if (interruption == 2) dictol_detector_on_key_down(&detector, 0, CMD, false, 1, false, EDITOR);
        if (interruption == 3) dictol_detector_reset_all(&detector);
        down(&detector, 100, EDITOR);
        assert(!up(&detector, &result));
    }
    DictolDoubleCopyDetector detector = {0};
    down(&detector, 0, EDITOR);
    up(&detector, &result);
    dictol_detector_on_flags_changed(&detector, 0); // Cmd may be released between copies.
    dictol_detector_on_flags_changed(&detector, CMD);
    down(&detector, 100, EDITOR);
    assert(up(&detector, &result));
}

static void count_callback(DictolCopyState sample, void *context) {
    (void)sample;
    (*(int *)context)++;
}

static void test_synthetic_events(void) {
    int callbacks = 0;
    DictolMonitorSession session = {0};
    atomic_init(&session.stopping, false);
    session.self_pid = getpid();
    session.callback = count_callback;
    session.callback_context = &callbacks;
    for (int synthetic = 0; synthetic < 2; synthetic++) {
        CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
        assert(source);
        CGEventSourceSetUserData(source, synthetic == 1 ? DICTOL_DOUBLE_COPY_SYNTHETIC_MARKER : 0);
        CGEventRef event = CGEventCreateKeyboardEvent(source, DICTOL_VK_ANSI_C, false);
        assert(event);
        session.detector.has_completed = true;
        session.detector.completed = EDITOR;
        // Test the marker independently of the event's own-process identifier.
        session.self_pid = synthetic == 0 ? getpid() : -1;
        assert(double_copy_tap_callback(NULL, kCGEventKeyUp, event, &session) == event);
        assert(callbacks == 0);
        CFRelease(event);
        CFRelease(source);
    }
}

int main(void) {
    @autoreleasepool {
        test_pair_and_repeat();
        test_rejected_pairs();
        test_interruptions();
        test_synthetic_events();
        puts("macOS double-copy detector: 4 tests passed");
    }
    return 0;
}
