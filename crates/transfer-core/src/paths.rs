//! Names come from the other person and are treated as hostile. This is
//! `packages/protocol/src/paths.ts` in Rust; both are tested against
//! `test-vectors/transfer-v1.json`. Lengths count UTF-16 units, as the browser's do.

use std::collections::{HashMap, HashSet};

use unicode_normalization::UnicodeNormalization;

pub const MAX_DEPTH: usize = 32;
/// Leaves room under Windows' 255 for a " (2)" suffix.
const MAX_NAME: usize = 240;

fn forbidden(c: char) -> bool {
    matches!(c,
        '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}'
        | '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
        | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn reserved(name: &str) -> bool {
    let lower = name.to_lowercase();
    // Everything from the first dot on does not matter, nor do spaces just before it.
    let base = lower
        .split_once('.')
        .map_or(lower.as_str(), |(before, _)| before.trim_end_matches(' '));
    if matches!(base, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$") {
        return true;
    }
    let mut chars = base.chars();
    let head: String = chars.by_ref().take(3).collect();
    matches!(head.as_str(), "com" | "lpt")
        && chars
            .next()
            .is_some_and(|c| matches!(c, '0'..='9' | '¹' | '²' | '³'))
        && chars.next().is_none()
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Stem and extension: the extension is the last dot on, if it is short and not the start.
fn extension(name: &str) -> (&str, &str) {
    let total = units(name);
    match name.rfind('.') {
        Some(at) if at > 0 && total - units(&name[..at]) <= 16 => name.split_at(at),
        _ => (name, ""),
    }
}

/// The first `length` UTF-16 units, never ending on half of a two-part character.
fn cut(text: &str, length: usize) -> String {
    let mut used = 0;
    let mut out = String::new();
    for c in text.chars() {
        used += c.len_utf16();
        if used > length {
            break;
        }
        out.push(c);
    }
    out
}

fn trim_end(text: &str) -> &str {
    text.trim_end_matches(['.', ' '])
}

pub fn clean_name(raw: &str) -> String {
    let normal: String = raw.nfc().collect();
    let replaced: String = normal
        .chars()
        .map(|c| if forbidden(c) { '_' } else { c })
        .collect();
    let mut name = trim_end(&replaced).to_string();
    if name.is_empty() {
        return "_".into();
    }
    if reserved(&name) {
        name.insert(0, '_');
    }
    if units(&name) > MAX_NAME {
        let (stem, end) = extension(&name);
        let stem = cut(stem, MAX_NAME - units(end));
        name = format!("{}{end}", trim_end(&stem));
    }
    if name.is_empty() { "_".into() } else { name }
}

pub fn numbered(name: &str, count: usize) -> String {
    let (stem, end) = extension(name);
    format!("{stem} ({count}){end}")
}

#[derive(Default)]
struct Folder {
    used: HashSet<String>,
    folders: HashMap<String, (String, Folder)>,
}

// Windows treats names that differ only in case as the same.
fn fold(name: &str) -> String {
    name.to_uppercase()
}

fn claim(into: &mut Folder, wanted: &str) -> String {
    let mut name = wanted.to_string();
    let mut i = 2;
    while into.used.contains(&fold(&name)) {
        name = numbered(wanted, i);
        i += 1;
    }
    into.used.insert(fold(&name));
    name
}

/// Safe, distinct paths for a list of received ones, in the same order.
/// `None` if the list itself is unacceptable.
pub fn plan_paths(paths: &[Vec<String>]) -> Option<Vec<Vec<String>>> {
    let mut root = Folder::default();
    let mut planned = Vec::with_capacity(paths.len());
    for segments in paths {
        if segments.is_empty() || segments.len() > MAX_DEPTH {
            return None;
        }
        let mut at = &mut root;
        let mut out = Vec::with_capacity(segments.len());
        for (i, raw) in segments.iter().enumerate() {
            if i == segments.len() - 1 {
                out.push(claim(at, &clean_name(raw)));
                break;
            }
            if !at.folders.contains_key(raw) {
                let name = claim(at, &clean_name(raw));
                at.folders.insert(raw.clone(), (name, Folder::default()));
            }
            let entry = at.folders.get_mut(raw)?;
            out.push(entry.0.clone());
            at = &mut entry.1;
        }
        planned.push(out);
    }
    Some(planned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserved_names() {
        for name in ["con", "NUL.txt", "Com1 .log", "lpt¹", "aux ", "conin$.x"] {
            assert!(reserved(name.trim_end()), "{name}");
        }
        for name in ["console.txt", "com10", "com", "a.con", "lpt"] {
            assert!(!reserved(name), "{name}");
        }
    }

    #[test]
    fn too_deep_or_empty() {
        assert!(plan_paths(&[vec![]]).is_none());
        assert!(plan_paths(&[vec!["a".to_string(); 33]]).is_none());
        assert!(plan_paths(&[vec!["a".to_string(); 32]]).is_some());
    }
}
