//! Reading the files to be sent and turning them into frames, as `send-files.ts` does.
//! Cases shared with the browser: `test-vectors/transfer-v1.json`.

use std::fs::{self, File, Metadata};
use std::io::{self, Read, Seek, SeekFrom};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use bytes::BytesMut;
use serde_json::json;
use tokio::sync::mpsc::{Sender, UnboundedReceiver};
use tokio::time::Instant;

pub const BLOCK: u64 = 1 << 20;
/// The largest message sent, header included.
pub const FRAME: usize = 1 << 16;
pub const HEADER: usize = 16;
pub const MAX_FILES: usize = 100_000;
pub const MAX_DEPTH: usize = 32;

const DATA: u8 = 1;
const HASH: u8 = 2;
const END: u8 = 3;
const GONE: u8 = 4;

/// Bytes sent that the recipient has not yet written.
const MAX_UNWRITTEN: u64 = 32 * BLOCK;
/// Small files add almost no bytes, so they are limited by number too.
const MAX_UNSAVED_FILES: usize = 64;
const PROGRESS_EVERY: Duration = Duration::from_millis(200);
const PAGE_LIMIT: usize = 60_000;
const SHORT_LIMIT: usize = 1000;

const HIDDEN: u32 = 0x2;
const SYSTEM: u32 = 0x4;

/// One file as offered. `size` and `modified` are what it was when picked.
#[derive(Debug, Clone)]
pub struct Source {
    pub segments: Vec<String>,
    pub path: PathBuf,
    pub size: u64,
    /// Milliseconds since 1970.
    pub modified: i64,
}

#[derive(Debug, Default)]
pub struct Collected {
    pub files: Vec<Source>,
    /// Hidden Windows system files such as `desktop.ini`, found inside folders.
    pub system: usize,
    /// Links and junctions inside folders. They are not followed.
    pub links: usize,
}

fn modified(meta: &Metadata) -> i64 {
    let Ok(time) = meta.modified() else { return 0 };
    match time.duration_since(UNIX_EPOCH) {
        Ok(after) => after.as_millis() as i64,
        Err(before) => -(before.duration().as_millis() as i64),
    }
}

/// Everything under what the person picked. Folders become their files; empty folders
/// are not sent.
pub fn collect(roots: &[PathBuf]) -> io::Result<Collected> {
    let mut out = Collected::default();
    for root in roots {
        let name = root
            .file_name()
            .ok_or_else(|| io::Error::other("A whole drive cannot be sent. Choose a folder."))?;
        // What was picked itself may be a link; the person chose it by name.
        let meta = fs::metadata(root)?;
        visit(
            root,
            &mut vec![name.to_string_lossy().into_owned()],
            &meta,
            &mut out,
        )?;
    }
    Ok(out)
}

fn visit(
    path: &Path,
    segments: &mut Vec<String>,
    meta: &Metadata,
    out: &mut Collected,
) -> io::Result<()> {
    if !meta.is_dir() {
        if out.files.len() == MAX_FILES {
            return Err(io::Error::other("That is more than 100,000 files."));
        }
        out.files.push(Source {
            segments: segments.clone(),
            path: path.to_path_buf(),
            size: meta.len(),
            modified: modified(meta),
        });
        return Ok(());
    }
    if segments.len() == MAX_DEPTH {
        return Err(io::Error::other("Folders are nested more than 31 deep."));
    }
    let mut entries = fs::read_dir(path)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        // Does not follow links.
        let meta = entry.metadata()?;
        if meta.file_type().is_symlink() {
            out.links += 1;
            continue;
        }
        if !meta.is_dir() && meta.file_attributes() & (HIDDEN | SYSTEM) == (HIDDEN | SYSTEM) {
            out.system += 1;
            continue;
        }
        segments.push(entry.file_name().to_string_lossy().into_owned());
        visit(&entry.path(), segments, &meta, out)?;
        segments.pop();
    }
    Ok(())
}

/// The list of files, as the text of as many control messages as it needs.
pub(crate) fn manifest_pages(id: &str, name: &str, files: &[Source]) -> Vec<String> {
    let mut pages = Vec::new();
    let mut page = Vec::new();
    let mut length = 0;
    let message = |page: &[serde_json::Value]| {
        json!({ "t": "manifest", "id": id, "name": name, "count": files.len(), "files": page })
            .to_string()
    };
    for file in files {
        let entry = json!([file.segments, file.size, file.modified]);
        let size = entry.to_string().len() + 1;
        if !page.is_empty() && length + size > PAGE_LIMIT - SHORT_LIMIT {
            pages.push(message(&page));
            page.clear();
            length = 0;
        }
        page.push(entry);
        length += size;
    }
    pages.push(message(&page));
    pages
}

fn frame(kind: u8, epoch: u64, file: usize, offset: u64, payload: &[u8]) -> BytesMut {
    let mut out = BytesMut::with_capacity(HEADER + payload.len());
    out.extend_from_slice(&[kind, epoch as u8, 0, 0]);
    out.extend_from_slice(&(file as u32).to_be_bytes());
    out.extend_from_slice(&offset.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

/// BLAKE3 over a label, the size and the block hashes.
pub fn fingerprint(size: u64, blocks: &[[u8; 32]]) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"passage/1 file");
    hasher.update(&size.to_be_bytes());
    for block in blocks {
        hasher.update(block);
    }
    hasher.finalize().into()
}

