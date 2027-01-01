//! Read-only container diagnosis: MP4 `moov` placement and Matroska cue presence.
//!
//! Only element headers and one bounded SeekHead are read. Nothing is written to
//! the media directory; the result is a hint for administrators.

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

/// Diagnosis result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Status {
    /// Index data is where a player wants it.
    Ok,
    /// MP4/MOV with `moov` after `mdat`: a player must fetch the file end before starting.
    MoovAtEnd,
    /// Matroska without a cue index: seeking has to scan.
    MkvNoCues,
    /// Not an inspected container, or the structure could not be read.
    Unknown,
}
impl Status {
    /// Stable database and API spelling.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::MoovAtEnd => "moov_at_end",
            Self::MkvNoCues => "mkv_no_cues",
            Self::Unknown => "unknown",
        }
    }
}

const MAX_ELEMENTS: usize = 256;

/// Inspect a file by extension. Blocking; call from a blocking task.
pub fn inspect(path: &Path) -> (Status, String) {
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let result = match extension.as_str() {
        "mp4" | "m4v" | "mov" => File::open(path).and_then(|mut f| mp4(&mut f)),
        "mkv" | "webm" => File::open(path).and_then(|mut f| matroska(&mut f)),
        _ => return (Status::Unknown, "container is not inspected".into()),
    };
    result.unwrap_or_else(|error| {
        (
            Status::Unknown,
            format!("unreadable structure: {}", error.kind()),
        )
    })
}

/// Walk top-level MP4 boxes and compare the order of `moov` and `mdat`.
pub fn mp4<R: Read + Seek>(reader: &mut R) -> std::io::Result<(Status, String)> {
    let length = reader.seek(SeekFrom::End(0))?;
    let mut offset = 0u64;
    let (mut moov, mut mdat, mut fragmented) = (None, None, false);
    for ordinal in 0..MAX_ELEMENTS {
        if offset + 8 > length {
            break;
        }
        reader.seek(SeekFrom::Start(offset))?;
        let mut header = [0u8; 16];
        reader.read_exact(&mut header[..8])?;
        let mut size = u64::from(u32::from_be_bytes(header[..4].try_into().unwrap()));
        let kind: [u8; 4] = header[4..8].try_into().unwrap();
        let kind = &kind;
        if size == 1 {
            reader.read_exact(&mut header[8..16])?;
            size = u64::from_be_bytes(header[8..16].try_into().unwrap());
            if size < 16 {
                break;
            }
        } else if size == 0 {
            size = length - offset;
        } else if size < 8 {
            break;
        }
        if ordinal == 0
            && !matches!(
                kind,
                b"ftyp" | b"moov" | b"mdat" | b"free" | b"wide" | b"skip" | b"styp"
            )
        {
            return Ok((Status::Unknown, "no MP4 box structure".into()));
        }
        match kind {
            b"moov" if moov.is_none() => moov = Some(ordinal),
            b"mdat" if mdat.is_none() => mdat = Some(ordinal),
            b"moof" => fragmented = true,
            _ => {}
        }
        if moov.is_some() && mdat.is_some() {
            break;
        }
        offset = match offset.checked_add(size) {
            Some(next) => next,
            None => break,
        };
    }
    Ok(match (moov, mdat) {
        (Some(moov), Some(mdat)) if moov > mdat && !fragmented => (
            Status::MoovAtEnd,
            "moov follows mdat; playback start needs the end of the file".into(),
        ),
        (Some(_), _) => (Status::Ok, "moov precedes media data".into()),
        _ => (Status::Unknown, "moov box not found".into()),
    })
}

