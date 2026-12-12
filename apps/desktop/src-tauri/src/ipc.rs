//! What the window and the agent say to each other, and how: four bytes of length,
//! then JSON. Commands are narrow, and no answer ever carries file contents.

use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// Far more than any real message; a longer one ends the connection.
const LIMIT: u32 = 8 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Request {
    Create {
        paths: Vec<PathBuf>,
        name: String,
        ask_first: bool,
        /// On this network only: no server, no internet, found by nearby devices.
        #[serde(default)]
        lan: bool,
    },
    /// Receive with a private link someone sent.
    Receive {
        link: String,
    },
    /// Start or stop looking for devices nearby that are sending. Only while a screen needs it.
    Nearby {
        on: bool,
    },
    /// Receive from one of those found.
    Join {
        nearby: String,
    },
    /// Save what is offered into this folder. Only from the window, which got it from the person.
    Accept {
        id: String,
        folder: PathBuf,
    },
    Approve {
        id: String,
    },
    Reject {
        id: String,
    },
    Revoke {
        id: String,
    },
    Cancel {
        id: String,
    },
    Pause {
        id: String,
        value: bool,
    },
    PauseAll {
        value: bool,
    },
    Remove {
        id: String,
    },
    ClearHistory,
    Settings {
        settings: Settings,
    },
    /// Stop every transfer and end the agent.
    Quit,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "msg", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Reply {
    State {
        transfers: Vec<Transfer>,
        settings: Settings,
        paused_all: bool,
        #[serde(default)]
        nearby: Vec<Near>,
    },
    Created {
        id: String,
    },
    Failed {
        what: String,
    },
}

/// A device nearby that is waiting to send. Nothing about the person is announced.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Near {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub start_at_login: bool,
    pub continue_on_close: bool,
    pub prevent_sleep: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            start_at_login: false,
            continue_on_close: true,
            prevent_sleep: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// The link is waiting for someone.
    Waiting,
    /// Someone is connected; the codes have to be compared.
    Code,
    /// Approved; they are looking at the list.
    Connected,
    Sending,
    /// Everything is sent; they are saving it.
    Finishing,
    /// The connection ended and the recipient may come back; the link stays live.
    Away,
    Done,
    Declined,
    Mismatch,
    Revoked,
    Cancelled,
    Expired,
    Left,
    Lost,
    Unreachable,
    /// The agent stopped before this was over.
    Interrupted,
}

impl Status {
    pub fn active(self) -> bool {
        matches!(
            self,
            Self::Waiting
                | Self::Code
                | Self::Connected
                | Self::Sending
                | Self::Finishing
                | Self::Away
        )
    }
}

/// One top-level thing that was picked.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub name: String,
    pub folder: bool,
    pub files: usize,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub id: String,
    /// Milliseconds since 1970.
    pub created: u64,
    pub name: String,
    pub ask_first: bool,
    pub items: Vec<Item>,
    pub files: usize,
    pub size: u64,
    pub status: Status,
    /// The private link and code are never written to disk.
    #[serde(default)]
    pub link: String,
    #[serde(default)]
    pub code: String,
    /// "local" or "direct", once known.
    #[serde(default)]
    pub route: Option<String>,
    pub bytes: u64,
    pub saved: usize,
    #[serde(default)]
    pub paused: bool,
    pub unreadable: usize,
    /// Windows system files and links found in folders and not sent.
    pub system: usize,
    pub links: usize,
    /// True when this computer is the one receiving.
    #[serde(default)]
    pub receiving: bool,
    /// On this network only.
    #[serde(default)]
    pub lan: bool,
    /// Receiving nearby: the person said the code matches.
    #[serde(default)]
    pub confirmed: bool,
    /// Why it ended, when "how it ended" alone does not say.
    #[serde(default)]
    pub note: String,
}

pub async fn write<T: Serialize>(
    to: &mut (impl AsyncWrite + Unpin),
    message: &T,
) -> io::Result<()> {
    write_body(to, &serde_json::to_vec(message)?).await
}

/// A message already turned into JSON.
pub async fn write_body(to: &mut (impl AsyncWrite + Unpin), body: &[u8]) -> io::Result<()> {
    let length = u32::try_from(body.len()).map_err(io::Error::other)?;
    if length > LIMIT {
        return Err(io::Error::other("message too long"));
    }
    to.write_all(&length.to_le_bytes()).await?;
    to.write_all(body).await?;
    to.flush().await
}

pub async fn read<T: DeserializeOwned>(from: &mut (impl AsyncRead + Unpin)) -> io::Result<T> {
    let mut length = [0; 4];
    from.read_exact(&mut length).await?;
    let length = u32::from_le_bytes(length);
    if length > LIMIT {
        return Err(io::Error::other("message too long"));
    }
    let mut body = vec![0; length as usize];
    from.read_exact(&mut body).await?;
    Ok(serde_json::from_slice(&body)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_oversized_or_unknown_message_is_refused() {
        let mut long = &(LIMIT + 1).to_le_bytes()[..];
        assert!(read::<Request>(&mut long).await.is_err());
        let mut out = Vec::new();
        write(&mut out, &serde_json::json!({ "cmd": "readFile" }))
            .await
            .unwrap();
        assert!(read::<Request>(&mut out.as_slice()).await.is_err());
        let mut out = Vec::new();
        write(&mut out, &Request::Quit).await.unwrap();
        assert!(matches!(
            read::<Request>(&mut out.as_slice()).await,
            Ok(Request::Quit)
        ));
    }
}
