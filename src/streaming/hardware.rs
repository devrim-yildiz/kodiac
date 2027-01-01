//! Runtime FFmpeg capability discovery; actual device/driver initialization is validated
//! against the requested media before committing an HTTP response.
use crate::AppState;
use std::{collections::BTreeMap, process::Stdio, time::Duration};
use tokio::process::Command;

/// Effective output limits for one transcode: the server setting, optionally lowered by a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quality {
    /// Output height cap; `None` keeps the source size.
    pub max_height: Option<u32>,
    /// Video bitrate in Mbit/s; maxrate equals it and bufsize is twice it.
    pub bitrate_mbps: u32,
    /// Stereo AAC bitrate in kbit/s.
    pub audio_kbps: u32,
}
impl Quality {
    /// Resolve the persisted transcode settings with an optional client height request.
    /// A request can only lower the server limit.
    pub fn resolve(settings: &BTreeMap<String, String>, requested: Option<u32>) -> Self {
        let configured = settings
            .get("transcode_max_height")
            .map_or("1080", String::as_str);
        let server: Option<u32> =
            (configured != "original").then(|| configured.parse().unwrap_or(1080));
        let max_height = match (server, requested) {
            (Some(s), Some(r)) => Some(s.min(r)),
            (None, r) => r,
            (s, None) => s,
        };
        let auto = match max_height {
            Some(h) if h <= 480 => 2,
            Some(h) if h <= 720 => 4,
            Some(h) if h <= 1080 => 8,
            Some(h) if h <= 1440 => 12,
            _ => 20,
        };
        let lowered = requested.is_some_and(|r| server.is_none_or(|s| r < s));
        let bitrate_mbps = match settings
            .get("transcode_bitrate")
            .map_or("auto", String::as_str)
            .parse::<u32>()
        {
            Ok(configured) if lowered => configured.min(auto),
            Ok(configured) => configured,
            Err(_) => auto,
        };
        let audio_kbps = settings
            .get("transcode_audio_bitrate")
            .and_then(|v| v.parse().ok())
            .unwrap_or(192);
        Self {
            max_height,
            bitrate_mbps,
            audio_kbps,
        }
    }
}

