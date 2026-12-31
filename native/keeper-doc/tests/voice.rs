//! A recording cut into chunks, as the server takes them (keeper-phones KZ-12).

use keeper_doc::voice::{Voice, VoiceError};

/// A tone, `ms` long.
fn tone(ms: u32, rate: u32) -> Vec<u8> {
    (0..rate as u64 * u64::from(ms) / 1000)
        .flat_map(|i| (((i as f64 * 440.0 * std::f64::consts::TAU / f64::from(rate)).sin() * 16_000.0) as i16).to_le_bytes())
        .collect()
}

#[test]
fn a_recording_is_chunks_of_thirty_seconds() {
    let voice = Voice::new();
    let mut chunks = Vec::new();
    // A headset is plugged in after twenty seconds.
    for second in 0..65 {
        let rate = if second < 20 { 48_000 } else { 16_000 };
        chunks.extend(voice.push(tone(1000, rate), rate).unwrap());
    }
    assert!((64_990..=65_010).contains(&voice.length_ms()), "{}", voice.length_ms());
    assert!((0.4..0.6).contains(&voice.level()), "{}", voice.level());
    chunks.extend(voice.finish().unwrap());
    assert_eq!(chunks.iter().map(|chunk| chunk.seq).collect::<Vec<_>>(), [0, 1, 2]);
    assert_eq!([chunks[0].duration_ms, chunks[1].duration_ms], [30_000, 30_000]);
    assert!((4_990..=5_010).contains(&chunks[2].duration_ms), "{}", chunks[2].duration_ms);
    for chunk in &chunks {
        // A WebM file of its own, and with sound in it: about 32 kbit a second.
        assert_eq!(chunk.bytes[..4], [0x1A, 0x45, 0xDF, 0xA3]);
        assert!(chunk.bytes.len() > chunk.duration_ms as usize, "{} bytes", chunk.bytes.len());
        assert!(chunk.bytes.len() < 4 * 1024 * 1024);
    }
}

#[test]
fn what_is_over_is_over() {
    let voice = Voice::new();
    assert!(voice.finish().unwrap().is_none());
    assert!(matches!(voice.push(tone(20, 16_000), 16_000), Err(VoiceError::Over)));
    assert!(matches!(voice.finish(), Err(VoiceError::Over)));
    assert_eq!((voice.level(), voice.length_ms()), (0.0, 0));
}
