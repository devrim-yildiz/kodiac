//! ThumbHash encoder for opaque images.
//!
//! ThumbHash (Evan Wallace, public domain reference implementation) stores a
//! low-frequency DCT of luminance and two chroma channels in about 20 bytes and
//! encodes the aspect ratio. Only the opaque variant is implemented because
//! artwork is decoded to RGB; the browser decoder in `web/src/aether/thumbhash.ts`
//! mirrors this layout.

use std::f64::consts::PI;

fn encode_channel(
    channel: &[f64],
    w: usize,
    h: usize,
    nx: usize,
    ny: usize,
) -> (f64, Vec<f64>, f64) {
    let (mut dc, mut ac, mut scale) = (0.0, Vec::new(), 0.0f64);
    let mut fx = vec![0.0; w];
    for cy in 0..ny {
        let mut cx = 0;
        while cx * ny < nx * (ny - cy) {
            for (x, value) in fx.iter_mut().enumerate() {
                *value = (PI / w as f64 * cx as f64 * (x as f64 + 0.5)).cos();
            }
            let mut f = 0.0;
            for y in 0..h {
                let fy = (PI / h as f64 * cy as f64 * (y as f64 + 0.5)).cos();
                for x in 0..w {
                    f += channel[x + y * w] * fx[x] * fy;
                }
            }
            f /= (w * h) as f64;
            if cx > 0 || cy > 0 {
                ac.push(f);
                scale = scale.max(f.abs());
            } else {
                dc = f;
            }
            cx += 1;
        }
    }
    if scale > 0.0 {
        for value in &mut ac {
            *value = 0.5 + 0.5 / scale * *value;
        }
    }
    (dc, ac, scale)
}

/// Encode an opaque RGB image (`rgb.len() == 3 * w * h`, each side 1..=100).
pub fn encode(w: usize, h: usize, rgb: &[u8]) -> Option<Vec<u8>> {
    if w == 0 || h == 0 || w > 100 || h > 100 || rgb.len() != w * h * 3 {
        return None;
    }
    let longest = w.max(h) as f64;
    let lx = ((7.0 * w as f64 / longest).round() as usize).max(1);
    let ly = ((7.0 * h as f64 / longest).round() as usize).max(1);
    let (mut l, mut p, mut q) = (
        Vec::with_capacity(w * h),
        Vec::with_capacity(w * h),
        Vec::with_capacity(w * h),
    );
    for pixel in rgb.as_chunks::<3>().0 {
        let (r, g, b) = (
            f64::from(pixel[0]) / 255.0,
            f64::from(pixel[1]) / 255.0,
            f64::from(pixel[2]) / 255.0,
        );
        l.push((r + g + b) / 3.0);
        p.push((r + g) / 2.0 - b);
        q.push(r - g);
    }
    let (l_dc, l_ac, l_scale) = encode_channel(&l, w, h, lx.max(3), ly.max(3));
    let (p_dc, p_ac, p_scale) = encode_channel(&p, w, h, 3, 3);
    let (q_dc, q_ac, q_scale) = encode_channel(&q, w, h, 3, 3);
    let landscape = w > h;
    let header24 = (63.0 * l_dc).round() as u32
        | (((31.5 + 31.5 * p_dc).round() as u32) << 6)
        | (((31.5 + 31.5 * q_dc).round() as u32) << 12)
        | (((31.0 * l_scale).round() as u32) << 18);
    let header16 = (if landscape { ly } else { lx }) as u32
        | (((63.0 * p_scale).round() as u32) << 3)
        | (((63.0 * q_scale).round() as u32) << 9)
        | (u32::from(landscape) << 15);
    let count = l_ac.len() + p_ac.len() + q_ac.len();
    let mut hash = vec![0u8; 5 + count.div_ceil(2)];
    hash[0] = (header24 & 255) as u8;
    hash[1] = ((header24 >> 8) & 255) as u8;
    hash[2] = (header24 >> 16) as u8;
    hash[3] = (header16 & 255) as u8;
    hash[4] = (header16 >> 8) as u8;
    for (index, value) in l_ac.iter().chain(&p_ac).chain(&q_ac).enumerate() {
        hash[5 + (index >> 1)] |= ((15.0 * value).round() as u8) << ((index & 1) << 2);
    }
    Some(hash)
}

/// Average colour stored in a hash, as 8-bit sRGB.
pub fn average(hash: &[u8]) -> Option<[u8; 3]> {
    if hash.len() < 5 || hash[2] & 0x80 != 0 {
        return None;
    }
    let header = u32::from(hash[0]) | (u32::from(hash[1]) << 8) | (u32::from(hash[2]) << 16);
    let l = f64::from(header & 63) / 63.0;
    let p = f64::from((header >> 6) & 63) / 31.5 - 1.0;
    let q = f64::from((header >> 12) & 63) / 31.5 - 1.0;
    let b = l - 2.0 / 3.0 * p;
    let r = (3.0 * l - b + q) / 2.0;
    let g = r - q;
    Some([r, g, b].map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8))
}

/// Approximate width/height ratio stored in a hash.
pub fn aspect(hash: &[u8]) -> Option<f64> {
    if hash.len() < 5 {
        return None;
    }
    let landscape = hash[4] & 0x80 != 0;
    let stored = f64::from(hash[3] & 7);
    let (lx, ly) = if landscape {
        (7.0, stored)
    } else {
        (stored, 7.0)
    };
    (ly > 0.0).then_some(lx / ly)
}

/// Lower-case hex spelling used in the database and API.
pub fn to_hex(hash: &[u8]) -> String {
    hash.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solid_color_average_and_aspect_survive() {
        let poster = [200u8, 80, 40].repeat(20 * 30);
        let hash = encode(20, 30, &poster).unwrap();
        let average = average(&hash).unwrap();
        for (got, want) in average.iter().zip([200i32, 80, 40]) {
            assert!((i32::from(*got) - want).abs() <= 10, "{average:?}");
        }
        assert!((aspect(&hash).unwrap() - 5.0 / 7.0).abs() < 0.02);
        assert!(hash.len() <= 25);
        let wide = encode(32, 18, &[10u8, 20, 30].repeat(32 * 18)).unwrap();
        assert!((aspect(&wide).unwrap() - 7.0 / 4.0).abs() < 0.01);
        assert_eq!(to_hex(&[0, 255, 16]), "00ff10");
    }

    #[test]
    fn gradient_changes_the_hash_and_bad_input_is_rejected() {
        let mut gradient = Vec::new();
        for y in 0..24 {
            for _ in 0..16 {
                gradient.extend_from_slice(&[(y * 10) as u8, 30, 200 - (y * 8) as u8]);
            }
        }
        let a = encode(16, 24, &gradient).unwrap();
        let b = encode(16, 24, &[120u8, 30, 110].repeat(16 * 24)).unwrap();
        assert_ne!(a[5..], b[5..]);
        assert!(encode(0, 4, &[]).is_none());
        assert!(encode(101, 1, &[0; 303]).is_none());
        assert!(encode(2, 2, &[0; 5]).is_none());
        assert!(average(&[0, 0, 0x80, 0, 0]).is_none());
    }
}
