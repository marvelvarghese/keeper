//! A WebM writer for one chunk: Opus packets in, a whole file out.
//!
//! The chunk is written in one go once its 30 seconds are encoded, so every
//! size is known and nothing is patched afterwards. The layout is the one a
//! browser's MediaRecorder writes for `audio/webm;codecs=opus`, minus what a
//! live writer needs and a file does not:
//!
//! ```text
//! EBML header         DocType "webm", version 4 / read version 2
//! Segment
//!   Info              TimestampScale 1 ms, Duration, MuxingApp, WritingApp
//!   Tracks
//!     TrackEntry      1, audio, "A_OPUS", CodecPrivate = OpusHead,
//!                     CodecDelay = pre-skip, SeekPreRoll 80 ms,
//!                     Audio { SamplingFrequency 48000, Channels 1 }
//!   Cluster …         every 5 s: Timestamp, then SimpleBlocks (track 1,
//!                     keyframe, one 20 ms Opus packet each)
//! ```
//!
//! No SeekHead or Cues: a 30-second audio file is read front to back.
//! Matroska says an Opus track's SamplingFrequency is 48000 whatever the
//! input was (Opus decodes at 48 kHz); the input's 16 kHz is in OpusHead.

/// EBML and Matroska element ids (with their length-marker bits, as written).
mod id {
    pub const EBML: u32 = 0x1A45_DFA3;
    pub const EBML_VERSION: u32 = 0x4286;
    pub const EBML_READ_VERSION: u32 = 0x42F7;
    pub const EBML_MAX_ID_LENGTH: u32 = 0x42F2;
    pub const EBML_MAX_SIZE_LENGTH: u32 = 0x42F3;
    pub const DOC_TYPE: u32 = 0x4282;
    pub const DOC_TYPE_VERSION: u32 = 0x4287;
    pub const DOC_TYPE_READ_VERSION: u32 = 0x4285;
    pub const SEGMENT: u32 = 0x1853_8067;
    pub const INFO: u32 = 0x1549_A966;
    pub const TIMESTAMP_SCALE: u32 = 0x2A_D7B1;
    pub const DURATION: u32 = 0x4489;
    pub const MUXING_APP: u32 = 0x4D80;
    pub const WRITING_APP: u32 = 0x5741;
    pub const TRACKS: u32 = 0x1654_AE6B;
    pub const TRACK_ENTRY: u32 = 0xAE;
    pub const TRACK_NUMBER: u32 = 0xD7;
    pub const TRACK_UID: u32 = 0x73C5;
    pub const TRACK_TYPE: u32 = 0x83;
    pub const CODEC_ID: u32 = 0x86;
    pub const CODEC_PRIVATE: u32 = 0x63A2;
    pub const CODEC_DELAY: u32 = 0x56AA;
    pub const SEEK_PRE_ROLL: u32 = 0x56BB;
    pub const AUDIO: u32 = 0xE1;
    pub const SAMPLING_FREQUENCY: u32 = 0xB5;
    pub const CHANNELS: u32 = 0x9F;
    pub const CLUSTER: u32 = 0x1F43_B675;
    pub const TIMESTAMP: u32 = 0xE7;
    pub const SIMPLE_BLOCK: u32 = 0xA3;
}

/// Packets per cluster: 250 × 20 ms = 5 s, well inside a SimpleBlock's
/// signed 16-bit relative timestamp.
const PACKETS_PER_CLUSTER: usize = 250;

/// One Opus packet's length.
pub const PACKET_MS: u64 = 20;

/// The application name written in the file.
const APP: &str = "keeper-audio";

/// OpusHead (RFC 7845 §5.1) for one channel, no mapping table.
pub fn opus_head(pre_skip_48k: u16, input_rate: u32) -> Vec<u8> {
    let mut h = Vec::with_capacity(19);
    h.extend_from_slice(b"OpusHead");
    h.push(1); // version
    h.push(1); // channels
    h.extend_from_slice(&pre_skip_48k.to_le_bytes());
    h.extend_from_slice(&input_rate.to_le_bytes());
    h.extend_from_slice(&0i16.to_le_bytes()); // output gain
    h.push(0); // channel mapping family
    h
}

