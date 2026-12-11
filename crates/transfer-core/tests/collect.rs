//! What a picked folder turns into (SECURITY_THREAT_MODEL.md, section 7, sender).

use std::fs;
use std::process::Command;

use transfer_core::collect;

fn shell(args: &[&str]) {
    let done = Command::new("cmd").arg("/C").args(args).output().unwrap();
    assert!(done.status.success(), "{args:?}");
}

#[test]
fn links_are_not_followed_and_system_files_are_left_out() {
    let base = std::env::temp_dir().join(format!("passage-collect-{}", std::process::id()));
    let (picked, outside) = (base.join("picked"), base.join("outside"));
    // Longer than the 260 characters old Windows programs stop at.
    let long = picked.join("a".repeat(120)).join("b".repeat(120));
    fs::create_dir_all(&long).unwrap();
    fs::create_dir_all(picked.join("empty")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("private.txt"), "not picked").unwrap();
    fs::write(picked.join("one.txt"), "1").unwrap();
    fs::write(long.join("deep.txt"), "deep").unwrap();
    fs::write(picked.join("desktop.ini"), "x").unwrap();
    let ini = picked.join("desktop.ini");
    shell(&["attrib", "+h", "+s", ini.to_str().unwrap()]);
    let junction = picked.join("junction");
    shell(&[
        "mklink",
        "/J",
        junction.to_str().unwrap(),
        outside.to_str().unwrap(),
    ]);

    let found = collect(std::slice::from_ref(&picked)).unwrap();
    let names: Vec<String> = found.files.iter().map(|f| f.segments.join("/")).collect();
    let deep = format!("picked/{}/{}/deep.txt", "a".repeat(120), "b".repeat(120));
    assert_eq!(names, [deep, "picked/one.txt".to_string()]);
    assert_eq!((found.links, found.system), (1, 1));
    assert_eq!(found.files[0].size, 4);
    assert!(found.files[0].modified > 0);

    // A system file picked by itself is sent: the person chose it.
    assert_eq!(collect(&[ini]).unwrap().files.len(), 1);

    // The junction goes first, so that removing the rest cannot reach through it.
    fs::remove_dir(&junction).unwrap();
    fs::remove_dir_all(&base).unwrap();
}