/// FFmpeg encoder backend; advertised capability is verified by producing media output.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Backend {
    /// Portable libx264 software encoding.
    Software,
    /// Linux VAAPI through a configured render device.
    Vaapi,
    /// NVIDIA NVENC encoding with CUDA decoding.
    Nvenc,
    /// Windows Intel Quick Sync Video.
    Qsv,
    /// Windows AMD Advanced Media Framework.
    Amf,
    /// macOS VideoToolbox hardware encoding.
    VideoToolbox,
}
impl Backend {
    /// Return the configuration name of this backend.
    pub fn name(self) -> &'static str {
        match self {
            Self::Software => "software",
            Self::Vaapi => "vaapi",
            Self::Nvenc => "nvenc",
            Self::Qsv => "qsv",
            Self::Amf => "amf",
            Self::VideoToolbox => "videotoolbox",
        }
    }
    /// Return the corresponding FFmpeg H.264 encoder name.
    pub fn encoder(self) -> &'static str {
        match self {
            Self::Software => "libx264",
            Self::Vaapi => "h264_vaapi",
            Self::Nvenc => "h264_nvenc",
            Self::Qsv => "h264_qsv",
            Self::Amf => "h264_amf",
            Self::VideoToolbox => "h264_videotoolbox",
        }
    }
    /// Build decoder/device arguments for the supplied VAAPI render node.
    /// `gpu_frames` keeps decoded pictures in video memory (NVENC only).
    pub fn input_args(self, device: &str, gpu_frames: bool) -> Vec<String> {
        let args: Vec<&str> = match self {
            Self::Vaapi => vec!["-vaapi_device", device, "-hwaccel", "vaapi"],
            Self::Nvenc if gpu_frames => {
                vec!["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]
            }
            Self::Nvenc => vec!["-hwaccel", "cuda"],
            Self::Qsv => vec!["-hwaccel", "qsv"],
            Self::VideoToolbox => vec!["-hwaccel", "videotoolbox"],
            // AMF accepts system-memory decoded frames; driver initializes the encoder.
            Self::Amf | Self::Software => vec![],
        };
        args.into_iter().map(str::to_string).collect()
    }
    /// Build H.264/AAC output arguments for the resolved quality; `-vf` appears at most once.
    ///
    /// `tone_map` is a filter chain from [`tone_maps`] that turns HDR into SDR. With
    /// `gpu_frames` the input arguments must have been built with the same flag.
    pub fn output_args(
        self,
        quality: Quality,
        gpu_frames: bool,
        tone_map: Option<&str>,
    ) -> Vec<String> {
        let gpu_frames = gpu_frames && self == Self::Nvenc;
        let rate = format!("{}M", quality.bitrate_mbps);
        let bufsize = format!("{}M", quality.bitrate_mbps * 2);
        let audio = format!("{}k", quality.audio_kbps);
        // The comma inside min() is escaped for FFmpeg's filter parser; the source is never
        // enlarged. A 16:9 box, so cinemascope 4K becomes 1920x800 and stays inside level 4.0.
        let size = quality.max_height.map(|h| {
            let w = h * 16 / 9;
            format!("min({w}\\,iw):h=min({h}\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2")
        });
        let mut filters: Vec<String> = Vec::new();
        if gpu_frames {
            // Scale before downloading: tone mapping 1080p costs a quarter of 4K.
            let size = size.map_or(String::new(), |s| format!("w={s}:"));
            let format = if tone_map.is_some() { "p010le" } else { "nv12" };
            filters.push(format!("scale_cuda={size}format={format}"));
            if let Some(map) = tone_map {
                filters.push(format!("hwdownload,format=p010le,{map}"));
            }
        } else {
            filters.extend(size.map(|s| format!("scale=w={s}")));
            filters.extend(tone_map.map(str::to_owned));
        }
        let mut args = vec!["-c:v", self.encoder()];
        match self {
            Self::Software => {
                args.extend(["-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"])
            }
            Self::Vaapi => {
                filters.extend(["format=nv12", "hwupload"].map(str::to_string));
                args.extend(["-b:v", rate.as_str()]);
            }
            Self::VideoToolbox => args.extend([
                "-allow_sw",
                "0",
                "-pix_fmt",
                "yuv420p",
                "-b:v",
                rate.as_str(),
            ]),
            Self::Nvenc => {
                args.extend([
                    "-preset",
                    "p4",
                    "-spatial-aq",
                    "1",
                    "-forced-idr",
                    "1",
                    "-b:v",
                    rate.as_str(),
                ]);
                if !gpu_frames {
                    args.extend(["-pix_fmt", "nv12"]);
                }
            }
            _ => args.extend(["-pix_fmt", "nv12", "-b:v", rate.as_str()]),
        }
        let vf = filters.join(",");
        if !filters.is_empty() {
            args.extend(["-vf", vf.as_str()]);
        }
        args.extend([
            "-profile:v",
            "high",
            "-maxrate",
            rate.as_str(),
            "-bufsize",
            bufsize.as_str(),
            "-force_key_frames",
            "expr:gte(t,n_forced*1)",
            "-c:a",
            "aac",
            "-b:a",
            audio.as_str(),
            "-ac",
            "2",
        ]);
        args.into_iter().map(str::to_string).collect()
    }
}
/// List hardware candidates in fallback order for an operating system.
pub fn platform_backends(os: &str) -> Vec<Backend> {
    match os {
        "linux" => vec![Backend::Vaapi, Backend::Nvenc],
        "windows" => vec![Backend::Nvenc, Backend::Qsv, Backend::Amf],
        "macos" => vec![Backend::VideoToolbox],
        _ => vec![],
    }
}
/// What the configured FFmpeg build can do, read once per server start.
#[derive(Clone, Debug, Default)]
pub struct Capabilities {
    /// First line of `ffmpeg -version`.
    pub version: String,
    filters: String,
    usable: Vec<Backend>,
}
/// Encode one black frame: a compiled encoder says nothing about the GPU in this machine.
async fn works(state: &AppState, backend: Backend) -> bool {
    let quality = Quality::resolve(&BTreeMap::new(), None);
    let mut command = Command::new(&state.config.ffmpeg);
    command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .args(["-v", "error", "-nostdin"])
        .args(backend.input_args(&state.config.vaapi_device, false))
        .args(["-f", "lavfi", "-i", "color=black:s=640x360:r=25"])
        .args(backend.output_args(quality, false, None))
        .args(["-frames:v", "1", "-f", "null", "-"]);
    matches!(
        tokio::time::timeout(Duration::from_secs(10), command.status()).await,
        Ok(Ok(status)) if status.success()
    )
}
/// Query FFmpeg once and remember the answer; a failure is retried on the next call.
pub async fn capabilities(state: &AppState) -> Capabilities {
    let query = |args: [&'static str; 2]| async move {
        let mut command = Command::new(&state.config.ffmpeg);
        command
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .args(args);
        match tokio::time::timeout(Duration::from_secs(5), command.output()).await {
            Ok(Ok(output)) if output.status.success() => {
                Ok(String::from_utf8_lossy(&output.stdout).into_owned())
            }
            _ => Err(()),
        }
    };
    state
        .cache
        .ffmpeg
        .get_or_try_init(|| async {
            let (version, encoders, filters) = tokio::try_join!(
                query(["-hide_banner", "-version"]),
                query(["-hide_banner", "-encoders"]),
                query(["-hide_banner", "-filters"])
            )?;
            let compiled = platform_backends(std::env::consts::OS)
                .into_iter()
                .filter(|b| encoders.split_whitespace().any(|s| s == b.encoder()));
            let usable = futures_util::future::join_all(
                compiled.map(|b| async move { works(state, b).await.then_some(b) }),
            )
            .await;
            Ok::<_, ()>(Capabilities {
                version: version.lines().next().unwrap_or_default().to_owned(),
                filters,
                usable: usable.into_iter().flatten().collect(),
            })
        })
        .await
        .cloned()
        .unwrap_or_default()
}
/// HDR to SDR filter chains this build offers, best first. libplacebo needs a Vulkan
/// device, so callers must fall back to the next chain when the first one fails.
pub fn tone_maps(capabilities: &Capabilities) -> Vec<&'static str> {
    let has = |name: &str| capabilities.filters.split_whitespace().any(|w| w == name);
    let mut maps = Vec::new();
    if has("libplacebo") {
        maps.push(
            "libplacebo=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv:format=yuv420p",
        );
    }
    if has("zscale") && has("tonemap") {
        maps.push("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p");
    }
    maps
}
/// Working hardware backends the settings allow, fastest known first; always append software fallback.
pub async fn discover(state: &AppState) -> Vec<Backend> {
    let requested = &state.config.hw_accel;
    if requested == "software" {
        return vec![Backend::Software];
    }
    let mut result: Vec<_> = capabilities(state)
        .await
        .usable
        .into_iter()
        .filter(|b| requested == "auto" || requested == b.name())
        .collect();
    let working = *state
        .aether
        .working_encoder
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    // Stable: the remembered encoder moves to the front, the others keep their order.
    result.sort_by_key(|b| Some(*b) != working);
    // A driver can still reject one particular file, so software stays the last resort.
    result.push(Backend::Software);
    result
}
#[cfg(test)]
mod tests {
    use super::*;

