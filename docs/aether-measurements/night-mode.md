# Night mode: filter chain and measurements

Night mode processes audio only. On the stream route the video stays `-c:v copy`;
in the seamless path the video is not touched at all because the processed audio
is a separate audio-only stream.

## Chain

Surround (6 channels; 8 channels adds the side pair at 0.14 each):

```
pan=stereo|c0=0.36*c0+0.56*c2+0.20*c4|c1=0.36*c1+0.56*c2+0.20*c5,
acompressor=threshold=-36dB:ratio=6:attack=8:release=250:makeup=16dB:knee=8dB,
alimiter=limit=-1.5dB:level=false
```

Stereo and every other layout:

```
aformat=channel_layouts=stereo,
acompressor=threshold=-30dB:ratio=6:attack=8:release=250:makeup=12dB:knee=8dB,
alimiter=limit=-1.5dB:level=false
```

Notes on syntax, each checked by running it:

- `acompressor` `threshold` and `makeup` are **linear amplitudes** in FFmpeg
  (threshold range 0.000976563 to 1, makeup 1 to 64). The chain writes them with
  a `dB` suffix, which FFmpeg's number parser converts. Both FFmpeg 4.4.2 and
  6.1.1 accept this and produce identical measurements.
- `alimiter` `limit` is linear as well (0.0625 to 1); `-1.5dB` is 0.841.
  `level=false` turns off its automatic output normalisation, which would
  otherwise undo part of the reduction.
- The downmix uses `pan` with channel **position indices** (`c0` front left,
  `c1` front right, `c2` centre, `c3` LFE, `c4`/`c5` surround), which is the same
  for `5.1` and `5.1(side)`. Channel names would differ between the two layouts.
  The centre is weighted 0.56 against 0.36 for the fronts, the LFE is dropped.
- A first attempt with `aresample=...:center_mix_level=...` changed nothing
  measurable and was discarded. A first compressor setting taken from typical
  examples (`threshold=-24dB:ratio=4:makeup=8dB`) on a source with a very wide
  range made the measured LRA *worse*, because the quiet passages rose into the
  loudness gate. The values above were chosen by measurement, not from examples.

## Source material

Synthetic 5.1, 60 s, AC-3 448 kbit/s (`tests/aether.rs::surround_film`):
band-limited pink noise with syllable-rate tremolo in the centre ("dialogue"),
broadband noise in front and surround channels and a 45 Hz tone in the LFE that
jump from about -44 dB to -16 dB at 10 to 15 s, 30 to 35 s and 50 to 55 s
("bursts"). This is a stress signal, not a film mix.

## Results (EBU R 128 via `ebur128=peak=true`)

Identical on FFmpeg 6.1.1 (Linux cloud container) and FFmpeg 4.4.2 (Linux VM on
the Mac):

| Chain | Integrated | LRA | True peak | Dialogue only, 20 to 28 s | Burst, 10.5 to 14.5 s |
| --- | --- | --- | --- | --- | --- |
| 5.1, plain stereo downmix | -14.3 LUFS | 16.6 LU | -6.7 dBFS | -30.1 LUFS | -13.6 LUFS |
| 5.1, night mode | -20.5 LUFS | 6.4 LU | -5.2 dBFS | -23.1 LUFS | -16.8 LUFS |
| stereo, night mode | -17.6 LUFS | 4.8 LU | -3.5 dBFS | -19.4 LUFS | -14.6 LUFS |

Through the running server (`cargo test --test aether -- --ignored night_mode`,
AAC output of `GET /api/v1/items/{id}/audio`, 5.1 source):

| Output | Integrated | LRA | Dialogue only | Burst |
| --- | --- | --- | --- | --- |
| plain | -15.1 LUFS | 16.6 LU | -30.3 LUFS | -13.7 LUFS |
| night mode | -20.7 LUFS | 6.3 LU | -23.3 LUFS | -17.0 LUFS |

Reading: the loudness range drops from 16.6 LU to about 6.4 LU, dialogue rises by
7 LU, bursts fall by about 3 LU, so the gap between dialogue and bursts shrinks
from 16.6 LU to 6.3 LU. The same test asserts that the video stream hash
(`-f streamhash`) of the night-mode remux equals the source's.

## Speed

600 s of 5.1 AC-3 decoded, processed and encoded to 192 kbit/s AAC in 13.0 s
(about 46 times real time); the same without the night chain took 11.7 s. This
was measured in a 2-core Linux cloud container with FFmpeg 6.1.1. **It is not a
Mac measurement and not a Raspberry Pi measurement.** The chain adds roughly
11 % to an audio-only encode there; the Pi figure has to be measured on the Pi.

## Not verified

How it sounds. Loudness figures on a synthetic stress signal say the chain does
what it claims; whether the result is pleasant on real dialogue and music needs
ears and real material. `dialoguenhance` (FFmpeg 5.1 and later) was not used
because it is missing in 4.4.