fn write_id(out: &mut Vec<u8>, id: u32) {
    let bytes = id.to_be_bytes();
    let skip = bytes.iter().take_while(|&&b| b == 0).count().min(3);
    out.extend_from_slice(&bytes[skip..]);
}

/// An EBML variable-size integer for a data size, in the fewest bytes.
fn write_size(out: &mut Vec<u8>, size: u64) {
    // All ones is "unknown size", so a length-L vint holds up to 2^(7L) − 2.
    let mut len = 1u32;
    while len < 8 && size >= (1u64 << (7 * len)) - 1 {
        len += 1;
    }
    let marked = size | (1u64 << (7 * len));
    let bytes = marked.to_be_bytes();
    out.extend_from_slice(&bytes[8 - len as usize..]);
}

fn element(out: &mut Vec<u8>, id: u32, payload: &[u8]) {
    write_id(out, id);
    write_size(out, payload.len() as u64);
    out.extend_from_slice(payload);
}

fn uint(out: &mut Vec<u8>, id: u32, value: u64) {
    let bytes = value.to_be_bytes();
    let skip = bytes.iter().take_while(|&&b| b == 0).count().min(7);
    element(out, id, &bytes[skip..]);
}

fn float(out: &mut Vec<u8>, id: u32, value: f64) {
    element(out, id, &value.to_be_bytes());
}

fn string(out: &mut Vec<u8>, id: u32, value: &str) {
    element(out, id, value.as_bytes());
}

/// A whole WebM file holding `packets` (20 ms Opus packets, one channel).
///
/// `pre_skip_48k` is the encoder's look-ahead at 48 kHz (OpusHead's pre-skip
/// and the track's CodecDelay); `duration_ms` is the audio's real length (the
/// last packet may be padded past it).
pub fn write_webm(packets: &[Vec<u8>], pre_skip_48k: u16, input_rate: u32, duration_ms: u64) -> Vec<u8> {
    let mut out = Vec::with_capacity(packets.iter().map(|p| p.len() + 8).sum::<usize>() + 512);

    let mut header = Vec::new();
    uint(&mut header, id::EBML_VERSION, 1);
    uint(&mut header, id::EBML_READ_VERSION, 1);
    uint(&mut header, id::EBML_MAX_ID_LENGTH, 4);
    uint(&mut header, id::EBML_MAX_SIZE_LENGTH, 8);
    string(&mut header, id::DOC_TYPE, "webm");
    uint(&mut header, id::DOC_TYPE_VERSION, 4);
    uint(&mut header, id::DOC_TYPE_READ_VERSION, 2);
    element(&mut out, id::EBML, &header);

    let mut segment = Vec::with_capacity(out.capacity());

    let mut info = Vec::new();
    uint(&mut info, id::TIMESTAMP_SCALE, 1_000_000);
    float(&mut info, id::DURATION, duration_ms as f64);
    string(&mut info, id::MUXING_APP, APP);
    string(&mut info, id::WRITING_APP, APP);
    element(&mut segment, id::INFO, &info);

    let mut audio = Vec::new();
    float(&mut audio, id::SAMPLING_FREQUENCY, 48_000.0);
    uint(&mut audio, id::CHANNELS, 1);
    let mut track = Vec::new();
    uint(&mut track, id::TRACK_NUMBER, 1);
    uint(&mut track, id::TRACK_UID, 1);
    uint(&mut track, id::TRACK_TYPE, 2); // audio
    string(&mut track, id::CODEC_ID, "A_OPUS");
    element(&mut track, id::CODEC_PRIVATE, &opus_head(pre_skip_48k, input_rate));
    uint(&mut track, id::CODEC_DELAY, u64::from(pre_skip_48k) * 1_000_000_000 / 48_000);
    uint(&mut track, id::SEEK_PRE_ROLL, 80_000_000);
    element(&mut track, id::AUDIO, &audio);
    let mut tracks = Vec::new();
    element(&mut tracks, id::TRACK_ENTRY, &track);
    element(&mut segment, id::TRACKS, &tracks);

    for (c, group) in packets.chunks(PACKETS_PER_CLUSTER).enumerate() {
        let cluster_ms = (c * PACKETS_PER_CLUSTER) as u64 * PACKET_MS;
        let mut cluster = Vec::new();
        uint(&mut cluster, id::TIMESTAMP, cluster_ms);
        for (i, packet) in group.iter().enumerate() {
            let relative = (i as u64 * PACKET_MS) as i16;
            let mut block = Vec::with_capacity(packet.len() + 4);
            block.push(0x81); // track 1, as a one-byte vint
            block.extend_from_slice(&relative.to_be_bytes());
            block.push(0x80); // keyframe
            block.extend_from_slice(packet);
            element(&mut cluster, id::SIMPLE_BLOCK, &block);
        }
        element(&mut segment, id::CLUSTER, &cluster);
    }

    element(&mut out, id::SEGMENT, &segment);
    out
}

