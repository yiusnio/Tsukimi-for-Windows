use flate2::read::ZlibDecoder;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::io::Read;
use std::sync::{Arc, Mutex};

const ID_EBML: u32 = 0x1A45DFA3;
const ID_SEGMENT: u32 = 0x18538067;
const ID_SEEK_HEAD: u32 = 0x114D9B74;
const ID_INFO: u32 = 0x1549A966;
const ID_TIMESTAMP_SCALE: u32 = 0x2AD7B1;
const ID_TRACKS: u32 = 0x1654AE6B;
const ID_TRACK_ENTRY: u32 = 0xAE;
const ID_TRACK_NUMBER: u32 = 0xD7;
const ID_TRACK_TYPE: u32 = 0x83;
const ID_DEFAULT_DURATION: u32 = 0x23E383;
const ID_CODEC_ID: u32 = 0x86;
const ID_CODEC_PRIVATE: u32 = 0x63A2;
const ID_CONTENT_ENCODINGS: u32 = 0x6D80;
const ID_CONTENT_ENCODING: u32 = 0x6240;
const ID_CONTENT_ENCODING_SCOPE: u32 = 0x4233;
const ID_CONTENT_ENCODING_TYPE: u32 = 0x4234;
const ID_CONTENT_COMPRESSION: u32 = 0x5034;
const ID_CONTENT_COMP_ALGO: u32 = 0x4254;
const ID_CONTENT_COMP_SETTINGS: u32 = 0x4255;
const ID_CHAPTERS: u32 = 0x1043A770;
const ID_CLUSTER: u32 = 0x1F43B675;
const ID_CLUSTER_TIMESTAMP: u32 = 0xE7;
const ID_SIMPLE_BLOCK: u32 = 0xA3;
const ID_BLOCK_GROUP: u32 = 0xA0;
const ID_BLOCK: u32 = 0xA1;
const ID_BLOCK_DURATION: u32 = 0x9B;
const ID_CUES: u32 = 0x1C53BB6B;
const ID_ATTACHMENTS: u32 = 0x1941A469;
const ID_TAGS: u32 = 0x1254C367;

const TRACK_TYPE_SUBTITLE: u64 = 0x11;
const DEFAULT_TIMESTAMP_SCALE_NS: u64 = 1_000_000;
const FALLBACK_CUE_DURATION_MS: u64 = 3_500;

const MAX_CACHED_SOURCES: usize = 6;
const MAX_CUES_PER_TRACK: usize = 25_000;
const MAX_PENDING_RAW_BLOCKS: usize = 256;
const MAX_PENDING_BLOCK_BYTES: usize = 16 * 1024;
const MAX_INFO_BYTES: u64 = 256 * 1024;
const MAX_TRACKS_BYTES: u64 = 4 * 1024 * 1024;
const MAX_BLOCK_BYTES: u64 = 512 * 1024;
const MAX_DECOMPRESSED_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
pub struct MkvStreamKey {
    pub account_id: String,
    pub item_id: String,
    pub media_source_id: String,
}

