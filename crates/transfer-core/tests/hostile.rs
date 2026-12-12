//! Names a hostile sender might offer must end up inside the chosen folder, as plain names the
//! system accepts. The plan is made by `plan_paths`; here every planned file is really created.

use std::fs;
use std::path::{Path, PathBuf};

use transfer_core::paths::plan_paths;

fn parts(path: &str) -> Vec<String> {
    path.split('/').map(str::to_string).collect()
}

fn files_under(folder: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files_under(&path, found);
        } else {
            found.push(path);
        }
    }
}

#[test]
fn hostile_names_stay_inside_the_folder_and_can_be_created() {
    let base = std::env::temp_dir().join(format!("passage-hostile-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let inbox = base.join("inbox");
    fs::create_dir_all(&inbox).unwrap();
    // Something outside the folder that a traversal would reach.
    fs::write(base.join("outside.txt"), b"mine").unwrap();

    let hostile: Vec<Vec<String>> = [
        "../../outside.txt",
        "..\\..\\outside.txt",
        "a/../../outside.txt",
        "/etc/passwd",
        "C:/Windows/win.ini",
        "C:\\Windows\\win.ini",
        "\\\\server\\share\\x.txt",
        "//server/share/x.txt",
        "con",
        "NUL.txt",
        "aux/log.txt",
        "com1.txt",
        "file.txt:hidden",
        "file.txt::$DATA",
        "name. ",
        "dots...",
        "a/./b/./c.txt",
        "trailing/",
        "q?.txt",
        "star*.txt",
        "pipe|.txt",
        "angle<>.txt",
        "quote\".txt",
        "tab\tname.txt",
        "bell\u{7}.txt",
        "nul\u{0}byte.txt",
        "\u{202e}gpj.exe",
        "e\u{301}.txt",
        "É.txt",
        "same.txt",
        "SAME.TXT",
        "Same.txt ",
        &"x".repeat(400),
        &format!("{}/file.txt", "d".repeat(300)),
        "😀😀😀.txt",
    ]
    .iter()
    .map(|name| parts(name))
    .collect();

    let planned = plan_paths(&hostile).expect("plan");
    assert_eq!(planned.len(), hostile.len());
    for (index, path) in planned.iter().enumerate() {
        let mut full = inbox.clone();
        for part in path {
            assert!(!part.is_empty(), "{index}: empty part");
            assert!(part != "." && part != "..", "{index}: {part}");
            assert!(
                !part
                    .chars()
                    .any(|c| "/\\:*?\"<>|".contains(c) || c.is_control()),
                "{index}: {part:?}"
            );
            assert!(part.encode_utf16().count() <= 255, "{index}: too long");
            assert!(
                !part.ends_with('.') && !part.ends_with(' '),
                "{index}: {part:?} ends badly"
            );
            full.push(part);
        }
        fs::create_dir_all(full.parent().unwrap())
            .unwrap_or_else(|e| panic!("{index} {path:?}: {e}"));
        // Never replaces: a name taken is a bug in the plan.
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&full)
            .unwrap_or_else(|e| panic!("{index} {path:?} could not be created: {e}"));
    }

    // Everything created is under the folder; the file outside is untouched; nothing else
    // appeared next to the folder.
    let mut found = Vec::new();
    files_under(&inbox, &mut found);
    assert_eq!(found.len(), hostile.len(), "one file for each offered name");
    for path in &found {
        let real = path.canonicalize().unwrap();
        assert!(real.starts_with(inbox.canonicalize().unwrap()), "{real:?}");
    }
    assert_eq!(fs::read(base.join("outside.txt")).unwrap(), b"mine");
    let mut next_to: Vec<_> = fs::read_dir(&base)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    next_to.sort();
    assert_eq!(next_to, ["inbox", "outside.txt"]);
    fs::remove_dir_all(&base).unwrap();
}