/// A minimal reader, for the tests here and in encoder.rs: the elements of
/// one level as (id, payload).
#[cfg(test)]
pub(crate) mod read {
    pub fn vint(data: &[u8], keep_marker: bool) -> Option<(u64, usize)> {
        let first = *data.first()?;
        if first == 0 {
            return None;
        }
        let len = first.leading_zeros() as usize + 1;
        if data.len() < len {
            return None;
        }
        let mut v: u64 = if keep_marker { u64::from(first) } else { u64::from(first) & ((1u64 << (8 - len)) - 1) };
        for b in &data[1..len] {
            v = (v << 8) | u64::from(*b);
        }
        Some((v, len))
    }

    pub fn elements(mut data: &[u8]) -> Vec<(u32, &[u8])> {
        let mut out = Vec::new();
        while !data.is_empty() {
            let (id, id_len) = vint(data, true).expect("id");
            let (size, size_len) = vint(&data[id_len..], false).expect("size");
            let start = id_len + size_len;
            let end = start + size as usize;
            out.push((id as u32, &data[start..end]));
            data = &data[end..];
        }
        out
    }

    pub fn find<'a>(els: &[(u32, &'a [u8])], id: u32) -> Option<&'a [u8]> {
        els.iter().find(|(i, _)| *i == id).map(|(_, p)| *p)
    }

    pub fn uint(payload: &[u8]) -> u64 {
        payload.iter().fold(0, |acc, b| (acc << 8) | u64::from(*b))
    }

    /// Every SimpleBlock's (absolute ms, packet) in the file.
    pub fn blocks(file: &[u8]) -> Vec<(u64, Vec<u8>)> {
        let top = elements(file);
        let segment = elements(find(&top, super::id::SEGMENT).expect("segment"));
        let mut out = Vec::new();
        for (id, payload) in segment {
            if id != super::id::CLUSTER {
                continue;
            }
            let cluster = elements(payload);
            let base = uint(find(&cluster, super::id::TIMESTAMP).expect("cluster timestamp"));
            for (bid, block) in cluster {
                if bid == super::id::SIMPLE_BLOCK {
                    assert_eq!(block[0], 0x81, "track 1");
                    let rel = i16::from_be_bytes([block[1], block[2]]);
                    assert_eq!(block[3] & 0x80, 0x80, "keyframe");
                    out.push(((base as i64 + i64::from(rel)) as u64, block[4..].to_vec()));
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::read::*;
    use super::*;
    // Both modules have a `uint`; the tests read with the reader's.
    use super::read::uint;

    #[test]
    fn sizes_use_the_fewest_bytes() {
        let enc = |n: u64| {
            let mut v = Vec::new();
            write_size(&mut v, n);
            v
        };
        assert_eq!(enc(0), vec![0x80]);
        assert_eq!(enc(126), vec![0xFE]);
        // 127 would be all ones in one byte ("unknown"), so it takes two.
        assert_eq!(enc(127), vec![0x40, 0x7F]);
        assert_eq!(enc(16_382), vec![0x7F, 0xFE]);
        assert_eq!(enc(16_383), vec![0x20, 0x3F, 0xFF]);
        for n in [0u64, 1, 126, 127, 300, 16_383, 2_097_150, 2_097_151, 1 << 30] {
            assert_eq!(vint(&enc(n), false), Some((n, enc(n).len())), "{n}");
        }
    }

    #[test]
    fn ids_keep_their_marker_bits() {
        let mut v = Vec::new();
        write_id(&mut v, id::EBML);
        write_id(&mut v, id::SIMPLE_BLOCK);
        write_id(&mut v, id::TIMESTAMP_SCALE);
        assert_eq!(v, vec![0x1A, 0x45, 0xDF, 0xA3, 0xA3, 0x2A, 0xD7, 0xB1]);
    }

    #[test]
    fn opus_head_is_rfc_7845() {
        let h = opus_head(312, 16_000);
        assert_eq!(h.len(), 19);
        assert_eq!(&h[..8], b"OpusHead");
        assert_eq!(h[8], 1);
        assert_eq!(h[9], 1);
        assert_eq!(u16::from_le_bytes([h[10], h[11]]), 312);
        assert_eq!(u32::from_le_bytes([h[12], h[13], h[14], h[15]]), 16_000);
        assert_eq!(&h[16..], &[0, 0, 0]);
    }

    #[test]
    fn a_file_has_the_webm_header_track_and_blocks_in_order() {
        let packets: Vec<Vec<u8>> = (0..600u32).map(|i| vec![(i % 251) as u8; 1 + (i as usize % 300)]).collect();
        let file = write_webm(&packets, 312, 16_000, 11_990);
        assert_eq!(&file[..4], &[0x1A, 0x45, 0xDF, 0xA3], "EBML magic");

        let top = elements(&file);
        assert_eq!(top.len(), 2);
        let header = elements(find(&top, id::EBML).unwrap());
        assert_eq!(find(&header, id::DOC_TYPE).unwrap(), b"webm");
        assert_eq!(uint(find(&header, id::DOC_TYPE_READ_VERSION).unwrap()), 2);

        let segment = elements(find(&top, id::SEGMENT).unwrap());
        let info = elements(find(&segment, id::INFO).unwrap());
        assert_eq!(uint(find(&info, id::TIMESTAMP_SCALE).unwrap()), 1_000_000);
        let duration = f64::from_be_bytes(find(&info, id::DURATION).unwrap().try_into().unwrap());
        assert_eq!(duration, 11_990.0);

        let tracks = elements(find(&segment, id::TRACKS).unwrap());
        let track = elements(find(&tracks, id::TRACK_ENTRY).unwrap());
        assert_eq!(find(&track, id::CODEC_ID).unwrap(), b"A_OPUS");
        assert_eq!(uint(find(&track, id::TRACK_TYPE).unwrap()), 2);
        assert_eq!(find(&track, id::CODEC_PRIVATE).unwrap(), opus_head(312, 16_000).as_slice());
        assert_eq!(uint(find(&track, id::CODEC_DELAY).unwrap()), 6_500_000);
        let audio = elements(find(&track, id::AUDIO).unwrap());
        assert_eq!(uint(find(&audio, id::CHANNELS).unwrap()), 1);

        let clusters = segment.iter().filter(|(i, _)| *i == id::CLUSTER).count();
        assert_eq!(clusters, 3);
        let blocks = blocks(&file);
        assert_eq!(blocks.len(), 600);
        for (i, (ms, packet)) in blocks.iter().enumerate() {
            assert_eq!(*ms, i as u64 * 20);
            assert_eq!(packet, &packets[i]);
        }
    }
}
