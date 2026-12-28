//! Shared contract between the player UI and OS media controls.
//!
//! Linux MPRIS and Windows SMTC both consume the same provider-agnostic track
//! snapshot and send the same command shape back to the existing frontend
//! Player/Queue handlers.

use serde::{Deserialize, Serialize};

/// Event name used by OS media integrations to deliver transport commands.
///
/// The frontend handler only calls the existing Player Core/Queue actions.
pub const SYSTEM_MEDIA_COMMAND_EVENT: &str = "system-media-command";

/// Provider-agnostic metadata snapshot built by the frontend.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SystemMediaMetadata {
    pub track_key: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u64>,
    pub artwork_key: Option<String>,
    pub artwork_url: Option<String>,
    pub can_play: Option<bool>,
    pub can_pause: Option<bool>,
    pub can_seek: Option<bool>,
    pub can_go_next: Option<bool>,
    pub can_go_previous: Option<bool>,
    pub loop_status: Option<String>,
    pub shuffle: Option<bool>,
}

/// Command sent from OS media controls to the existing app handlers.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum SystemMediaCommand {
    Play,
    Pause,
    PlayPause,
    Stop,
    Next,
    Previous,
    Seek {
        #[serde(rename = "positionMs")]
        position_ms: u64,
    },
}
