//! The few things that need Windows directly. All `unsafe` in the app is here.

use std::io;
use std::os::windows::io::AsRawHandle;
use std::path::PathBuf;
use std::ptr::null_mut;

use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
};
use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, SECURITY_ATTRIBUTES, TOKEN_GROUPS, TOKEN_QUERY, TokenLogonSid,
};
use windows_sys::Win32::System::Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId};
use windows_sys::Win32::System::Power::{
    PowerClearRequest, PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest,
};
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RegDeleteKeyValueW, RegSetKeyValueW,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW, REASON_CONTEXT, REASON_CONTEXT_0,
};

const POWER_REQUEST_CONTEXT_VERSION: u32 = 0;
const POWER_REQUEST_CONTEXT_SIMPLE_STRING: u32 = 1;

/// A fixed extra value mixed into the protection, so that another program of the same user
/// that calls the same Windows function without it cannot read what this one wrote.
const ENTROPY: &[u8] = b"passage/1 kept transfer";

fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr().cast_mut(),
    }
}

/// What came back from Windows, copied and freed.
///
/// # Safety
/// `out` must hold a buffer that Windows allocated.
unsafe fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
    // SAFETY: stated by the caller; the buffer is read once and freed once.
    unsafe {
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        bytes
    }
}

/// Protects data so that only this Windows user can read it back (DPAPI).
pub fn protect(data: &[u8]) -> io::Result<Vec<u8>> {
    let (input, entropy) = (blob(data), blob(ENTROPY));
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: the input blobs point to live buffers; Windows fills `out` and it is freed once.
    unsafe {
        let ok = CryptProtectData(
            &input,
            null_mut(),
            &entropy,
            null_mut(),
            null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out,
        );
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(take(out))
    }
}

/// The reverse of [`protect`]; fails for data protected by another user or another computer.
pub fn unprotect(data: &[u8]) -> io::Result<Vec<u8>> {
    let (input, entropy) = (blob(data), blob(ENTROPY));
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: as in `protect`.
    unsafe {
        let ok = CryptUnprotectData(
            &input,
            null_mut(),
            &entropy,
            null_mut(),
            null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out,
        );
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(take(out))
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// Identifies this sign-in. Another session of the same user has a different one.
pub fn logon_sid() -> io::Result<String> {
    // SAFETY: each pointer given to Windows is to a live buffer of the stated size, and
    // what Windows allocates is freed once.
    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut buffer = [0u64; 32];
        let mut used = 0;
        let got = GetTokenInformation(
            token,
            TokenLogonSid,
            buffer.as_mut_ptr().cast(),
            size_of_val(&buffer) as u32,
            &mut used,
        );
        CloseHandle(token);
        let groups = &*buffer.as_ptr().cast::<TOKEN_GROUPS>();
        if got == 0 || groups.GroupCount == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut text = null_mut();
        if ConvertSidToStringSidW(groups.Groups[0].Sid, &mut text) == 0 {
            return Err(io::Error::last_os_error());
        }
        let length = (0..).take_while(|&i| *text.add(i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
        LocalFree(text.cast());
        Ok(sid)
    }
}

/// One pipe instance that only this sign-in may open, and only from this computer.
/// With `first`, creating it fails if the name is already taken.
pub fn pipe_instance(name: &str, sid: &str, first: bool) -> io::Result<NamedPipeServer> {
    // A protected list (nothing inherited) with one entry.
    let sddl = wide(&format!("D:P(A;;GA;;;{sid})"));
    // SAFETY: the descriptor lives until after the pipe is created, then is freed once.
    unsafe {
        let mut descriptor = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let server = ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(name, (&raw mut attributes).cast());
        LocalFree(descriptor);
        server
    }
}

fn program_of(process: u32) -> Option<PathBuf> {
    // SAFETY: the buffer and its length match; the handle is closed once.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process);
        if handle.is_null() {
            return None;
        }
        let mut path = [0u16; 1024];
        let mut length = path.len() as u32;
        let got = QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut length);
        CloseHandle(handle);
        (got != 0).then(|| PathBuf::from(String::from_utf16_lossy(&path[..length as usize])))
    }
}

fn same_program(process: u32) -> bool {
    let ours = std::env::current_exe().and_then(|path| path.canonicalize());
    let theirs = program_of(process).and_then(|path| path.canonicalize().ok());
    match (ours, theirs) {
        (Ok(ours), Some(theirs)) => ours.as_os_str().eq_ignore_ascii_case(theirs.as_os_str()),
        _ => false,
    }
}

/// Is the program on the other end of the pipe this same program? Asked by the agent
/// about its client, and by the window about the agent, before either trusts the other.
pub fn peer_is_this_program(pipe: &impl AsRawHandle, peer_is_client: bool) -> bool {
    let handle = pipe.as_raw_handle();
    let mut process = 0;
    // SAFETY: the handle is an open pipe for the duration of the call.
    let got = unsafe {
        if peer_is_client {
            GetNamedPipeClientProcessId(handle, &mut process)
        } else {
            GetNamedPipeServerProcessId(handle, &mut process)
        }
    };
    got != 0 && same_program(process)
}

/// Adds or removes the current user's "start at sign-in" entry. No administrator rights.
pub fn start_at_login(on: bool) -> io::Result<()> {
    let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let name = wide("Passage Agent");
    let code = if on {
        let command = wide(&format!(
            "\"{}\" --agent",
            std::env::current_exe()?.display()
        ));
        // SAFETY: strings are null terminated and the byte count includes the terminator.
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                REG_SZ,
                command.as_ptr().cast(),
                (command.len() * 2) as u32,
            )
        }
    } else {
        // SAFETY: strings are null terminated.
        let code = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()) };
        // Not there is what was wanted.
        if code == 2 { 0 } else { code }
    };
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code as i32))
    }
}

/// While this exists Windows does not sleep from being idle. Closing the lid or pressing
/// the power button still does.
pub struct StayAwake(HANDLE);

// SAFETY: a power request handle may be used from any thread.
unsafe impl Send for StayAwake {}

impl StayAwake {
    pub fn new() -> Option<Self> {
        let mut reason = wide("Passage is sending files");
        let context = REASON_CONTEXT {
            Version: POWER_REQUEST_CONTEXT_VERSION,
            Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
            Reason: REASON_CONTEXT_0 {
                SimpleReasonString: reason.as_mut_ptr(),
            },
        };
        // SAFETY: Windows copies the text during the call.
        let handle = unsafe { PowerCreateRequest(&context) };
        if handle.is_null() || handle as isize == -1 {
            return None;
        }
        // SAFETY: the handle was just created.
        if unsafe { PowerSetRequest(handle, PowerRequestSystemRequired) } == 0 {
            // SAFETY: closed once, here.
            unsafe { CloseHandle(handle) };
            return None;
        }
        Some(Self(handle))
    }
}

impl Drop for StayAwake {
    fn drop(&mut self) {
        // SAFETY: the handle is ours and closed once.
        unsafe {
            PowerClearRequest(self.0, PowerRequestSystemRequired);
            CloseHandle(self.0);
        }
    }
}
