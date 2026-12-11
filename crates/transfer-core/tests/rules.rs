//! SECURITY_THREAT_MODEL.md: webrtc-rs relies on the fingerprint check alone, so no
//! product code may turn it off.

use std::fs;
use std::path::Path;

fn search(folder: &Path, banned: &str, files: &mut usize) {
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            search(&path, banned, files);
        } else if path.extension().is_some_and(|e| e == "rs") {
            *files += 1;
            let code = fs::read_to_string(&path).unwrap();
            assert!(!code.contains(banned), "{} turns it off", path.display());
        }
    }
}

#[test]
fn fingerprint_verification_is_never_disabled() {
    // Split so that this file does not match itself.
    let banned = ["disable_certificate", "fingerprint_verification"].join("_");
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut files = 0;
    search(&root.join("crates"), &banned, &mut files);
    search(
        &root.join("apps/desktop/src-tauri/src"),
        &banned,
        &mut files,
    );
    assert!(files > 3, "the folders were found");
}