/// What the recipient says, and what the person says, to the running transfer.
pub(crate) enum ToPump {
    Ack {
        at: u64,
        epoch: u64,
    },
    Saved {
        file: usize,
    },
    From {
        file: usize,
        offset: u64,
        epoch: u64,
    },
    Done {
        saved: usize,
    },
    Pause(bool),
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Report {
    /// Bytes and files the recipient says it has written.
    Progress {
        bytes: u64,
        saved: usize,
    },
    AllSent,
    Resending,
    Unreadable {
        file: usize,
    },
    Done {
        saved: usize,
    },
}

/// The file being read, opened once.
struct Open {
    file: usize,
    handle: File,
}

/// `None` when the file is gone, locked, or no longer the one that was picked.
fn open_unchanged(source: &Source) -> Option<File> {
    let handle = File::open(&source.path).ok()?;
    unchanged(&handle, source).then_some(handle)
}

fn unchanged(handle: &File, source: &Source) -> bool {
    handle
        .metadata()
        .is_ok_and(|meta| meta.len() == source.size && modified(&meta) == source.modified)
}

/// Reads one block off the async threads. `length` 0 only checks the file again.
async fn read(
    sources: Arc<[Source]>,
    open: Option<Open>,
    file: usize,
    offset: u64,
    length: usize,
) -> Option<(Open, Vec<u8>)> {
    tokio::task::spawn_blocking(move || {
        let source = &sources[file];
        let mut open = match open.filter(|open| open.file == file) {
            Some(open) => open,
            None => Open {
                file,
                handle: open_unchanged(source)?,
            },
        };
        let mut block = vec![0; length];
        open.handle.seek(SeekFrom::Start(offset)).ok()?;
        open.handle.read_exact(&mut block).ok()?;
        // After the last block: was it edited while we read?
        (offset + (length as u64) < source.size || unchanged(&open.handle, source))
            .then_some((open, block))
    })
    .await
    .ok()
    .flatten()
}

/// Ways to make a test hard, never set in a release build (the desktop app reads them only
/// in a debug build, and the example program is a developer tool). Everything is off by
/// default. Text form: `drop=100,300;rate=2000000;delay=50;corrupt=5`.
#[derive(Debug, Clone, Default)]
pub struct Fault {
    /// Close the connection abruptly once the recipient has written this many MiB; each
    /// value once, in order.
    pub drop_at: Vec<u64>,
    /// Send no faster than this many bytes a second.
    pub rate: Option<u64>,
    /// Wait this long before every block.
    pub delay: Duration,
    /// Damage the data of this block (counted from 0 across all files) the first time it is
    /// sent; the hash is of the true block, so the recipient must notice.
    pub corrupt_block: Option<u64>,
}

impl Fault {
    pub fn parse(text: &str) -> Fault {
        let mut fault = Fault::default();
        for part in text.split(';') {
            let Some((name, value)) = part.split_once('=') else {
                continue;
            };
            let number = |text: &str| text.trim().parse::<u64>().ok();
            match name.trim() {
                "drop" => fault.drop_at = value.split(',').filter_map(number).collect(),
                "rate" => fault.rate = number(value).filter(|rate| *rate > 0),
                "delay" => fault.delay = Duration::from_millis(number(value).unwrap_or(0)),
                "corrupt" => fault.corrupt_block = number(value),
                _ => {}
            }
        }
        fault.drop_at.sort_unstable();
        fault
    }
}

/// Where sending begins: the start of everything, or the place a returning recipient
/// has reached. Everything before `file` is saved there; inside `file`, everything before
/// `offset`, which is on a block boundary or the end of the file.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Start {
    pub file: usize,
    pub offset: u64,
    pub epoch: u64,
}