fn vint<R: Read>(reader: &mut R, keep_marker: bool) -> std::io::Result<(u64, usize, bool)> {
    let mut first = [0u8; 1];
    reader.read_exact(&mut first)?;
    let length = first[0].leading_zeros() as usize + 1;
    if length > 8 {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut value = u64::from(if keep_marker {
        first[0]
    } else {
        first[0] & (0xffu16 >> length) as u8
    });
    let mut all_ones = (first[0] & (0xffu16 >> length) as u8) == (0xffu16 >> length) as u8;
    let mut rest = [0u8; 7];
    reader.read_exact(&mut rest[..length - 1])?;
    for byte in &rest[..length - 1] {
        value = (value << 8) | u64::from(*byte);
        all_ones &= *byte == 0xff;
    }
    Ok((value, length, all_ones))
}

const EBML: u64 = 0x1A45_DFA3;
const SEGMENT: u64 = 0x1853_8067;
const SEEK_HEAD: u64 = 0x114D_9B74;
const CUES: u64 = 0x1C53_BB6B;
const CLUSTER: u64 = 0x1F43_B675;

/// Walk Matroska segment children up to the first Cluster looking for Cues or a SeekHead reference.
pub fn matroska<R: Read + Seek>(reader: &mut R) -> std::io::Result<(Status, String)> {
    reader.seek(SeekFrom::Start(0))?;
    let (id, _, _) = vint(reader, true)?;
    if id != EBML {
        return Ok((Status::Unknown, "no EBML header".into()));
    }
    let (size, _, _) = vint(reader, false)?;
    reader.seek(SeekFrom::Current(size.min(1 << 20) as i64))?;
    let (id, _, _) = vint(reader, true)?;
    if id != SEGMENT {
        return Ok((Status::Unknown, "no Matroska segment".into()));
    }
    vint(reader, false)?;
    for _ in 0..MAX_ELEMENTS {
        let Ok((id, _, _)) = vint(reader, true) else {
            break;
        };
        let (size, _, unknown_size) = vint(reader, false)?;
        match id {
            CUES => return Ok((Status::Ok, "cue index precedes media data".into())),
            CLUSTER => {
                return Ok((
                    Status::MkvNoCues,
                    "no cue index is referenced before the first cluster; seeking must scan".into(),
                ));
            }
            SEEK_HEAD if !unknown_size => {
                let mut body = vec![0u8; size.min(64 * 1024) as usize];
                reader.read_exact(&mut body)?;
                if body.windows(4).any(|w| w == [0x1C, 0x53, 0xBB, 0x6B]) {
                    return Ok((Status::Ok, "SeekHead references a cue index".into()));
                }
                if size > body.len() as u64 {
                    reader.seek(SeekFrom::Current((size - body.len() as u64) as i64))?;
                }
            }
            _ if unknown_size => break,
            _ => {
                reader.seek(SeekFrom::Current(
                    i64::try_from(size).map_err(|_| std::io::ErrorKind::InvalidData)?,
                ))?;
            }
        }
    }
    Ok((Status::Unknown, "segment layout not recognised".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn atom(kind: &[u8; 4], body: usize) -> Vec<u8> {
        let mut bytes = ((body + 8) as u32).to_be_bytes().to_vec();
        bytes.extend_from_slice(kind);
        bytes.resize(body + 8, 0);
        bytes
    }

    #[test]
    fn mp4_moov_order() {
        let fast = [atom(b"ftyp", 8), atom(b"moov", 32), atom(b"mdat", 64)].concat();
        assert_eq!(mp4(&mut Cursor::new(fast)).unwrap().0, Status::Ok);
        let slow = [
            atom(b"ftyp", 8),
            atom(b"free", 0),
            atom(b"mdat", 64),
            atom(b"moov", 32),
        ]
        .concat();
        assert_eq!(mp4(&mut Cursor::new(slow)).unwrap().0, Status::MoovAtEnd);
        let mut large = atom(b"ftyp", 8);
        large.extend_from_slice(&1u32.to_be_bytes());
        large.extend_from_slice(b"mdat");
        large.extend_from_slice(&24u64.to_be_bytes());
        large.extend_from_slice(&[0; 8]);
        large.extend(atom(b"moov", 8));
        assert_eq!(mp4(&mut Cursor::new(large)).unwrap().0, Status::MoovAtEnd);
        assert_eq!(
            mp4(&mut Cursor::new(b"0123456789abcdef".to_vec()))
                .unwrap()
                .0,
            Status::Unknown
        );
        assert_eq!(
            mp4(&mut Cursor::new(atom(b"ftyp", 8))).unwrap().0,
            Status::Unknown
        );
        // A truncated or hostile size never loops or panics.
        let mut hostile = atom(b"ftyp", 8);
        hostile.extend_from_slice(&[0, 0, 0, 3, b'm', b'd', b'a', b't']);
        assert_eq!(mp4(&mut Cursor::new(hostile)).unwrap().0, Status::Unknown);
    }

    fn element(id: &[u8], body: &[u8]) -> Vec<u8> {
        let mut bytes = id.to_vec();
        bytes.push(0x80 | body.len() as u8);
        bytes.extend_from_slice(body);
        bytes
    }

    #[test]
    fn matroska_cues() {
        let head = element(&[0x1A, 0x45, 0xDF, 0xA3], &[0; 4]);
        let segment = |children: Vec<u8>| {
            let mut bytes = head.clone();
            bytes.extend_from_slice(&[
                0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
            ]);
            bytes.extend(children);
            bytes
        };
        let seek = element(
            &[0x4D, 0xBB],
            &element(&[0x53, 0xAB], &[0x1C, 0x53, 0xBB, 0x6B]),
        );
        let indexed = segment(
            [
                element(&[0x11, 0x4D, 0x9B, 0x74], &seek),
                element(&[0x1F, 0x43, 0xB6, 0x75], &[0; 4]),
            ]
            .concat(),
        );
        assert_eq!(matroska(&mut Cursor::new(indexed)).unwrap().0, Status::Ok);
        let other = element(
            &[0x4D, 0xBB],
            &element(&[0x53, 0xAB], &[0x15, 0x49, 0xA9, 0x66]),
        );
        let bare = segment(
            [
                element(&[0x11, 0x4D, 0x9B, 0x74], &other),
                element(&[0x15, 0x49, 0xA9, 0x66], &[0; 3]),
                element(&[0x1F, 0x43, 0xB6, 0x75], &[0; 4]),
            ]
            .concat(),
        );
        assert_eq!(
            matroska(&mut Cursor::new(bare)).unwrap().0,
            Status::MkvNoCues
        );
        let front = segment(element(&[0x1C, 0x53, 0xBB, 0x6B], &[0; 2]));
        assert_eq!(matroska(&mut Cursor::new(front)).unwrap().0, Status::Ok);
        assert_eq!(
            matroska(&mut Cursor::new(b"not matroska....".to_vec()))
                .unwrap()
                .0,
            Status::Unknown
        );
        assert!(matroska(&mut Cursor::new(vec![0x1A, 0x45])).is_err());
    }
}
