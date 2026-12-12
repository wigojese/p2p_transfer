//! Checks every block before it is written, and tells the sender how far it has got.
//! This is `apps/web/src/net/receive-files.ts` in Rust. The sender is not trusted: anything
//! out of order or too long ends the transfer. Nothing here waits; the caller runs it on a
//! thread of its own so that the disk never holds up the connection's other work.
//!
//! A file is written under a temporary name and moved into place only after its fingerprint
//! has been checked, and what is already in the folder is never replaced: a name that is
//! taken gets a number, the way `paths::numbered` does.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;

use crate::files::{BLOCK, FRAME, HEADER, fingerprint};
use crate::paths::numbered;
use crate::protocol::Control;

const DATA: u8 = 1;
const HASH: u8 = 2;
const END: u8 = 3;
const GONE: u8 = 4;
const TRIES: u32 = 3;
const SAFE: u64 = (1 << 53) - 1;

/// Why nothing more is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trouble {
    Disk,
    Folder,
    Corrupt,
}

#[derive(Debug)]
pub(crate) enum Out {
    Send(Control),
    Progress {
        bytes: u64,
        saved: usize,
    },
    Finishing,
    /// Where to carry on after the connection was replaced.
    Rejoined {
        file: u64,
        offset: u64,
        epoch: u64,
    },
    Trouble(Trouble),
    Done {
        saved: usize,
        skipped: Vec<usize>,
    },
    /// The sender broke the rules.
    Failed,
}

struct Open {
    temp: PathBuf,
    target: PathBuf,
    handle: File,
}

pub(crate) struct Store {
    root: PathBuf,
    paths: Vec<Vec<String>>,
    sizes: Vec<u64>,
    starts: Vec<u64>,
    file: usize,
    offset: u64,
    epoch: u64,
    chunks: Vec<u8>,
    hashes: Vec<[u8; 32]>,
    tries: u32,
    saved: usize,
    skipped: Vec<usize>,
    open: Option<Open>,
    over: bool,
}

fn trouble(error: &io::Error) -> Trouble {
    // 112 is Windows' "disk full", 39 its "handle disk full".
    if error.kind() == io::ErrorKind::StorageFull || matches!(error.raw_os_error(), Some(112 | 39))
    {
        Trouble::Disk
    } else {
        Trouble::Folder
    }
}

/// A name the system will not create: leave that file out and go on. These are Windows'
/// "path not found", "invalid name" and "file name too long".
fn unusable(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(3 | 123 | 206))
}

impl Store {
    pub(crate) fn new(root: PathBuf, paths: Vec<Vec<String>>, sizes: Vec<u64>) -> Self {
        let mut starts = vec![0];
        for size in &sizes {
            starts.push(starts[starts.len() - 1] + size);
        }
        Self {
            root,
            paths,
            sizes,
            starts,
            file: 0,
            offset: 0,
            epoch: 0,
            chunks: Vec::new(),
            hashes: Vec::new(),
            tries: 0,
            saved: 0,
            skipped: Vec::new(),
            open: None,
            over: false,
        }
    }

