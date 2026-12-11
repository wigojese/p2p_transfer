//! Throwaway. Can a user-level process keep working after the window that started it is gone,
//! and be reached only through a pipe that is limited to the current user?
//!
//!   agent-spike agent            the background process (a counter stands in for a transfer)
//!   agent-spike window           starts the agent as a child, then waits to be killed
//!   agent-spike window launcher  the same through a middle process that exits at once
//!   agent-spike ask status|quit  what a window would do

use std::cell::Cell;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::rc::Rc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows_sys::Win32::System::Power::{
    ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

const PIPE: &str = r"\\.\pipe\passage-spike";
const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

fn current_user_sid() -> String {
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        assert!(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) != 0);
        let mut buffer = [0u64; 64];
        let mut used = 0;
        assert!(
            GetTokenInformation(
                token,
                TokenUser,
                buffer.as_mut_ptr().cast(),
                size_of_val(&buffer) as u32,
                &mut used,
            ) != 0
        );
        CloseHandle(token);
        let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
        let mut wide = std::ptr::null_mut();
        assert!(ConvertSidToStringSidW(user.User.Sid, &mut wide) != 0);
        let length = (0..).take_while(|&i| *wide.add(i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(wide, length));
        LocalFree(wide.cast());
        sid
    }
}

/// One pipe instance that only the current user may open, and only from this computer.
fn instance(first: bool) -> std::io::Result<NamedPipeServer> {
    // Protected list (nothing inherited) with one entry: this user, full access.
    let sddl: Vec<u16> = format!("D:P(A;;GA;;;{})", current_user_sid())
        .encode_utf16()
        .chain([0])
        .collect();
    unsafe {
        let mut descriptor = std::ptr::null_mut();
        assert!(
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut descriptor,
                std::ptr::null_mut(),
            ) != 0
        );
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let server = ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(PIPE, (&raw mut attributes).cast());
        LocalFree(descriptor);
        server
    }
}

async fn agent() -> std::io::Result<()> {
    // Fails if the name is taken, so there is only ever one agent.
    let mut server = instance(true)?;
    // Kept by this thread, which lives as long as the agent (single-threaded runtime).
    let awake = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) } != 0;
    let done = Rc::new(Cell::new(0u64));
    let counter = done.clone();
    tokio::task::spawn_local(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            counter.set(counter.get() + 1);
        }
    });
    loop {
        server.connect().await?;
        let mut client = std::mem::replace(&mut server, instance(false)?);
        let mut request = [0u8; 16];
        let length = client.read(&mut request).await.unwrap_or(0);
        let quit = &request[..length] == b"quit";
        let reply = format!(
            "pid={} done={} keeping-awake={awake}",
            std::process::id(),
            done.get()
        );
        let _ = client.write_all(reply.as_bytes()).await;
        // Wait for the client to close before dropping, or the reply can be lost.
        let _ = client.read(&mut request).await;
        if quit {
            return Ok(());
        }
    }
}

async fn ask(what: &str) -> std::io::Result<()> {
    let mut pipe = ClientOptions::new().open(PIPE)?;
    // The window can learn which process answered before it trusts anything it says.
    let mut server_pid = 0;
    unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut server_pid) };
    pipe.write_all(what.as_bytes()).await?;
    let mut reply = [0u8; 128];
    let length = pipe.read(&mut reply).await?;
    println!(
        "{} server-pid={server_pid}",
        String::from_utf8_lossy(&reply[..length])
    );
    Ok(())
}

fn start(arguments: &[&str]) {
    Command::new(std::env::current_exe().expect("own path"))
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .expect("start");
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let result = match words.as_slice() {
        ["agent"] => tokio::task::LocalSet::new().run_until(agent()).await,
        ["ask", what] => ask(what).await,
        ["launcher"] => {
            start(&["agent"]);
            Ok(())
        }
        ["window", rest @ ..] => {
            start(if rest == ["launcher"] {
                &["launcher"]
            } else {
                &["agent"]
            });
            std::thread::sleep(Duration::from_secs(300));
            Ok(())
        }
        _ => Err(std::io::Error::other(
            "agent | window [launcher] | ask <what>",
        )),
    };
    if let Err(error) = result {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