    fn settings(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn quality_defaults_and_auto_bitrate_table() {
        let defaults = Quality::resolve(&BTreeMap::new(), None);
        assert_eq!(
            defaults,
            Quality {
                max_height: Some(1080),
                bitrate_mbps: 8,
                audio_kbps: 192
            }
        );
        for (height, mbps) in [
            ("480", 2),
            ("720", 4),
            ("1080", 8),
            ("1440", 12),
            ("2160", 20),
        ] {
            let q = Quality::resolve(&settings(&[("transcode_max_height", height)]), None);
            assert_eq!(q.bitrate_mbps, mbps, "height {height}");
        }
        let original = Quality::resolve(&settings(&[("transcode_max_height", "original")]), None);
        assert_eq!((original.max_height, original.bitrate_mbps), (None, 20));
    }

    #[test]
    fn request_lowers_height_and_caps_bitrate() {
        let s = settings(&[("transcode_bitrate", "12")]);
        let lowered = Quality::resolve(&s, Some(720));
        assert_eq!((lowered.max_height, lowered.bitrate_mbps), (Some(720), 4));
        let configured_low = Quality::resolve(&settings(&[("transcode_bitrate", "2")]), Some(720));
        assert_eq!(configured_low.bitrate_mbps, 2);
        let original = Quality::resolve(
            &settings(&[("transcode_max_height", "original")]),
            Some(480),
        );
        assert_eq!((original.max_height, original.bitrate_mbps), (Some(480), 2));
    }

    #[test]
    fn request_cannot_raise_server_limit() {
        let q = Quality::resolve(&BTreeMap::new(), Some(2160));
        assert_eq!((q.max_height, q.bitrate_mbps), (Some(1080), 8));
        let server_720 = settings(&[("transcode_max_height", "720"), ("transcode_bitrate", "12")]);
        let q = Quality::resolve(&server_720, Some(1440));
        assert_eq!((q.max_height, q.bitrate_mbps), (Some(720), 12));
    }

    #[test]
    fn audio_bitrate_is_configurable() {
        let q = Quality::resolve(&settings(&[("transcode_audio_bitrate", "320")]), None);
        assert_eq!(q.audio_kbps, 320);
    }

    #[test]
    fn platform_matrix_and_encoder_arguments() {
        assert_eq!(
            platform_backends("windows"),
            vec![Backend::Nvenc, Backend::Qsv, Backend::Amf]
        );
        assert_eq!(
            platform_backends("linux"),
            vec![Backend::Vaapi, Backend::Nvenc]
        );
        assert_eq!(platform_backends("macos"), vec![Backend::VideoToolbox]);
        let scaled = Quality {
            max_height: Some(720),
            bitrate_mbps: 4,
            audio_kbps: 192,
        };
        let native = Quality {
            max_height: None,
            bitrate_mbps: 20,
            audio_kbps: 192,
        };
        for b in [
            Backend::Software,
            Backend::Vaapi,
            Backend::Nvenc,
            Backend::Qsv,
            Backend::Amf,
            Backend::VideoToolbox,
        ] {
            let args = b.output_args(scaled, false, None);
            assert!(args.contains(&b.encoder().to_string()));
            assert_eq!(
                args.iter().filter(|a| *a == "-vf").count(),
                1,
                "{}",
                b.name()
            );
            assert!(args.windows(2).any(|w| w == ["-maxrate", "4M"]));
            assert!(args.windows(2).any(|w| w == ["-bufsize", "8M"]));
            assert!(
                args.iter()
                    .any(|a| a.starts_with("scale=w=min(1280\\,iw):h=min(720\\,ih):"))
            );

            let args = b.output_args(native, false, None);
            assert!(args.windows(2).any(|w| w == ["-maxrate", "20M"]));
            let vf = args.iter().position(|a| a == "-vf");
            match b {
                Backend::Vaapi => assert_eq!(args[vf.unwrap() + 1], "format=nv12,hwupload"),
                _ => assert_eq!(vf, None, "{}", b.name()),
            }
        }
        assert!(
            Backend::VideoToolbox
                .output_args(scaled, false, None)
                .windows(2)
                .any(|w| w == ["-allow_sw", "0"])
        );
    }

    #[test]
    fn gpu_frames_scale_before_the_tone_map() {
        let quality = Quality::resolve(&BTreeMap::new(), None);
        let args = Backend::Nvenc.output_args(quality, true, Some("tonemap"));
        let vf = &args[args.iter().position(|a| a == "-vf").unwrap() + 1];
        assert!(vf.starts_with("scale_cuda=w=min(1920"));
        assert!(vf.ends_with("format=p010le,hwdownload,format=p010le,tonemap"));
        assert!(!args.contains(&"-pix_fmt".to_owned()));
        // Other backends have no GPU frame path and ignore the flag.
        let args = Backend::Amf.output_args(quality, true, None);
        assert!(args.iter().any(|a| a.starts_with("scale=w=")));
    }
}
