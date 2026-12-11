
#[cfg(test)]
mod tests {
    use crate::double_copy::*;

    const EDITOR: CopyStateRaw = CopyStateRaw { source: 7, sequence: 41 };

    fn press(detector: &mut DoubleCopyDetector, time: u32, sample: Option<CopyStateRaw>) -> Option<CopyStateRaw> {
        detector.copy_down(time, sample);
        detector.copy_up()
    }

    #[test]
    fn emits_first_baseline_on_second_release_within_interval() {
        let mut detector = DoubleCopyDetector::default();
        assert_eq!(press(&mut detector, 1_000, Some(EDITOR)), None);
        let second = CopyStateRaw { sequence: 42, ..EDITOR };
        assert_eq!(press(&mut detector, 1_300, Some(second)), Some(EDITOR));
        // The completed pair is consumed; a third press starts a new gesture.
        assert_eq!(press(&mut detector, 1_350, Some(second)), None);
    }

    #[test]
    fn rejects_slow_pairs_other_sources_and_interrupted_gestures() {
        let mut detector = DoubleCopyDetector::default();
        press(&mut detector, 0, Some(EDITOR));
        assert_eq!(press(&mut detector, 301, Some(EDITOR)), None);

        let other = CopyStateRaw { source: 9, sequence: 41 };
        assert_eq!(press(&mut detector, 400, Some(other)), None);

        press(&mut detector, 1_000, Some(EDITOR));
        detector.reset();
        assert_eq!(press(&mut detector, 1_100, Some(EDITOR)), None);

        press(&mut detector, 2_000, Some(EDITOR));
        assert_eq!(press(&mut detector, 2_100, None), None);
    }

    #[test]
    fn ignores_key_repeat_and_handles_tick_wraparound() {
        let mut detector = DoubleCopyDetector::default();
        detector.copy_down(10, Some(EDITOR));
        detector.copy_down(40, Some(EDITOR));
        detector.copy_down(70, Some(EDITOR));
        assert_eq!(detector.copy_up(), None);

        let mut detector = DoubleCopyDetector::default();
        press(&mut detector, u32::MAX - 50, Some(EDITOR));
        assert_eq!(press(&mut detector, 100, Some(EDITOR)), Some(EDITOR));
    }
}