/// Sends the files until the recipient says it is done, or either end of the channels
/// is dropped. Holds one block at a time. From a place other than the start, the blocks
/// of that file before it are read again first, but not sent: the file's fingerprint
/// needs their hashes, and a file that changed meanwhile is found out here.
pub(crate) async fn pump(
    sources: Arc<[Source]>,
    mut inbox: UnboundedReceiver<ToPump>,
    frames: Sender<BytesMut>,
    report: impl Fn(Report) + Send,
    start: Start,
    mut fault: Fault,
) {
    // Where each file starts, counting all files as one run of bytes.
    let mut starts = vec![0];
    for source in sources.iter() {
        starts.push(starts[starts.len() - 1] + source.size);
    }
    let count = sources.len();
    let total = starts[count];
    let mut hashes: Vec<Vec<[u8; 32]>> = vec![Vec::new(); count];

    let (mut file, mut offset, mut epoch) = (start.file, start.offset, start.epoch);
    let (mut written, mut settled, mut saved) =
        (starts[start.file] + start.offset, start.file, start.file);
    // Blocks of `start.file` still to be read for their hashes only.
    let mut catching_up = start.offset;
    let mut blocks_sent = 0u64;
    let (mut paused, mut announced) = (false, false);
    let mut open = None;
    let mut told = Instant::now();
    let mut untold = false;
    let mut waiting = None;

    loop {
        // Everything already said is dealt with before the next block.
        while let Some(message) = waiting.take().or_else(|| inbox.try_recv().ok()) {
            match message {
                ToPump::Ack { at, epoch: of } => {
                    if of == epoch && at <= total {
                        written = written.max(at);
                        untold = true;
                    }
                }
                ToPump::Saved { file: of } => {
                    if of < count {
                        settled = settled.max(of + 1);
                        saved += 1;
                        untold = true;
                    }
                }
                ToPump::From {
                    file: to,
                    offset: at,
                    epoch: next,
                } => {
                    // Only to a place already passed or the next file, on a block boundary.
                    let passed = hashes.get(to).map_or(0, |h| h.len() as u64) * BLOCK;
                    if next != epoch + 1
                        || to > count
                        || at % BLOCK != 0
                        || (at != 0 && at > passed)
                    {
                        continue;
                    }
                    (epoch, file, offset) = (next, to, at);
                    catching_up = 0;
                    settled = to;
                    written = starts[to] + at;
                    open = None;
                    if announced {
                        report(Report::Resending);
                    }
                    announced = false;
                    untold = true;
                }
                ToPump::Done { saved } => {
                    report(Report::Progress {
                        bytes: written,
                        saved,
                    });
                    return report(Report::Done {
                        saved: saved.min(count),
                    });
                }
                ToPump::Pause(value) => {
                    paused = value;
                    untold = true;
                }
            }
        }

        let blocked = paused
            || file >= count
            || (starts[file] + offset).saturating_sub(written) > MAX_UNWRITTEN
            || file.saturating_sub(settled) > MAX_UNSAVED_FILES;
        let finished = file >= count && !announced;
        if untold && (blocked || finished || told.elapsed() >= PROGRESS_EVERY) {
            report(Report::Progress {
                bytes: written,
                saved,
            });
            told = Instant::now();
            untold = false;
        }
        if blocked {
            if finished {
                announced = true;
                report(Report::AllSent);
            }
            match inbox.recv().await {
                Some(message) => waiting = Some(message),
                None => return,
            }
            continue;
        }

        let source = &sources[file];
        let known = hashes[file].len() as u64 * BLOCK;
        if catching_up > 0 && file == start.file && known < catching_up {
            let length = BLOCK.min(source.size - known) as usize;
            if let Some((still_open, block)) =
                read(sources.clone(), open.take(), file, known, length).await
            {
                open = Some(still_open);
                hashes[file].push(blake3::hash(&block).into());
                continue;
            }
            // Gone, locked or changed while the connection was down: left out, as ever.
            if frames
                .send(frame(GONE, epoch, file, offset, &[]))
                .await
                .is_err()
            {
                return;
            }
            report(Report::Unreadable { file });
            (file, offset, catching_up) = (file + 1, 0, 0);
            continue;
        }
        if offset == source.size {
            // An empty file has no block, so it is checked here.
            if source.size == 0
                && read(sources.clone(), open.take(), file, 0, 0)
                    .await
                    .is_none()
            {
                if frames.send(frame(GONE, epoch, file, 0, &[])).await.is_err() {
                    return;
                }
                report(Report::Unreadable { file });
            } else {
                let print = fingerprint(source.size, &hashes[file]);
                if frames
                    .send(frame(END, epoch, file, offset, &print))
                    .await
                    .is_err()
                {
                    return;
                }
            }
            (file, offset) = (file + 1, 0);
            open = None;
            continue;
        }

        if !fault.delay.is_zero() {
            tokio::time::sleep(fault.delay).await;
        }
        let length = BLOCK.min(source.size - offset) as usize;
        let Some((still_open, block)) =
            read(sources.clone(), open.take(), file, offset, length).await
        else {
            if frames
                .send(frame(GONE, epoch, file, offset, &[]))
                .await
                .is_err()
            {
                return;
            }
            report(Report::Unreadable { file });
            (file, offset) = (file + 1, 0);
            continue;
        };
        open = Some(still_open);
        let hash: [u8; 32] = blake3::hash(&block).into();
        let mut sent = block;
        if fault.corrupt_block == Some(blocks_sent) {
            fault.corrupt_block = None;
            sent[0] ^= 0xff;
        }
        blocks_sent += 1;
        let mut at = offset;
        for part in sent.chunks(FRAME - HEADER) {
            if frames
                .send(frame(DATA, epoch, file, at, part))
                .await
                .is_err()
            {
                return;
            }
            at += part.len() as u64;
        }
        let index = (offset / BLOCK) as usize;
        hashes[file].truncate(index);
        hashes[file].push(hash);
        if frames
            .send(frame(HASH, epoch, file, offset, &hash))
            .await
            .is_err()
        {
            return;
        }
        offset += length as u64;
        if let Some(rate) = fault.rate {
            tokio::time::sleep(Duration::from_secs_f64(length as f64 / rate as f64)).await;
        }
    }
}