    /// Takes the placeholder name, and a temporary file next to it.
    fn create(&mut self) -> io::Result<Open> {
        let mut folder = self.root.clone();
        let (last, parents) = self.paths[self.file].split_last().expect("planned paths");
        folder.extend(parents);
        fs::create_dir_all(&folder)?;
        let mut name = last.clone();
        let mut count = 2;
        loop {
            let target = folder.join(&name);
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
            {
                Ok(_) => break self.temporary(target),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    name = numbered(last, count);
                    count += 1;
                }
                Err(error) => break Err(error),
            }
        }
    }

    fn temporary(&self, target: PathBuf) -> io::Result<Open> {
        let base = target.file_name().unwrap_or_default().to_string_lossy();
        for count in 0..100 {
            let temp = target.with_file_name(if count == 0 {
                format!("{base}.passage-part")
            } else {
                format!("{base}.{count}.passage-part")
            });
            match OpenOptions::new().write(true).create_new(true).open(&temp) {
                Ok(handle) => {
                    return Ok(Open {
                        temp,
                        target,
                        handle,
                    });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => {
                    let _ = fs::remove_file(&target);
                    return Err(error);
                }
            }
        }
        let _ = fs::remove_file(&target);
        Err(io::Error::from(io::ErrorKind::AlreadyExists))
    }

    /// Removes what was started and not finished: the temporary file and the empty name.
    pub(crate) fn discard(&mut self) {
        self.over = true;
        if let Some(open) = self.open.take() {
            drop(open.handle);
            let _ = fs::remove_file(&open.temp);
            let _ = fs::remove_file(&open.target);
        }
    }

    fn from(&mut self, to: usize, at: u64, out: &mut Vec<Out>) {
        if to != self.file || at == 0 {
            self.hashes.clear();
        }
        // Asking for the same block again must not reset how often it has failed.
        if to != self.file {
            self.tries = 0;
        }
        self.file = to;
        self.offset = at;
        self.chunks.clear();
        self.epoch += 1;
        out.push(Out::Send(Control::From {
            file: to as u64,
            offset: at,
            epoch: self.epoch,
        }));
        if !self.finish(out) {
            self.progress(out);
        }
    }

    fn progress(&self, out: &mut Vec<Out>) {
        out.push(Out::Progress {
            bytes: self.starts[self.file] + self.offset,
            saved: self.saved,
        });
    }

    fn finish(&mut self, out: &mut Vec<Out>) -> bool {
        if self.file < self.sizes.len() {
            return false;
        }
        self.over = true;
        out.push(Out::Send(Control::Done {
            saved: self.saved as u64,
        }));
        out.push(Out::Done {
            saved: self.saved,
            skipped: std::mem::take(&mut self.skipped),
        });
        true
    }

    fn next(&mut self, out: &mut Vec<Out>) {
        self.file += 1;
        self.offset = 0;
        self.hashes.clear();
        self.tries = 0;
        if !self.finish(out) {
            self.progress(out);
        }
    }

    fn stop(&mut self, kind: Trouble, out: &mut Vec<Out>) {
        self.discard();
        out.push(Out::Trouble(kind));
    }

    fn fail(&mut self, out: &mut Vec<Out>) {
        self.discard();
        out.push(Out::Failed);
    }

    /// Makes sure the file is open. False when that ended the transfer or moved on.
    fn ensure_open(&mut self, out: &mut Vec<Out>) -> bool {
        if self.open.is_some() {
            return true;
        }
        match self.create() {
            Ok(open) => {
                self.open = Some(open);
                true
            }
            Err(error) if unusable(&error) => {
                self.skipped.push(self.file);
                self.from(self.file + 1, 0, out);
                false
            }
            Err(error) => {
                self.stop(trouble(&error), out);
                false
            }
        }
    }

    /// After the connection was replaced: anything half received is dropped, and frames still
    /// on their way from the old connection are ignored. What is already written stays.
    pub(crate) fn rejoin(&mut self) -> Vec<Out> {
        if self.over {
            return Vec::new();
        }
        self.chunks.clear();
        self.tries = 0;
        self.epoch += 1;
        vec![Out::Rejoined {
            file: self.file as u64,
            offset: self.offset,
            epoch: self.epoch,
        }]
    }

    /// One message from the sender's data channel.
    pub(crate) fn take(&mut self, data: &[u8]) -> Vec<Out> {
        let mut out = Vec::new();
        if self.over {
            return out;
        }
        if data.len() < HEADER || data.len() > FRAME {
            self.fail(&mut out);
            return out;
        }
        let kind = data[0];
        let epoch = data[1];
        let of = u64::from(u32::from_be_bytes([data[4], data[5], data[6], data[7]]));
        let at = u64::from_be_bytes(data[8..16].try_into().expect("eight bytes"));
        if !(DATA..=GONE).contains(&kind) || at > SAFE {
            self.fail(&mut out);
            return out;
        }
        // Sent before the sender heard that we asked again.
        if epoch != (self.epoch & 255) as u8 {
            return out;
        }
        self.frame(kind, of, at, &data[HEADER..], &mut out);
        out
    }

    fn frame(&mut self, kind: u8, of: u64, at: u64, payload: &[u8], out: &mut Vec<Out>) {
        if of != self.file as u64 {
            return self.fail(out);
        }
        let size = self.sizes[self.file];
        let length = BLOCK.min(size - self.offset);
        let buffered = self.chunks.len() as u64;
        match kind {
            DATA => {
                if at != self.offset + buffered || buffered + payload.len() as u64 > length {
                    return self.fail(out);
                }
                self.chunks.extend_from_slice(payload);
            }
            HASH => {
                if at != self.offset || length == 0 || buffered != length {
                    return self.fail(out);
                }
                let hash: [u8; 32] = blake3::hash(&self.chunks).into();
                if hash.as_slice() != payload {
                    self.tries += 1;
                    if self.tries < TRIES {
                        return self.from(self.file, self.offset, out);
                    }
                    return self.stop(Trouble::Corrupt, out);
                }
                self.tries = 0;
                if !self.ensure_open(out) {
                    return;
                }
                let block = std::mem::take(&mut self.chunks);
                let written = self.open.as_mut().expect("open").handle.write_all(&block);
                if let Err(error) = written {
                    return self.stop(trouble(&error), out);
                }
                self.hashes.push(hash);
                self.offset += length;
                // Only after the write: this is what holds the sender back on a slow disk.
                out.push(Out::Send(Control::Ack {
                    at: self.starts[self.file] + self.offset,
                    epoch: self.epoch,
                }));
                self.progress(out);
            }
            END => {
                if at != size || self.offset != size || buffered != 0 {
                    return self.fail(out);
                }
                if fingerprint(size, &self.hashes).as_slice() != payload {
                    return self.stop(Trouble::Corrupt, out);
                }
                if !self.ensure_open(out) {
                    return;
                }
                if self.starts[self.file] + size == self.starts[self.sizes.len()] {
                    out.push(Out::Finishing);
                }
                let open = self.open.take().expect("open");
                let Open {
                    temp,
                    target,
                    mut handle,
                } = open;
                let moved = handle.flush().and_then(|()| {
                    drop(handle);
                    // The empty name taken earlier is ours, so this may replace it.
                    fs::rename(&temp, &target)
                });
                if let Err(error) = moved {
                    let _ = fs::remove_file(&temp);
                    let _ = fs::remove_file(&target);
                    return self.stop(trouble(&error), out);
                }
                self.saved += 1;
                out.push(Out::Send(Control::Saved {
                    file: self.file as u64,
                }));
                self.next(out);
            }
            _ => {
                // GONE: the sender can no longer read this file.
                self.discard();
                self.over = false;
                self.chunks.clear();
                self.skipped.push(self.file);
                self.next(out);
            }
        }
    }
}

impl Drop for Store {
    fn drop(&mut self) {
        self.discard();
    }
}
