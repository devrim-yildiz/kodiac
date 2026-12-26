//! OKLCH conversion, sRGB gamut mapping and WCAG contrast for artwork palettes.
//!
//! OKLab matrices follow Björn Ottosson's published definition. Contrast uses
//! WCAG 2 relative luminance and is always measured on the 8-bit sRGB value that
//! is actually sent to the client, not on the unrounded colour.

use serde::Serialize;

/// Minimum contrast ratio guaranteed between text/accent and background.
pub const MIN_CONTRAST: f64 = 7.0;

/// A colour in OKLCH: lightness 0..1, chroma, hue in degrees.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Oklch {
    /// Perceptual lightness, 0 to 1.
    pub l: f64,
    /// Chroma, 0 to roughly 0.4.
    pub c: f64,
    /// Hue angle in degrees, 0 to 360.
    pub h: f64,
}

fn to_linear(channel: u8) -> f64 {
    let v = f64::from(channel) / 255.0;
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}
fn to_gamma(linear: f64) -> f64 {
    if linear <= 0.003_130_8 {
        linear * 12.92
    } else {
        1.055 * linear.powf(1.0 / 2.4) - 0.055
    }
}

/// Convert 8-bit sRGB to OKLab `(L, a, b)`.
pub fn srgb_to_oklab(rgb: [u8; 3]) -> [f64; 3] {
    let [r, g, b] = rgb.map(to_linear);
    let l = (0.412_221_470_8 * r + 0.536_332_536_3 * g + 0.051_445_992_9 * b).cbrt();
    let m = (0.211_903_498_2 * r + 0.680_699_545_1 * g + 0.107_396_956_6 * b).cbrt();
    let s = (0.088_302_461_9 * r + 0.281_718_837_6 * g + 0.629_978_700_5 * b).cbrt();
    [
        0.210_454_255_3 * l + 0.793_617_785_0 * m - 0.004_072_046_8 * s,
        1.977_998_495_1 * l - 2.428_592_205_0 * m + 0.450_593_709_9 * s,
        0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766_0 * s,
    ]
}

fn oklab_to_linear(lab: [f64; 3]) -> [f64; 3] {
    let [l, a, b] = lab;
    let l_ = (l + 0.396_337_777_4 * a + 0.215_803_757_3 * b).powi(3);
    let m_ = (l - 0.105_561_345_8 * a - 0.063_854_172_8 * b).powi(3);
    let s_ = (l - 0.089_484_177_5 * a - 1.291_485_548_0 * b).powi(3);
    [
        4.076_741_662_1 * l_ - 3.307_711_591_3 * m_ + 0.230_969_929_2 * s_,
        -1.268_438_004_6 * l_ + 2.609_757_401_1 * m_ - 0.341_319_396_5 * s_,
        -0.004_196_086_3 * l_ - 0.703_418_614_7 * m_ + 1.707_614_701_0 * s_,
    ]
}

/// Convert OKLab to OKLCH.
pub fn to_oklch(lab: [f64; 3]) -> Oklch {
    let c = lab[1].hypot(lab[2]);
    let h = if c < 1e-4 {
        0.0
    } else {
        lab[2].atan2(lab[1]).to_degrees().rem_euclid(360.0)
    };
    Oklch { l: lab[0], c, h }
}

impl Oklch {
    fn lab(self) -> [f64; 3] {
        let h = self.h.to_radians();
        [self.l, self.c * h.cos(), self.c * h.sin()]
    }
    /// Reduce chroma until the colour fits sRGB, then return it with its 8-bit value.
    pub fn fit(self) -> (Self, [u8; 3]) {
        let in_gamut = |c: Oklch| {
            oklab_to_linear(c.lab())
                .iter()
                .all(|v| (-0.0005..=1.0005).contains(v))
        };
        let mut color = Self {
            l: self.l.clamp(0.0, 1.0),
            c: self.c.max(0.0),
            h: self.h,
        };
        if !in_gamut(color) {
            let (mut low, mut high) = (0.0, color.c);
            for _ in 0..24 {
                let mid = (low + high) / 2.0;
                if in_gamut(Self { c: mid, ..color }) {
                    low = mid;
                } else {
                    high = mid;
                }
            }
            color.c = low;
        }
        let rgb = oklab_to_linear(color.lab()).map(|v| {
            (to_gamma(v.clamp(0.0, 1.0)) * 255.0)
                .round()
                .clamp(0.0, 255.0) as u8
        });
        (color, rgb)
    }
}