impl MkvStreamKey {
    pub fn new(
        account_id: impl Into<String>,
        item_id: impl Into<String>,
        media_source_id: impl Into<String>,
    ) -> Self {
        Self {
            account_id: account_id.into(),
            item_id: item_id.into(),
            media_source_id: media_source_id.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EmbeddedSubFormat {
    Ass,
    Vtt,
    Unsupported,
}

#[derive(Debug, Clone)]
enum CompressionMethod {
    Zlib,
    HeaderStrip(Vec<u8>),
    Unsupported,
}

#[derive(Debug, Clone)]
struct TrackCompression {
    scope: u64,
    method: CompressionMethod,
}

#[derive(Debug, Clone)]
struct SubtitleTrackEntry {
    track_number: u64,
    format: EmbeddedSubFormat,
    is_webvtt_block: bool,
    default_duration_ns: Option<u64>,
    compression: Option<TrackCompression>,
    ass_header: String,
    cues: BTreeSet<(u64, u64, String)>,
}

#[derive(Debug, Clone)]
struct PendingRawBlock {
    cluster_timestamp: u64,
    is_block_group: bool,
    payload: Vec<u8>,
}

struct SourceSubtitleState {
    timestamp_scale_ns: u64,
    tracks_ready: bool,
    not_ebml: bool,
    header_prefetch_started: bool,
    version: u64,
    subtitle_tracks: Vec<SubtitleTrackEntry>,
    track_num_to_ordinal: HashMap<u64, usize>,
    pending_blocks: VecDeque<PendingRawBlock>,
}

impl Default for SourceSubtitleState {
    fn default() -> Self {
        Self {
            timestamp_scale_ns: DEFAULT_TIMESTAMP_SCALE_NS,
            tracks_ready: false,
            not_ebml: false,
            header_prefetch_started: false,
            version: 0,
            subtitle_tracks: Vec::new(),
            track_num_to_ordinal: HashMap::new(),
            pending_blocks: VecDeque::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedSubtitleSnapshot {
    /// "pending" | "unchanged" | "ready" | "unsupported"
    pub status: String,
    pub version: u64,
    pub tracks_ready: bool,
    pub format: Option<String>,
    pub content: Option<String>,
    pub cue_count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrackLookup {
    UnknownTracksYet,
    Subtitle,
    NotSubtitle,
}

struct CacheInner {
    order: VecDeque<MkvStreamKey>,
    entries: HashMap<MkvStreamKey, SourceSubtitleState>,
}

pub struct MkvSubtitleCache {
    inner: Mutex<CacheInner>,
}

impl Default for MkvSubtitleCache {
    fn default() -> Self {
        Self::new()
    }
}

impl MkvSubtitleCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(CacheInner {
                order: VecDeque::new(),
                entries: HashMap::new(),
            }),
        }
    }

    fn with_entry_mut<R, F>(&self, key: &MkvStreamKey, f: F) -> Option<R>
    where
        F: FnOnce(&mut SourceSubtitleState) -> R,
    {
        let mut guard = self.inner.lock().ok()?;
        if !guard.entries.contains_key(key) {
            if guard.entries.len() >= MAX_CACHED_SOURCES {
                if let Some(oldest) = guard.order.pop_front() {
                    guard.entries.remove(&oldest);
                }
            }
            guard.order.push_back(key.clone());
            guard
                .entries
                .insert(key.clone(), SourceSubtitleState::default());
        } else if guard.order.back() != Some(key) {
            guard.order.retain(|k| k != key);
            guard.order.push_back(key.clone());
        }
        let state = guard.entries.get_mut(key)?;
        Some(f(state))
    }

    /// Returns true once if a background `bytes=0-524287` header prefetch should be launched
    /// (when a mid-stream Range request arrives and `Tracks` is not cached yet).
    pub fn should_start_header_prefetch(&self, key: &MkvStreamKey) -> bool {
        self.with_entry_mut(key, |entry| {
            if entry.tracks_ready || entry.not_ebml || entry.header_prefetch_started {
                false
            } else {
                entry.header_prefetch_started = true;
                true
            }
        })
        .unwrap_or(false)
    }

    fn mark_not_ebml(&self, key: &MkvStreamKey) {
        self.with_entry_mut(key, |entry| {
            if !entry.not_ebml {
                entry.not_ebml = true;
                entry.tracks_ready = true;
                entry.pending_blocks.clear();
                entry.version = entry.version.wrapping_add(1);
            }
        });
    }

    fn lookup_track(&self, key: &MkvStreamKey, track_num: u64) -> TrackLookup {
        let Ok(guard) = self.inner.lock() else {
            return TrackLookup::NotSubtitle;
        };
        let Some(entry) = guard.entries.get(key) else {
            return TrackLookup::UnknownTracksYet;
        };
        if entry.not_ebml {
            return TrackLookup::NotSubtitle;
        }
        if !entry.tracks_ready {
            return TrackLookup::UnknownTracksYet;
        }
        if let Some(&ord) = entry.track_num_to_ordinal.get(&track_num) {
            if entry
                .subtitle_tracks
                .get(ord)
                .is_some_and(|t| t.format != EmbeddedSubFormat::Unsupported)
            {
                return TrackLookup::Subtitle;
            }
        }
        TrackLookup::NotSubtitle
    }

    fn set_timestamp_scale(&self, key: &MkvStreamKey, scale_ns: u64) {
        let valid_scale = if scale_ns == 0 {
            DEFAULT_TIMESTAMP_SCALE_NS
        } else {
            scale_ns
        };
        self.with_entry_mut(key, |entry| {
            entry.timestamp_scale_ns = valid_scale;
        });
    }

    fn set_tracks(&self, key: &MkvStreamKey, tracks: Vec<SubtitleTrackEntry>) {
        self.with_entry_mut(key, |entry| {
            if !entry.tracks_ready {
                entry.track_num_to_ordinal.clear();
                for (idx, t) in tracks.iter().enumerate() {
                    entry.track_num_to_ordinal.insert(t.track_number, idx);
                }
                entry.subtitle_tracks = tracks;
                entry.tracks_ready = true;
                entry.version = entry.version.wrapping_add(1);

                let pending: Vec<PendingRawBlock> = entry.pending_blocks.drain(..).collect();
                for blk in pending {
                    ingest_raw_block(
                        entry,
                        blk.cluster_timestamp,
                        blk.is_block_group,
                        &blk.payload,
                    );
                }
            }
        });
    }

    fn ingest_block(
        &self,
        key: &MkvStreamKey,
        cluster_timestamp: u64,
        is_block_group: bool,
        payload: &[u8],
    ) {
        self.with_entry_mut(key, |entry| {
            if entry.not_ebml {
                return;
            }
            if !entry.tracks_ready {
                if payload.len() <= MAX_PENDING_BLOCK_BYTES
                    && entry.pending_blocks.len() < MAX_PENDING_RAW_BLOCKS
                {
                    entry.pending_blocks.push_back(PendingRawBlock {
                        cluster_timestamp,
                        is_block_group,
                        payload: payload.to_vec(),
                    });
                }
                return;
            }
            ingest_raw_block(entry, cluster_timestamp, is_block_group, payload);
        });
    }

    pub fn get_snapshot(
        &self,
        account_id: &str,
        item_id: &str,
        media_source_id: &str,
        sub_ordinal: usize,
        since_version: Option<u64>,
    ) -> EmbeddedSubtitleSnapshot {
        let key = MkvStreamKey::new(account_id, item_id, media_source_id);
        let Ok(guard) = self.inner.lock() else {
            return EmbeddedSubtitleSnapshot {
                status: "pending".into(),
                version: 0,
                tracks_ready: false,
                format: None,
                content: None,
                cue_count: 0,
            };
        };
        let Some(entry) = guard.entries.get(&key) else {
            return EmbeddedSubtitleSnapshot {
                status: "pending".into(),
                version: 0,
                tracks_ready: false,
                format: None,
                content: None,
                cue_count: 0,
            };
        };
        if !entry.tracks_ready {
            return EmbeddedSubtitleSnapshot {
                status: "pending".into(),
                version: entry.version,
                tracks_ready: false,
                format: None,
                content: None,
                cue_count: 0,
            };
        }
        if entry.not_ebml {
            return EmbeddedSubtitleSnapshot {
                status: "unsupported".into(),
                version: entry.version,
                tracks_ready: true,
                format: None,
                content: None,
                cue_count: 0,
            };
        }
        let Some(track) = entry.subtitle_tracks.get(sub_ordinal) else {
            return EmbeddedSubtitleSnapshot {
                status: "unsupported".into(),
                version: entry.version,
                tracks_ready: true,
                format: None,
                content: None,
                cue_count: 0,
            };
        };

        let format_str = match track.format {
            EmbeddedSubFormat::Ass => "ass",
            EmbeddedSubFormat::Vtt => "vtt",
            EmbeddedSubFormat::Unsupported => {
                return EmbeddedSubtitleSnapshot {
                    status: "unsupported".into(),
                    version: entry.version,
                    tracks_ready: true,
                    format: None,
                    content: None,
                    cue_count: 0,
                };
            }
        };

        if since_version == Some(entry.version) {
            return EmbeddedSubtitleSnapshot {
                status: "unchanged".into(),
                version: entry.version,
                tracks_ready: true,
                format: Some(format_str.into()),
                content: None,
                cue_count: track.cues.len(),
            };
        }

        let content = render_track_document(track);
        EmbeddedSubtitleSnapshot {
            status: "ready".into(),
            version: entry.version,
            tracks_ready: true,
            format: Some(format_str.into()),
            content: Some(content),
            cue_count: track.cues.len(),
        }
    }
}

fn render_track_document(track: &SubtitleTrackEntry) -> String {
    match track.format {
        EmbeddedSubFormat::Ass => {
            let mut out = String::with_capacity(track.ass_header.len() + track.cues.len() * 80 + 128);
            if !track.ass_header.is_empty() {
                out.push_str(&track.ass_header);
                out.push_str("\n\n");
            } else {
                out.push_str("[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n");
            }
            out.push_str(
                "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
            );
            for (_, _, line) in &track.cues {
                out.push_str(line);
                out.push('\n');
            }
            out
        }
        EmbeddedSubFormat::Vtt => {
            let mut out = String::with_capacity(track.cues.len() * 64 + 16);
            out.push_str("WEBVTT\n\n");
            for (_, _, cue_block) in &track.cues {
                out.push_str(cue_block);
                out.push_str("\n\n");
            }
            out
        }
        EmbeddedSubFormat::Unsupported => String::new(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VintResult<T> {
    Ok(T, usize),
    Incomplete,
    Invalid,
}

fn read_vint_id(data: &[u8]) -> VintResult<u32> {
    let Some(&b0) = data.first() else {
        return VintResult::Incomplete;
    };
    if b0 == 0 {
        return VintResult::Invalid;
    }
    let width = (b0.leading_zeros() as usize) + 1;
    if width > 4 {
        return VintResult::Invalid;
    }
    if data.len() < width {
        return VintResult::Incomplete;
    }
    let mut id = b0 as u32;
    for &b in &data[1..width] {
        id = (id << 8) | (b as u32);
    }
    let data_mask = (1u32 << (7 * width)) - 1;
    if (id & data_mask) == data_mask || (id & data_mask) == 0 {
        return VintResult::Invalid;
    }
    VintResult::Ok(id, width)
}

fn read_vint_size(data: &[u8]) -> VintResult<Option<u64>> {
    let Some(&b0) = data.first() else {
        return VintResult::Incomplete;
    };
    if b0 == 0 {
        return VintResult::Invalid;
    }
    let width = (b0.leading_zeros() as usize) + 1;
    if width > 8 {
        return VintResult::Invalid;
    }
    if data.len() < width {
        return VintResult::Incomplete;
    }
    let mask = if width == 8 {
        0
    } else {
        (1u64 << (8 - width)) - 1
    };
    let mut val = (b0 as u64) & mask;
    for &b in &data[1..width] {
        val = (val << 8) | (b as u64);
    }
    let all_ones = (1u64 << (7 * width)) - 1;
    if val == all_ones {
        VintResult::Ok(None, width)
    } else {
        VintResult::Ok(Some(val), width)
    }
}

fn read_vint_number(data: &[u8]) -> VintResult<u64> {
    match read_vint_size(data) {
        VintResult::Ok(Some(v), len) => VintResult::Ok(v, len),
        VintResult::Ok(None, _) | VintResult::Invalid => VintResult::Invalid,
        VintResult::Incomplete => VintResult::Incomplete,
    }
}

fn read_ebml_uint(bytes: &[u8]) -> u64 {
    let mut val = 0u64;
    for &b in bytes.iter().take(8) {
        val = (val << 8) | (b as u64);
    }
    val
}

fn is_top_level_segment_id(id: u32) -> bool {
    matches!(
        id,
        ID_SEEK_HEAD
            | ID_INFO
            | ID_TRACKS
            | ID_CHAPTERS
            | ID_CLUSTER
            | ID_CUES
            | ID_ATTACHMENTS
            | ID_TAGS
    )
}

fn is_valid_cluster_first_child_byte(b: u8) -> bool {
    // Timestamp (0xE7), SimpleBlock (0xA3), BlockGroup (0xA0), PrevSize (0xAB),
    // Position (0xA7), CRC-32 (0xBF), Void (0xEC), EncryptedBlock (0xAF), SilentTracks (0x5854 -> 0x58)
    matches!(
        b,
        0xE7 | 0xA3 | 0xA0 | 0xAB | 0xA7 | 0xBF | 0xEC | 0xAF | 0x58
    )
}

fn decode_text_bytes(raw: &[u8]) -> String {
    if raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(&raw[3..]).into_owned()
    } else if raw.starts_with(&[0xFF, 0xFE]) {
        let units: Vec<u16> = raw[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else if raw.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = raw[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(raw).into_owned()
    }
}

fn decompress_payload(
    raw: &[u8],
    compression: Option<&TrackCompression>,
    required_scope_bit: u64,
) -> Option<Vec<u8>> {
    let Some(comp) = compression else {
        return Some(raw.to_vec());
    };
    if (comp.scope & required_scope_bit) == 0 {
        return Some(raw.to_vec());
    }
    match &comp.method {
        CompressionMethod::Zlib => {
            let decoder = ZlibDecoder::new(raw);
            let mut out = Vec::new();
            if decoder
                .take((MAX_DECOMPRESSED_BYTES + 1) as u64)
                .read_to_end(&mut out)
                .is_err()
                || out.len() > MAX_DECOMPRESSED_BYTES
            {
                return None;
            }
            Some(out)
        }
        CompressionMethod::HeaderStrip(prefix) => {
            if prefix.len().saturating_add(raw.len()) > MAX_DECOMPRESSED_BYTES {
                return None;
            }
            let mut out = Vec::with_capacity(prefix.len() + raw.len());
            out.extend_from_slice(prefix);
            out.extend_from_slice(raw);
            Some(out)
        }
        CompressionMethod::Unsupported => None,
    }
}

fn sanitize_ass_codec_private(raw: &[u8], compression: Option<&TrackCompression>) -> String {
    let Some(decoded_bytes) = decompress_payload(raw, compression, 2) else {
        return String::new();
    };
    let text = decode_text_bytes(&decoded_bytes);
    let trimmed = text.trim_matches('\0').replace("\r\n", "\n").replace('\r', "\n");
    let mut kept = Vec::new();
    for line in trimmed.lines() {
        if line.trim().eq_ignore_ascii_case("[events]") {
            break;
        }
        kept.push(line);
    }
    kept.join("\n").trim().to_string()
}

fn parse_info_timestamp_scale(body: &[u8]) -> Option<u64> {
    let mut pos = 0;
    while pos < body.len() {
        let VintResult::Ok(id, id_len) = read_vint_id(&body[pos..]) else {
            break;
        };
        let VintResult::Ok(Some(sz), sz_len) = read_vint_size(&body[pos + id_len..]) else {
            break;
        };
        let start = pos + id_len + sz_len;
        let end = start.saturating_add(sz as usize);
        if end > body.len() {
            break;
        }
        if id == ID_TIMESTAMP_SCALE {
            let scale = read_ebml_uint(&body[start..end]);
            if scale > 0 {
                return Some(scale);
            }
        }
        pos = end;
    }
    None
}

fn parse_content_encodings(body: &[u8]) -> Option<TrackCompression> {
    let mut pos = 0;
    while pos < body.len() {
        let VintResult::Ok(id, id_len) = read_vint_id(&body[pos..]) else {
            break;
        };
        let VintResult::Ok(Some(sz), sz_len) = read_vint_size(&body[pos + id_len..]) else {
            break;
        };
        let start = pos + id_len + sz_len;
        let end = start.saturating_add(sz as usize);
        if end > body.len() {
            break;
        }
        if id == ID_CONTENT_ENCODING {
            if let Some(comp) = parse_single_content_encoding(&body[start..end]) {
                return Some(comp);
            }
        }
        pos = end;
    }
    None
}

fn parse_single_content_encoding(body: &[u8]) -> Option<TrackCompression> {
    let mut scope: u64 = 1;
    let mut enc_type: u64 = 0;
    let mut comp_body: Option<&[u8]> = None;

    let mut pos = 0;
    while pos < body.len() {
        let VintResult::Ok(id, id_len) = read_vint_id(&body[pos..]) else {
            break;
        };
        let VintResult::Ok(Some(sz), sz_len) = read_vint_size(&body[pos + id_len..]) else {
            break;
        };
        let start = pos + id_len + sz_len;
        let end = start.saturating_add(sz as usize);
        if end > body.len() {
            break;
        }
        match id {
            ID_CONTENT_ENCODING_SCOPE => scope = read_ebml_uint(&body[start..end]),
            ID_CONTENT_ENCODING_TYPE => enc_type = read_ebml_uint(&body[start..end]),
            ID_CONTENT_COMPRESSION => comp_body = Some(&body[start..end]),
            _ => {}
        }
        pos = end;
    }

    if enc_type != 0 {
        return Some(TrackCompression {
            scope,
            method: CompressionMethod::Unsupported,
        });
    }

    let comp_bytes = comp_body?;
    // Per Matroska spec, ContentCompAlgo defaults to 0 (zlib) when omitted inside ContentCompression.
    let mut algo: u64 = 0;
    let mut settings: Vec<u8> = Vec::new();
    let mut cpos = 0;
    while cpos < comp_bytes.len() {
        let VintResult::Ok(id, id_len) = read_vint_id(&comp_bytes[cpos..]) else {
            break;
        };
        let VintResult::Ok(Some(sz), sz_len) = read_vint_size(&comp_bytes[cpos + id_len..]) else {
            break;
        };
        let start = cpos + id_len + sz_len;
        let end = start.saturating_add(sz as usize);
        if end > comp_bytes.len() {
            break;
        }
        match id {
            ID_CONTENT_COMP_ALGO => algo = read_ebml_uint(&comp_bytes[start..end]),
            ID_CONTENT_COMP_SETTINGS => settings = comp_bytes[start..end].to_vec(),
            _ => {}
        }
        cpos = end;
    }

    let method = match algo {
        0 => CompressionMethod::Zlib,
        3 => CompressionMethod::HeaderStrip(settings),
        _ => CompressionMethod::Unsupported,
    };
    Some(TrackCompression { scope, method })
}

fn parse_tracks_element(body: &[u8]) -> Vec<SubtitleTrackEntry> {
    let mut sub_tracks = Vec::new();
    let mut pos = 0;
    while pos < body.len() {
        let VintResult::Ok(id, id_len) = read_vint_id(&body[pos..]) else {
            break;
        };
        let VintResult::Ok(Some(sz), sz_len) = read_vint_size(&body[pos + id_len..]) else {
            break;
        };
        let start = pos + id_len + sz_len;
        let end = start.saturating_add(sz as usize);
        if end > body.len() {
            break;
        }
        if id == ID_TRACK_ENTRY {
            if let Some(sub) = parse_track_entry(&body[start..end]) {
                sub_tracks.push(sub);
            }
        }
        pos = end;
    }
    sub_tracks
}

fn parse_track_entry(body: &[u8]) -> Option<SubtitleTrackEntry> {
    let mut track_number: Option<u64> = None;
    let mut track_type: Option<u64> = None;
    let mut default_duration_ns: Option<u64> = None;
    let mut codec_id = String::new();
    let mut codec_private: Option<&[u8]> = None;
    let mut compression: Option<TrackCompression> = None;

    let mut pos = 0;
    while pos < body.len() {
        let VintResult::Ok(id, id_len) = read_vint_id(&body[pos..]) else {
            break;
        };
        let VintResult::Ok(Some(sz), sz_len) = read_vint_size(&body[pos + id_len..]) else {
            break;
        };
        let start = pos + id_len + sz_len;
        let end = start.saturating_add(sz as usize);
        if end > body.len() {
            break;
        }
        let val = &body[start..end];
        match id {
            ID_TRACK_NUMBER => track_number = Some(read_ebml_uint(val)),
            ID_TRACK_TYPE => track_type = Some(read_ebml_uint(val)),
            ID_DEFAULT_DURATION => {
                let d = read_ebml_uint(val);
                if d > 0 {
                    default_duration_ns = Some(d);
                }
            }
            ID_CODEC_ID => {
                codec_id = String::from_utf8_lossy(val)
                    .trim_matches('\0')
                    .trim()
                    .to_ascii_uppercase();
            }
            ID_CODEC_PRIVATE => codec_private = Some(val),
            ID_CONTENT_ENCODINGS => compression = parse_content_encodings(val),
            _ => {}
        }
        pos = end;
    }

    if track_type != Some(TRACK_TYPE_SUBTITLE) {
        return None;
    }
    let track_number = track_number?;

    let is_uncompressed_or_supported = !matches!(
        compression.as_ref().map(|c| &c.method),
        Some(CompressionMethod::Unsupported)
    );

    let (format, is_webvtt_block) = if !is_uncompressed_or_supported {
        (EmbeddedSubFormat::Unsupported, false)
    } else if matches!(
        codec_id.as_str(),
        "S_TEXT/ASS" | "S_TEXT/SSA" | "S_ASS" | "S_SSA"
    ) {
        (EmbeddedSubFormat::Ass, false)
    } else if codec_id == "S_TEXT/WEBVTT" {
        (EmbeddedSubFormat::Vtt, true)
    } else if matches!(
        codec_id.as_str(),
        "S_TEXT/UTF8" | "S_UTF8" | "S_TEXT/ASCII"
    ) {
        (EmbeddedSubFormat::Vtt, false)
    } else {
        (EmbeddedSubFormat::Unsupported, false)
    };

    let ass_header = if format == EmbeddedSubFormat::Ass {
        codec_private
            .map(|cp| sanitize_ass_codec_private(cp, compression.as_ref()))
            .unwrap_or_default()
    } else {
        String::new()
    };

    Some(SubtitleTrackEntry {
        track_number,
        format,
        is_webvtt_block,
        default_duration_ns,
        compression,
        ass_header,
        cues: BTreeSet::new(),
    })
}

fn extract_block_frames<'a>(block_data: &'a [u8]) -> Option<(u64, i16, Vec<&'a [u8]>)> {
    let VintResult::Ok(track_num, track_len) = read_vint_number(block_data) else {
        return None;
    };
    if block_data.len() < track_len + 3 {
        return None;
    }
    let rel_ts = i16::from_be_bytes([block_data[track_len], block_data[track_len + 1]]);
    let flags = block_data[track_len + 2];
    let lacing = (flags >> 1) & 0x03;
    let payload = &block_data[track_len + 3..];

    if lacing == 0 {
        return Some((track_num, rel_ts, vec![payload]));
    }
    if payload.is_empty() {
        return None;
    }
    let frame_count = (payload[0] as usize) + 1;
    let mut cursor = 1usize;
    let mut sizes = Vec::with_capacity(frame_count);

    match lacing {
        // Xiph lacing (0b01)
        1 => {
            let mut sum = 0usize;
            for _ in 0..frame_count.saturating_sub(1) {
                let mut sz = 0usize;
                loop {
                    let &b = payload.get(cursor)?;
                    cursor += 1;
                    sz = sz.saturating_add(b as usize);
                    if b < 255 {
                        break;
                    }
                }
                sizes.push(sz);
                sum = sum.saturating_add(sz);
            }
            let rem = payload.len().checked_sub(cursor)?.checked_sub(sum)?;
            sizes.push(rem);
        }
        // Fixed-size lacing (0b10)
        2 => {
            let rem = payload.len().checked_sub(cursor)?;
            if rem % frame_count != 0 {
                return None;
            }
            let each = rem / frame_count;
            sizes.resize(frame_count, each);
        }
        // EBML lacing (0b11)
        3 => {
            let VintResult::Ok(first_sz, first_len) = read_vint_number(&payload[cursor..]) else {
                return None;
            };
            cursor += first_len;
            let mut prev = first_sz as i64;
            if prev < 0 {
                return None;
            }
            let mut sum = prev as usize;
            sizes.push(prev as usize);

            for _ in 1..frame_count.saturating_sub(1) {
                let VintResult::Ok(raw_diff, d_len) = read_vint_number(&payload[cursor..]) else {
                    return None;
                };
                cursor += d_len;
                let bias = (1i64 << (7 * d_len - 1)) - 1;
                let diff = (raw_diff as i64) - bias;
                prev = prev.checked_add(diff)?;
                if prev < 0 {
                    return None;
                }
                sizes.push(prev as usize);
                sum = sum.saturating_add(prev as usize);
            }
            if frame_count > 1 {
                let rem = payload.len().checked_sub(cursor)?.checked_sub(sum)?;
                sizes.push(rem);
            }
        }
        _ => return None,
    }

    let mut frames = Vec::with_capacity(frame_count);
    for sz in sizes {
        let end = cursor.checked_add(sz)?;
        frames.push(payload.get(cursor..end)?);
        cursor = end;
    }
    Some((track_num, rel_ts, frames))
}

fn format_ass_time(ms: u64) -> String {
    let cs_total = (ms + 5) / 10;
    let cs = cs_total % 100;
    let sec_total = cs_total / 100;
    let secs = sec_total % 60;
    let min_total = sec_total / 60;
    let mins = min_total % 60;
    let hours = min_total / 60;
    format!("{}:{:02}:{:02}.{:02}", hours, mins, secs, cs)
}

fn format_vtt_time(ms: u64) -> String {
    let millis = ms % 1000;
    let sec_total = ms / 1000;
    let secs = sec_total % 60;
    let min_total = sec_total / 60;
    let mins = min_total % 60;
    let hours = min_total / 60;
    format!("{:02}:{:02}:{:02}.{:03}", hours, mins, secs, millis)
}

fn build_ass_dialogue_line(raw_block_text: &str, start_ms: u64, end_ms: u64) -> Option<String> {
    let cleaned = raw_block_text
        .trim_matches('\0')
        .trim_end_matches(['\r', '\n']);
    if cleaned.trim().is_empty() {
        return None;
    }
    let single_line = cleaned.replace("\r\n", "\\N").replace(['\r', '\n'], "\\N");
    if single_line
        .trim_start()
        .get(..9)
        .is_some_and(|p| p.eq_ignore_ascii_case("dialogue:"))
    {
        return Some(single_line.trim_start().to_string());
    }

    let start_str = format_ass_time(start_ms);
    let end_str = format_ass_time(end_ms);

    // Matroska S_TEXT/ASS & S_TEXT/SSA block format:
    // ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
    if let Some((_read_order, after_first)) = single_line.split_once(',') {
        if let Some((raw_layer, rest)) = after_first.split_once(',') {
            if rest.matches(',').count() >= 6 {
                let trimmed_layer = raw_layer.trim();
                let layer = if let Some(stripped) = trimmed_layer
                    .strip_prefix("Marked=")
                    .or_else(|| trimmed_layer.strip_prefix("marked="))
                {
                    stripped.trim()
                } else if trimmed_layer.bytes().all(|b| b.is_ascii_digit())
                    && !trimmed_layer.is_empty()
                {
                    trimmed_layer
                } else {
                    "0"
                };
                return Some(format!(
                    "Dialogue: {},{},{},{}",
                    layer, start_str, end_str, rest
                ));
            }
        }
    }

    Some(format!(
        "Dialogue: 0,{},{},Default,,0,0,0,,{}",
        start_str, end_str, single_line
    ))
}

fn build_vtt_cue_block(
    raw_block_text: &str,
    start_ms: u64,
    end_ms: u64,
    is_webvtt_block: bool,
) -> Option<String> {
    let cleaned = raw_block_text
        .trim_matches('\0')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    if cleaned.trim().is_empty() {
        return None;
    }

    let (settings, body) = if is_webvtt_block {
        let mut parts = cleaned.splitn(3, '\n');
        let first = parts.next().unwrap_or("");
        let second = parts.next();
        let third = parts.next();
        if let (Some(sec), Some(rest)) = (second, third) {
            (sec.trim(), rest.trim())
        } else {
            ("", first.trim())
        }
    } else {
        ("", cleaned.trim())
    };

    if body.is_empty() {
        return None;
    }
    let safe_body = body.replace("\n\n", "\n");
    let start_str = format_vtt_time(start_ms);
    let end_str = format_vtt_time(end_ms);
    if settings.is_empty() {
        Some(format!("{} --> {}\n{}", start_str, end_str, safe_body))
    } else {
        Some(format!(
            "{} --> {} {}\n{}",
            start_str, end_str, settings, safe_body
        ))
    }
}

fn ingest_raw_block(
    entry: &mut SourceSubtitleState,
    cluster_timestamp: u64,
    is_block_group: bool,
    payload: &[u8],
) {
    let (block_bytes, block_duration_ticks) = if is_block_group {
        let mut blk: Option<&[u8]> = None;
        let mut dur: Option<u64> = None;
        let mut pos = 0;
        while pos < payload.len() {
            let VintResult::Ok(id, id_len) = read_vint_id(&payload[pos..]) else {
                break;
            };
            let VintResult::Ok(Some(sz), sz_len) = read_vint_size(&payload[pos + id_len..]) else {
                break;
            };
            let start = pos + id_len + sz_len;
            let end = start.saturating_add(sz as usize);
            if end > payload.len() {
                break;
            }
            match id {
                ID_BLOCK => blk = Some(&payload[start..end]),
                ID_BLOCK_DURATION => dur = Some(read_ebml_uint(&payload[start..end])),
                _ => {}
            }
            pos = end;
        }
        let Some(b) = blk else {
            return;
        };
        (b, dur)
    } else {
        (payload, None)
    };

    let Some((track_num, rel_ts, frames)) = extract_block_frames(block_bytes) else {
        return;
    };
    let Some(&ordinal) = entry.track_num_to_ordinal.get(&track_num) else {
        return;
    };
    let scale_ns = entry.timestamp_scale_ns;
    let Some(track) = entry.subtitle_tracks.get_mut(ordinal) else {
        return;
    };
    if track.format == EmbeddedSubFormat::Unsupported || track.cues.len() >= MAX_CUES_PER_TRACK {
        return;
    }

    let abs_ticks = (cluster_timestamp as i128) + (rel_ts as i128);
    let clamped_ticks = if abs_ticks < 0 { 0u128 } else { abs_ticks as u128 };
    let start_ms = ((clamped_ticks * (scale_ns as u128)) / 1_000_000) as u64;

    let dur_ms = match block_duration_ticks {
        Some(0) => return,
        Some(ticks) => (((ticks as u128) * (scale_ns as u128)) / 1_000_000) as u64,
        None => track
            .default_duration_ns
            .map(|ns| ns / 1_000_000)
            .filter(|&ms| ms > 0)
            .unwrap_or(FALLBACK_CUE_DURATION_MS),
    };
    let end_ms = start_ms.saturating_add(dur_ms.max(50));

    let mut added = false;
    for frame in frames {
        if track.cues.len() >= MAX_CUES_PER_TRACK {
            break;
        }
        let Some(decompressed) = decompress_payload(frame, track.compression.as_ref(), 1) else {
            continue;
        };
        let text = decode_text_bytes(&decompressed);
        let formatted = match track.format {
            EmbeddedSubFormat::Ass => build_ass_dialogue_line(&text, start_ms, end_ms),
            EmbeddedSubFormat::Vtt => {
                build_vtt_cue_block(&text, start_ms, end_ms, track.is_webvtt_block)
            }
            EmbeddedSubFormat::Unsupported => None,
        };
        if let Some(line) = formatted {
            if track.cues.insert((start_ms, end_ms, line)) {
                added = true;
            }
        }
    }

    if added {
        entry.version = entry.version.wrapping_add(1);
    }
}

#[derive(Debug)]
enum ParserPhase {
    Disabled,
    SyncCluster,
    ReadHeader,
    PeekSimpleBlockTrack { elem_size: u64 },
    ReadBody { id: u32, remaining: usize },
    Skip(u64),
}

/// Streaming Matroska/WebM EBML subtitle tap that inspects byte chunks in place
/// without buffering video frames or attachments.
pub struct MkvStreamParser {
    cache: Arc<MkvSubtitleCache>,
    key: MkvStreamKey,
    from_start: bool,
    checked_magic: bool,
    in_cluster: bool,
    cluster_remaining: Option<u64>,
    cluster_timestamp: u64,
    phase: ParserPhase,
    buf: Vec<u8>,
    body_buf: Vec<u8>,
}

impl MkvStreamParser {
    pub fn new(cache: Arc<MkvSubtitleCache>, key: MkvStreamKey, range_start: u64) -> Self {
        let from_start = range_start == 0;
        Self {
            cache,
            key,
            from_start,
            checked_magic: false,
            in_cluster: false,
            cluster_remaining: None,
            cluster_timestamp: 0,
            phase: if from_start {
                ParserPhase::ReadHeader
            } else {
                ParserPhase::SyncCluster
            },
            buf: Vec::with_capacity(64),
            body_buf: Vec::new(),
        }
    }

    fn advance_cluster(&mut self, consumed: u64) {
        if self.in_cluster {
            if let Some(rem) = self.cluster_remaining.as_mut() {
                *rem = rem.saturating_sub(consumed);
            }
        }
    }

    fn maybe_finish_cluster(&mut self) {
        if self.in_cluster && self.cluster_remaining == Some(0) {
            self.in_cluster = false;
            self.cluster_remaining = None;
        }
    }

    fn enter_sync_cluster(&mut self, drain_one: bool) {
        self.in_cluster = false;
        self.cluster_remaining = None;
        self.body_buf.clear();
        if drain_one && !self.buf.is_empty() {
            self.buf.drain(..1);
        }
        self.phase = ParserPhase::SyncCluster;
    }

    fn finish_body(&mut self, id: u32) {
        let payload = std::mem::take(&mut self.body_buf);
        match id {
            ID_INFO => {
                if let Some(scale) = parse_info_timestamp_scale(&payload) {
                    self.cache.set_timestamp_scale(&self.key, scale);
                }
            }
            ID_TRACKS => {
                let tracks = parse_tracks_element(&payload);
                self.cache.set_tracks(&self.key, tracks);
            }
            ID_CLUSTER_TIMESTAMP => {
                self.cluster_timestamp = read_ebml_uint(&payload);
            }
            ID_BLOCK_GROUP => {
                self.cache
                    .ingest_block(&self.key, self.cluster_timestamp, true, &payload);
            }
            ID_SIMPLE_BLOCK => {
                self.cache
                    .ingest_block(&self.key, self.cluster_timestamp, false, &payload);
            }
            _ => {}
        }
        self.maybe_finish_cluster();
        self.phase = ParserPhase::ReadHeader;
    }

    fn start_read_body(&mut self, id: u32, size: usize) {
        self.body_buf.clear();
        if size == 0 {
            self.finish_body(id);
        } else {
            self.body_buf.reserve(size.min(64 * 1024));
            self.phase = ParserPhase::ReadBody {
                id,
                remaining: size,
            };
        }
    }

    pub fn push_chunk(&mut self, mut input: &[u8]) {
        loop {
            match self.phase {
                ParserPhase::Disabled => return,

                ParserPhase::Skip(mut rem) => {
                    if !self.buf.is_empty() && rem > 0 {
                        let take = (rem.min(self.buf.len() as u64)) as usize;
                        self.buf.drain(..take);
                        rem -= take as u64;
                        self.advance_cluster(take as u64);
                    }
                    if !input.is_empty() && rem > 0 {
                        let take = (rem.min(input.len() as u64)) as usize;
                        input = &input[take..];
                        rem -= take as u64;
                        self.advance_cluster(take as u64);
                    }
                    if rem == 0 {
                        self.maybe_finish_cluster();
                        self.phase = ParserPhase::ReadHeader;
                    } else {
                        self.phase = ParserPhase::Skip(rem);
                        return;
                    }
                }

                ParserPhase::ReadBody { id, mut remaining } => {
                    if !self.buf.is_empty() && remaining > 0 {
                        let take = remaining.min(self.buf.len());
                        self.body_buf.extend_from_slice(&self.buf[..take]);
                        self.buf.drain(..take);
                        remaining -= take;
                        self.advance_cluster(take as u64);
                    }
                    if !input.is_empty() && remaining > 0 {
                        let take = remaining.min(input.len());
                        self.body_buf.extend_from_slice(&input[..take]);
                        input = &input[take..];
                        remaining -= take;
                        self.advance_cluster(take as u64);
                    }
                    if remaining == 0 {
                        self.finish_body(id);
                    } else {
                        self.phase = ParserPhase::ReadBody { id, remaining };
                        return;
                    }
                }

                ParserPhase::PeekSimpleBlockTrack { elem_size } => {
                    let needed = (elem_size.min(8)) as usize;
                    if self.buf.len() < needed && !input.is_empty() {
                        let take = (needed - self.buf.len()).min(input.len());
                        self.buf.extend_from_slice(&input[..take]);
                        input = &input[take..];
                    }
                    match read_vint_number(&self.buf) {
                        VintResult::Incomplete => {
                            if self.buf.len() as u64 >= elem_size {
                                self.enter_sync_cluster(true);
                                continue;
                            }
                            return;
                        }
                        VintResult::Invalid => {
                            self.enter_sync_cluster(true);
                            continue;
                        }
                        VintResult::Ok(track_num, track_len) => {
                            if (track_len as u64) > elem_size {
                                self.enter_sync_cluster(true);
                                continue;
                            }
                            let lookup = self.cache.lookup_track(&self.key, track_num);
                            let should_buffer = match lookup {
                                TrackLookup::Subtitle => elem_size <= MAX_BLOCK_BYTES,
                                TrackLookup::UnknownTracksYet => {
                                    elem_size <= MAX_PENDING_BLOCK_BYTES as u64
                                }
                                TrackLookup::NotSubtitle => false,
                            };
                            if should_buffer {
                                let total = elem_size as usize;
                                self.body_buf.clear();
                                self.body_buf.reserve(total.min(16 * 1024));
                                self.body_buf.extend_from_slice(&self.buf[..track_len]);
                                self.buf.drain(..track_len);
                                self.advance_cluster(track_len as u64);
                                let rem = total - track_len;
                                if rem == 0 {
                                    self.finish_body(ID_SIMPLE_BLOCK);
                                } else {
                                    self.phase = ParserPhase::ReadBody {
                                        id: ID_SIMPLE_BLOCK,
                                        remaining: rem,
                                    };
                                }
                            } else {
                                self.buf.drain(..track_len);
                                self.advance_cluster(track_len as u64);
                                self.phase = ParserPhase::Skip(elem_size - (track_len as u64));
                            }
                        }
                    }
                }

                ParserPhase::SyncCluster => {
                    const CLUSTER_MAGIC: [u8; 4] = [0x1F, 0x43, 0xB6, 0x75];
                    // If buf has residual bytes from previous chunk, try matching across boundary first.
                    if !self.buf.is_empty() && !input.is_empty() {
                        let fill = (16usize.saturating_sub(self.buf.len())).min(input.len());
                        self.buf.extend_from_slice(&input[..fill]);
                        input = &input[fill..];
                    }

                    if let Some(pos) = find_subslice(&self.buf, &CLUSTER_MAGIC) {
                        if pos > 0 {
                            self.buf.drain(..pos);
                        }
                        if self.buf.len() < 13 && !input.is_empty() {
                            let fill = (13 - self.buf.len()).min(input.len());
                            self.buf.extend_from_slice(&input[..fill]);
                            input = &input[fill..];
                        }
                        match read_vint_size(&self.buf[4..]) {
                            VintResult::Incomplete => return,
                            VintResult::Invalid => {
                                self.buf.drain(..1);
                                continue;
                            }
                            VintResult::Ok(cluster_size, size_len) => {
                                let hdr_len = 4 + size_len;
                                if cluster_size == Some(0) {
                                    self.buf.drain(..hdr_len);
                                    continue;
                                }
                                if self.buf.len() <= hdr_len {
                                    if input.is_empty() {
                                        return;
                                    }
                                    self.buf.push(input[0]);
                                    input = &input[1..];
                                }
                                if !is_valid_cluster_first_child_byte(self.buf[hdr_len]) {
                                    self.buf.drain(..1);
                                    continue;
                                }
                                self.buf.drain(..hdr_len);
                                self.in_cluster = true;
                                self.cluster_remaining = cluster_size;
                                self.cluster_timestamp = 0;
                                self.phase = ParserPhase::ReadHeader;
                                continue;
                            }
                        }
                    }

                    // Keep at most last 3 bytes of self.buf if no full magic matched in self.buf.
                    if self.buf.len() > 3 {
                        let drop_n = self.buf.len() - 3;
                        self.buf.drain(..drop_n);
                    }
                    if input.is_empty() {
                        return;
                    }

                    // Check boundary between trailing 1..=3 bytes in self.buf and start of input.
                    if !self.buf.is_empty() {
                        let take = (13 - self.buf.len()).min(input.len());
                        self.buf.extend_from_slice(&input[..take]);
                        input = &input[take..];
                        if find_subslice(&self.buf, &CLUSTER_MAGIC).is_some() {
                            continue;
                        }
                        if self.buf.len() > 3 {
                            let drop_n = self.buf.len() - 3;
                            self.buf.drain(..drop_n);
                        }
                        if input.is_empty() {
                            return;
                        }
                    }

                    // Fast scan directly over input without copying!
                    if let Some(pos) = find_subslice(input, &CLUSTER_MAGIC) {
                        self.buf.clear();
                        input = &input[pos..];
                        let take = input.len().min(13);
                        self.buf.extend_from_slice(&input[..take]);
                        input = &input[take..];
                        continue;
                    } else {
                        self.buf.clear();
                        let tail_start = input.len().saturating_sub(3);
                        self.buf.extend_from_slice(&input[tail_start..]);
                        return;
                    }
                }

                ParserPhase::ReadHeader => {
                    self.maybe_finish_cluster();
                    if self.buf.len() < 12 && !input.is_empty() {
                        let take = (12 - self.buf.len()).min(input.len());
                        self.buf.extend_from_slice(&input[..take]);
                        input = &input[take..];
                    }
                    if self.buf.is_empty() {
                        return;
                    }

                    if self.from_start && !self.checked_magic {
                        if self.buf.len() < 4 {
                            return;
                        }
                        let VintResult::Ok(first_id, _) = read_vint_id(&self.buf) else {
                            self.cache.mark_not_ebml(&self.key);
                            self.phase = ParserPhase::Disabled;
                            return;
                        };
                        if first_id != ID_EBML {
                            self.cache.mark_not_ebml(&self.key);
                            self.phase = ParserPhase::Disabled;
                            return;
                        }
                        self.checked_magic = true;
                    }

                    let id_res = read_vint_id(&self.buf);
                    let (id, id_len) = match id_res {
                        VintResult::Incomplete => return,
                        VintResult::Invalid => {
                            self.enter_sync_cluster(true);
                            continue;
                        }
                        VintResult::Ok(id, len) => (id, len),
                    };

                    let (opt_size, size_len) = match read_vint_size(&self.buf[id_len..]) {
                        VintResult::Incomplete => return,
                        VintResult::Invalid => {
                            self.enter_sync_cluster(true);
                            continue;
                        }
                        VintResult::Ok(sz, len) => (sz, len),
                    };

                    let hdr_len = id_len + size_len;
                    if self.in_cluster {
                        if self.cluster_remaining.is_none() && is_top_level_segment_id(id) {
                            self.in_cluster = false;
                        } else if let Some(rem) = self.cluster_remaining {
                            if (hdr_len as u64) > rem {
                                self.enter_sync_cluster(true);
                                continue;
                            }
                            if let Some(sz) = opt_size {
                                if (hdr_len as u64).saturating_add(sz) > rem {
                                    self.enter_sync_cluster(true);
                                    continue;
                                }
                            }
                        }
                    }

                    self.buf.drain(..hdr_len);
                    if self.in_cluster && id != ID_CLUSTER {
                        self.advance_cluster(hdr_len as u64);
                    }

                    match id {
                        ID_SEGMENT if !self.in_cluster => {
                            // Descend directly into Segment children.
                        }
                        ID_CLUSTER => {
                            self.in_cluster = true;
                            self.cluster_remaining = opt_size;
                            self.cluster_timestamp = 0;
                        }
                        ID_INFO if !self.in_cluster => match opt_size {
                            Some(sz) if sz <= MAX_INFO_BYTES => {
                                self.start_read_body(ID_INFO, sz as usize);
                            }
                            Some(sz) => self.phase = ParserPhase::Skip(sz),
                            None => self.enter_sync_cluster(false),
                        },
                        ID_TRACKS if !self.in_cluster => match opt_size {
                            Some(sz) if sz <= MAX_TRACKS_BYTES => {
                                self.start_read_body(ID_TRACKS, sz as usize);
                            }
                            Some(sz) => self.phase = ParserPhase::Skip(sz),
                            None => self.enter_sync_cluster(false),
                        },
                        ID_CLUSTER_TIMESTAMP if self.in_cluster => match opt_size {
                            Some(sz) if sz <= 8 => {
                                self.start_read_body(ID_CLUSTER_TIMESTAMP, sz as usize);
                            }
                            Some(sz) => self.phase = ParserPhase::Skip(sz),
                            None => self.enter_sync_cluster(false),
                        },
                        ID_BLOCK_GROUP if self.in_cluster => match opt_size {
                            Some(sz) if sz <= MAX_BLOCK_BYTES => {
                                self.start_read_body(ID_BLOCK_GROUP, sz as usize);
                            }
                            Some(sz) => self.phase = ParserPhase::Skip(sz),
                            None => self.enter_sync_cluster(false),
                        },
                        ID_SIMPLE_BLOCK if self.in_cluster => match opt_size {
                            Some(sz) if sz >= 4 => {
                                self.phase = ParserPhase::PeekSimpleBlockTrack { elem_size: sz };
                            }
                            Some(sz) => self.phase = ParserPhase::Skip(sz),
                            None => self.enter_sync_cluster(false),
                        },
                        _ => match opt_size {
                            Some(sz) => self.phase = ParserPhase::Skip(sz),
                            None => self.enter_sync_cluster(false),
                        },
                    }
                }
            }
        }
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8; 4]) -> Option<usize> {
    if haystack.len() < 4 {
        return None;
    }
    let mut offset = 0;
    while offset + 4 <= haystack.len() {
        let rel = haystack[offset..].iter().position(|&b| b == needle[0])?;
        let idx = offset + rel;
        if idx + 4 > haystack.len() {
            return None;
        }
        if &haystack[idx..idx + 4] == needle {
            return Some(idx);
        }
        offset = idx + 1;
    }
    None
}

/// Parses `bytes START-END/TOTAL` from an HTTP `Content-Range` response header.
pub fn parse_content_range_start(value: &str) -> Option<u64> {
    let rest = value
        .trim()
        .strip_prefix("bytes")
        .or_else(|| value.trim().strip_prefix("BYTES"))?
        .trim_start();
    let (start_str, _) = rest.split_once('-')?;
    start_str.trim().parse::<u64>().ok()
}

/// Parses `bytes=START-...` from an HTTP `Range` request header.
pub fn parse_request_range_start(value: &str) -> Option<u64> {
    let rest = value
        .trim()
        .strip_prefix("bytes=")
        .or_else(|| value.trim().strip_prefix("BYTES="))?;
    let first_range = rest.split(',').next()?.trim();
    let (start_str, _) = first_range.split_once('-')?;
    if start_str.is_empty() {
        return None;
    }
    start_str.parse::<u64>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;

    fn encode_id(id: u32) -> Vec<u8> {
        if id <= 0xFF {
            vec![id as u8]
        } else if id <= 0xFFFF {
            vec![(id >> 8) as u8, id as u8]
        } else if id <= 0xFF_FFFF {
            vec![(id >> 16) as u8, (id >> 8) as u8, id as u8]
        } else {
            id.to_be_bytes().to_vec()
        }
    }

    fn encode_vint_size(size: usize) -> Vec<u8> {
        let s = size as u64;
        if s < 0x7F {
            vec![0x80 | (s as u8)]
        } else if s < 0x3FFF {
            vec![0x40 | ((s >> 8) as u8), s as u8]
        } else if s < 0x1F_FFFF {
            vec![0x20 | ((s >> 16) as u8), (s >> 8) as u8, s as u8]
        } else {
            vec![
                0x10 | ((s >> 24) as u8),
                (s >> 16) as u8,
                (s >> 8) as u8,
                s as u8,
            ]
        }
    }

    fn elem(id: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = encode_id(id);
        out.extend_from_slice(&encode_vint_size(payload.len()));
        out.extend_from_slice(payload);
        out
    }

    fn uint_elem(id: u32, val: u64) -> Vec<u8> {
        let bytes = val.to_be_bytes();
        let first_nz = bytes.iter().position(|&b| b != 0).unwrap_or(7);
        elem(id, &bytes[first_nz..])
    }

    fn make_block_payload(track_num: u8, rel_ts: i16, data: &[u8]) -> Vec<u8> {
        let mut out = vec![0x80 | track_num];
        out.extend_from_slice(&rel_ts.to_be_bytes());
        out.push(0x00); // no lacing
        out.extend_from_slice(data);
        out
    }

    fn build_synthetic_mkv() -> (Vec<u8>, usize) {
        let ebml_hdr = elem(ID_EBML, &[0x42, 0x86, 0x81, 0x01]);
        let info = elem(ID_INFO, &uint_elem(ID_TIMESTAMP_SCALE, 1_000_000));

        // Track 1: Video
        let video_track = elem(
            ID_TRACK_ENTRY,
            &[
                uint_elem(ID_TRACK_NUMBER, 1),
                uint_elem(ID_TRACK_TYPE, 1),
                elem(ID_CODEC_ID, b"V_MPEG4/ISO/AVC"),
            ]
            .concat(),
        );

        // Track 2: ASS Subtitle (ordinal 0)
        let ass_priv = concat!(
            "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n",
            "[V4+ Styles]\n",
            "Format: Name, Fontname, Fontsize, PrimaryColour, Alignment\n",
            "Style: Default,Arial,56,&H00FFFFFF,2\n",
            "Style: TopSign,Arial,48,&H000080FF,8\n",
            "[Events]\nFormat: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
        );
        let ass_track = elem(
            ID_TRACK_ENTRY,
            &[
                uint_elem(ID_TRACK_NUMBER, 3),
                uint_elem(ID_TRACK_TYPE, TRACK_TYPE_SUBTITLE),
                elem(ID_CODEC_ID, b"S_TEXT/ASS"),
                elem(ID_CODEC_PRIVATE, ass_priv.as_bytes()),
            ]
            .concat(),
        );

        // Track 3: Zlib-compressed SRT Subtitle (ordinal 1)
        let comp_encoding = elem(
            ID_CONTENT_ENCODINGS,
            &elem(ID_CONTENT_ENCODING, &elem(ID_CONTENT_COMPRESSION, &[])),
        );
        let srt_track = elem(
            ID_TRACK_ENTRY,
            &[
                uint_elem(ID_TRACK_NUMBER, 4),
                uint_elem(ID_TRACK_TYPE, TRACK_TYPE_SUBTITLE),
                elem(ID_CODEC_ID, b"S_TEXT/UTF8"),
                comp_encoding,
            ]
            .concat(),
        );

        let tracks = elem(ID_TRACKS, &[video_track, ass_track, srt_track].concat());

        // Cluster 1 at 2000ms
        let fake_video_frame = vec![0xAB; 1024];
        let video_sb = elem(ID_SIMPLE_BLOCK, &make_block_payload(1, 0, &fake_video_frame));
        let ass_bg_1 = elem(
            ID_BLOCK_GROUP,
            &[
                elem(
                    ID_BLOCK,
                    &make_block_payload(
                        3,
                        500,
                        "0,0,Default,,0,0,0,,{\\blur1}第一句直连内封ASS字幕".as_bytes(),
                    ),
                ),
                uint_elem(ID_BLOCK_DURATION, 3000),
            ]
            .concat(),
        );

        let mut z = ZlibEncoder::new(Vec::new(), Compression::default());
        z.write_all("压缩内封 SRT 字幕测试".as_bytes()).unwrap();
        let compressed_srt = z.finish().unwrap();
        let srt_bg_1 = elem(
            ID_BLOCK_GROUP,
            &[
                uint_elem(ID_BLOCK_DURATION, 2500),
                elem(ID_BLOCK, &make_block_payload(4, 200, &compressed_srt)),
            ]
            .concat(),
        );

        let cluster_1 = elem(
            ID_CLUSTER,
            &[uint_elem(ID_CLUSTER_TIMESTAMP, 2000), video_sb, ass_bg_1, srt_bg_1].concat(),
        );

        // Cluster 2 at 120_000ms (for mid-stream Range seek test)
        let ass_bg_2 = elem(
            ID_BLOCK_GROUP,
            &[
                elem(
                    ID_BLOCK,
                    &make_block_payload(
                        3,
                        1000,
                        "1,0,TopSign,,0,0,0,,跳转位置顶部字幕".as_bytes(),
                    ),
                ),
                uint_elem(ID_BLOCK_DURATION, 4000),
            ]
            .concat(),
        );
        let cluster_2 = elem(
            ID_CLUSTER,
            &[uint_elem(ID_CLUSTER_TIMESTAMP, 120_000), ass_bg_2].concat(),
        );

        let mut seg_payload = Vec::new();
        seg_payload.extend_from_slice(&info);
        seg_payload.extend_from_slice(&tracks);
        seg_payload.extend_from_slice(&cluster_1);
        let cluster_2_rel = seg_payload.len();
        seg_payload.extend_from_slice(&cluster_2);

        let mut full = ebml_hdr;
        let seg_hdr_id = encode_id(ID_SEGMENT);
        let seg_hdr_sz = encode_vint_size(seg_payload.len());
        let cluster_2_offset = full.len() + seg_hdr_id.len() + seg_hdr_sz.len() + cluster_2_rel;
        full.extend_from_slice(&seg_hdr_id);
        full.extend_from_slice(&seg_hdr_sz);
        full.extend_from_slice(&seg_payload);

        (full, cluster_2_offset)
    }

    #[test]
    fn demuxes_ass_and_zlib_srt_across_tiny_chunks_and_midstream_seeks() {
        let (mkv_bytes, cluster_2_offset) = build_synthetic_mkv();
        let cache = Arc::new(MkvSubtitleCache::new());
        let key = MkvStreamKey::new("acc-1", "item-1", "ms-1");

        // 1. Simulate mid-stream Range seek arriving FIRST (before Tracks header was parsed!)
        let mut seek_parser = MkvStreamParser::new(cache.clone(), key.clone(), 90_000);
        // Feed random garbage bytes before Cluster 2 to verify SyncCluster lock-on
        let mut mid_stream = vec![0x00, 0x1F, 0x43, 0x99, 0xFF, 0x1F, 0x43, 0xB6, 0x75, 0x85, 0x12];
        mid_stream.extend_from_slice(&mkv_bytes[cluster_2_offset..]);
        for chunk in mid_stream.chunks(5) {
            seek_parser.push_chunk(chunk);
        }

        let snap_pending = cache.get_snapshot("acc-1", "item-1", "ms-1", 0, None);
        assert_eq!(snap_pending.status, "pending");

        // 2. Now stream from byte 0 up to Cluster 2 in 3-byte chunks (testing arbitrary split boundaries)
        let mut start_parser = MkvStreamParser::new(cache.clone(), key.clone(), 0);
        for chunk in mkv_bytes[..cluster_2_offset].chunks(3) {
            start_parser.push_chunk(chunk);
        }

        // Verify ASS track (ordinal 0) has BOTH Cluster 1 cue AND replayed Cluster 2 seek cue!
        let snap_ass = cache.get_snapshot("acc-1", "item-1", "ms-1", 0, None);
        assert_eq!(snap_ass.status, "ready");
        assert_eq!(snap_ass.format.as_deref(), Some("ass"));
        assert_eq!(snap_ass.cue_count, 2);
        let ass_doc = snap_ass.content.unwrap();
        assert!(ass_doc.contains("Style: TopSign,Arial,48,&H000080FF,8"));
        assert!(ass_doc.contains(
            "Dialogue: 0,0:00:02.50,0:00:05.50,Default,,0,0,0,,{\\blur1}第一句直连内封ASS字幕"
        ));
        assert!(ass_doc.contains("Dialogue: 0,0:02:01.00,0:02:05.00,TopSign,,0,0,0,,跳转位置顶部字幕"));

        // Re-polling with current version returns "unchanged" with zero payload serialization
        let unchanged =
            cache.get_snapshot("acc-1", "item-1", "ms-1", 0, Some(snap_ass.version));
        assert_eq!(unchanged.status, "unchanged");
        assert!(unchanged.content.is_none());

        // Verify Zlib-compressed SRT track (ordinal 1)
        let snap_vtt = cache.get_snapshot("acc-1", "item-1", "ms-1", 1, None);
        assert_eq!(snap_vtt.status, "ready");
        assert_eq!(snap_vtt.format.as_deref(), Some("vtt"));
        assert_eq!(snap_vtt.cue_count, 1);
        let vtt_doc = snap_vtt.content.unwrap();
        assert!(vtt_doc.contains("00:00:02.200 --> 00:00:04.700\n压缩内封 SRT 字幕测试"));
    }

    #[test]
    fn non_ebml_mp4_stream_immediately_disables_parser() {
        let cache = Arc::new(MkvSubtitleCache::new());
        let key = MkvStreamKey::new("acc", "mp4-item", "ms");
        let mut parser = MkvStreamParser::new(cache.clone(), key, 0);
        parser.push_chunk(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00");
        let snap = cache.get_snapshot("acc", "mp4-item", "ms", 0, None);
        assert_eq!(snap.status, "unsupported");
        assert!(snap.tracks_ready);
    }

    #[test]
    fn parses_http_range_start_headers() {
        assert_eq!(parse_content_range_start("bytes 0-1048575/9999999"), Some(0));
        assert_eq!(
            parse_content_range_start("bytes 12345678-99999998/99999999"),
            Some(12345678)
        );
        assert_eq!(parse_request_range_start("bytes=0-"), Some(0));
        assert_eq!(parse_request_range_start("bytes=65536-131071"), Some(65536));
        assert_eq!(parse_request_range_start("bytes=-500"), None);
    }
}
