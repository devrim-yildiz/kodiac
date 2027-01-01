//! Night mode: dialogue lift and dynamic range reduction as an FFmpeg audio filter chain.
//!
//! The chain never touches video. Values were chosen from `ebur128` measurements
//! on synthetic 5.1 material and checked for identical results on FFmpeg 4.4.2 and
//! 6.1.1; see `docs/aether-measurements/night-mode.md`. `acompressor` thresholds
//! and make-up gain are linear amplitudes in FFmpeg, so they are written with an
//! explicit `dB` suffix, which the option parser converts.
//!
//! Surround input is downmixed with `pan` by channel position index, which is the
//! same for 5.1 and 5.1(side): the centre is weighted above the fronts, surrounds
//! are reduced and the LFE is dropped. The downmix lowers the level, so the
//! surround variant uses a lower threshold and more make-up gain than stereo.

/// Build the night-mode filter chain for a source with the given channel count.
pub fn filter(channels: Option<u64>) -> String {
    let (downmix, threshold, makeup) = match channels {
        Some(6) => (
            "pan=stereo|c0=0.36*c0+0.56*c2+0.20*c4|c1=0.36*c1+0.56*c2+0.20*c5",
            -36,
            16,
        ),
        Some(8) => (
            "pan=stereo|c0=0.36*c0+0.56*c2+0.14*c4+0.14*c6|c1=0.36*c1+0.56*c2+0.14*c5+0.14*c7",
            -36,
            16,
        ),
        _ => ("aformat=channel_layouts=stereo", -30, 12),
    };
    format!(
        "{downmix},acompressor=threshold={threshold}dB:ratio=6:attack=8:release=250:makeup={makeup}dB:knee=8dB,alimiter=limit=-1.5dB:level=false"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surround_gets_a_centre_weighted_downmix_and_everything_gets_a_limiter() {
        let surround = filter(Some(6));
        assert!(surround.starts_with("pan=stereo|c0=0.36*c0+0.56*c2"));
        assert!(surround.contains("threshold=-36dB") && surround.contains("makeup=16dB"));
        assert!(filter(Some(8)).contains("c6") && filter(Some(8)).contains("c7"));
        for channels in [None, Some(1), Some(2), Some(3), Some(6), Some(8)] {
            let chain = filter(channels);
            assert!(
                chain.ends_with("alimiter=limit=-1.5dB:level=false"),
                "{chain}"
            );
            assert_eq!(chain.matches("acompressor=").count(), 1);
            // The LFE (index 3) is never mixed in and no option carries shell or path syntax.
            assert!(!chain.contains("c3") && !chain.contains('/') && !chain.contains(' '));
        }
        assert!(
            filter(Some(2))
                .starts_with("aformat=channel_layouts=stereo,acompressor=threshold=-30dB")
        );
    }
}