/// WCAG 2 relative luminance of an 8-bit sRGB colour.
pub fn luminance(rgb: [u8; 3]) -> f64 {
    let [r, g, b] = rgb.map(to_linear);
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// WCAG 2 contrast ratio, 1 to 21.
pub fn contrast(a: [u8; 3], b: [u8; 3]) -> f64 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// `#rrggbb`.
pub fn hex(rgb: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2])
}

/// One palette colour as sent to clients.
#[derive(Clone, Debug, Serialize)]
pub struct Swatch {
    /// OKLCH coordinates after gamut mapping.
    pub oklch: Oklch,
    /// The same colour as 8-bit sRGB hex.
    pub hex: String,
}

/// Ambient background, accent and text colour derived from one image.
#[derive(Clone, Debug, Serialize)]
pub struct Palette {
    /// Dark ambient background in the image's dominant hue.
    pub background: Swatch,
    /// Lightened most-chromatic colour; readable on the background.
    pub accent: Swatch,
    /// Near-white text tinted towards the dominant hue.
    pub text: Swatch,
    /// Measured contrast of text on background.
    pub text_contrast: f64,
    /// Measured contrast of accent on background.
    pub accent_contrast: f64,
}

/// Derive a palette from RGB pixels (`rgb.len() == 3 * n`).
///
/// The background is clamped dark and the text and accent light, then lightness
/// is adjusted until both pairs measure at least [`MIN_CONTRAST`] on the rounded
/// sRGB values. Every image, including pure white or fully saturated ones,
/// therefore yields a compliant pair.
pub fn palette(rgb: &[u8]) -> Palette {
    let labs: Vec<[f64; 3]> = rgb
        .as_chunks::<3>()
        .0
        .iter()
        .map(|p| srgb_to_oklab(*p))
        .collect();
    let mean = |items: &[[f64; 3]]| {
        let n = items.len().max(1) as f64;
        let mut sum = [0.0; 3];
        for lab in items {
            for (total, value) in sum.iter_mut().zip(lab) {
                *total += value;
            }
        }
        sum.map(|v| v / n)
    };
    let dominant = to_oklch(mean(&labs));
    // The accent is the mean of the most chromatic tenth of the image.
    let mut by_chroma = labs.clone();
    by_chroma.sort_by(|a, b| b[1].hypot(b[2]).total_cmp(&a[1].hypot(a[2])));
    by_chroma.truncate((labs.len() / 10).max(1));
    let vivid = if labs.is_empty() {
        dominant
    } else {
        to_oklch(mean(&by_chroma))
    };
    let mut background = Oklch {
        l: (dominant.l * 0.42).clamp(0.14, 0.24),
        c: dominant.c.min(0.06),
        h: dominant.h,
    };
    let mut text = Oklch {
        l: 0.96,
        c: dominant.c.min(0.02),
        h: dominant.h,
    };
    let mut accent = Oklch {
        l: vivid.l.clamp(0.80, 0.90),
        c: vivid.c.clamp(0.0, 0.14),
        h: vivid.h,
    };
    for _ in 0..200 {
        let bg = background.fit().1;
        let text_ok = contrast(text.fit().1, bg) >= MIN_CONTRAST;
        let accent_ok = contrast(accent.fit().1, bg) >= MIN_CONTRAST;
        if text_ok && accent_ok {
            break;
        }
        if !text_ok && text.l < 1.0 {
            text.l = (text.l + 0.01).min(1.0);
        }
        if !accent_ok && accent.l < 1.0 {
            accent.l = (accent.l + 0.01).min(1.0);
        }
        if (!text_ok && text.l >= 1.0) || (!accent_ok && accent.l >= 1.0) {
            background.l = (background.l - 0.01).max(0.0);
        }
    }
    let swatch = |color: Oklch| {
        let (oklch, rgb) = color.fit();
        (
            Swatch {
                oklch: Oklch {
                    l: (oklch.l * 1000.0).round() / 1000.0,
                    c: (oklch.c * 1000.0).round() / 1000.0,
                    h: (oklch.h * 10.0).round() / 10.0,
                },
                hex: hex(rgb),
            },
            rgb,
        )
    };
    let (background, bg) = swatch(background);
    let (accent, ac) = swatch(accent);
    let (text, tx) = swatch(text);
    Palette {
        background,
        accent,
        text,
        text_contrast: (contrast(tx, bg) * 100.0).round() / 100.0,
        accent_contrast: (contrast(ac, bg) * 100.0).round() / 100.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oklab_reference_points_and_round_trip() {
        let white = srgb_to_oklab([255, 255, 255]);
        assert!((white[0] - 1.0).abs() < 1e-3 && white[1].abs() < 1e-3 && white[2].abs() < 1e-3);
        assert!(srgb_to_oklab([0, 0, 0])[0].abs() < 1e-6);
        // Published OKLCH of pure sRGB red: L 0.628, C 0.258, h 29.2.
        let red = to_oklch(srgb_to_oklab([255, 0, 0]));
        assert!(
            (red.l - 0.628).abs() < 2e-3
                && (red.c - 0.258).abs() < 2e-3
                && (red.h - 29.2).abs() < 0.3
        );
        for rgb in [[12, 200, 77], [255, 0, 255], [1, 2, 3], [250, 240, 10]] {
            assert_eq!(to_oklch(srgb_to_oklab(rgb)).fit().1, rgb);
        }
        assert!((contrast([255, 255, 255], [0, 0, 0]) - 21.0).abs() < 1e-9);
        assert!((contrast([119, 119, 119], [255, 255, 255]) - 4.48).abs() < 0.01);
    }

    #[test]
    fn out_of_gamut_chroma_is_reduced_not_clipped() {
        let (fitted, _) = Oklch {
            l: 0.9,
            c: 0.4,
            h: 264.0,
        }
        .fit();
        assert!(fitted.c < 0.4 && fitted.c > 0.0);
        assert_eq!(fitted.h, 264.0);
    }

    fn solid(rgb: [u8; 3]) -> Vec<u8> {
        rgb.repeat(64)
    }

    #[test]
    fn every_palette_reaches_seven_to_one() {
        let mut images = vec![
            solid([255, 255, 255]),
            solid([0, 0, 0]),
            solid([255, 0, 0]),
            solid([0, 255, 0]),
            solid([0, 0, 255]),
            solid([255, 255, 0]),
            solid([255, 0, 255]),
            solid([0, 255, 255]),
            solid([128, 128, 128]),
            // Half black, half saturated yellow.
            [solid([0, 0, 0]), solid([255, 240, 0])].concat(),
            Vec::new(),
        ];
        // A deterministic sweep through the RGB cube.
        for r in (0..=255).step_by(51) {
            for g in (0..=255).step_by(51) {
                for b in (0..=255).step_by(51) {
                    images.push(solid([r as u8, g as u8, b as u8]));
                }
            }
        }
        for image in &images {
            let palette = palette(image);
            assert!(palette.text_contrast >= MIN_CONTRAST, "{palette:?}");
            assert!(palette.accent_contrast >= MIN_CONTRAST, "{palette:?}");
            assert!(palette.background.oklch.l <= 0.24 + 1e-9);
            assert_eq!(palette.background.hex.len(), 7);
        }
        // The ambient colour keeps the image hue.
        let blue = palette(&solid([20, 40, 200]));
        assert!((blue.background.oklch.h - 264.0).abs() < 12.0, "{blue:?}");
        assert!(blue.background.oklch.c > 0.03);
    }
}
