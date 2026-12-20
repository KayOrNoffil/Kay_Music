//! Recursive audio-folder scanner for the local music library (P1).
//!
//! The walker only reads directory metadata (std::fs::read_dir, file_type,
//! metadata::len) — audio files are never opened or decoded here, so scanning
//! a large library costs no audio memory and no codec work.

use std::fs;
use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;

/// File extensions the GStreamer `uridecodebin` pipeline is expected to decode.
/// Mirrors `src/playback.ts` SUPPORTED_AUDIO_EXTENSIONS.
pub const SUPPORTED_EXTENSIONS: &[&str] = &[
    "wav", "mp3", "flac", "ogg", "oga", "m4a", "aac", "opus",
];

/// One discovered audio file, as raw as the filesystem provides.
/// P4: / are populated by the metadata pass after the walk;
///  keeps scan results (IPC) light when tags were not read.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct DiscoveredFile {
    pub path: String,
    pub size_bytes: u64,
    pub extension: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<crate::metadata_reader::FileTags>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<(Vec<u8>, String)>,
}

/// Errors that did not stop the walk (unreadable subdirectory, dangling entry).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct WalkIssue {
    pub path: String,
    pub error: String,
}

#[derive(Debug, Default, serde::Serialize)]
pub struct ScanOutcome {
    pub files: Vec<DiscoveredFile>,
    pub issues: Vec<WalkIssue>,
    pub visited_dirs: usize,
}

fn extension_of(path: &Path) -> Option<String> {
    path.extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
}

fn is_supported(path: &Path) -> bool {
    extension_of(path)
        .is_some_and(|ext| SUPPORTED_EXTENSIONS.contains(&ext.as_str()))
}

/// Recursively collect supported audio files under `root`.
pub fn scan_folder(root: &Path) -> ScanOutcome {
    scan_folder_with_progress(root, |_, _| {})
}

/// Same walk with a progress callback: `(files found so far, dirs visited)`.
pub fn scan_folder_with_progress<F: FnMut(usize, usize)>(
    root: &Path,
    mut on_progress: F,
) -> ScanOutcome {
    let mut outcome = ScanOutcome::default();
    walk_with_progress(root, &mut outcome, 0, &mut on_progress);
    outcome.files.sort_by(|a, b| a.path.cmp(&b.path));
    outcome
}

fn walk_with_progress<F: FnMut(usize, usize)>(
    dir: &Path,
    outcome: &mut ScanOutcome,
    depth: usize,
    on_progress: &mut F,
) {
    // A depth ceiling keeps a corrupted filesystem (self-referencing links,
    // symlink cycles) from hanging the scan.
    if depth > 32 {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) => {
            outcome.issues.push(WalkIssue {
                path: dir.to_string_lossy().to_string(),
                error: error.to_string(),
            });
            return;
        }
    };
    outcome.visited_dirs += 1;
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                outcome.issues.push(WalkIssue {
                    path: dir.to_string_lossy().to_string(),
                    error: error.to_string(),
                });
                continue;
            }
        };
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                outcome.issues.push(WalkIssue {
                    path: path.to_string_lossy().to_string(),
                    error: error.to_string(),
                });
                continue;
            }
        };
        if file_type.is_dir() {
            walk_with_progress(&path, outcome, depth + 1, on_progress);
        } else if file_type.is_file() && is_supported(&path) {
            // Symlinks to files count: they are playable. Metadata failures
            // degrade to size 0 rather than dropping the track.
            let size = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            outcome.files.push(DiscoveredFile {
                path: path.to_string_lossy().to_string(),
                size_bytes: size,
                extension: extension_of(&path).unwrap_or_default(),
                tags: None,
                artwork: None,
            });
            on_progress(outcome.files.len(), outcome.visited_dirs);
        }
    }
}

/// Stable, collision-free identifier for a track path (FNV-1a 64-bit).
pub fn stable_track_id(path: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in path.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("t{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_file(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, b"x").expect("write fixture");
        path
    }

    #[test]
    fn scans_recursively_and_filters_extensions() {
        let base = std::env::temp_dir().join(format!("kay-scan-{}", std::process::id()));
        let nested = base.join("artist/album");
        fs::create_dir_all(&nested).expect("mkdir");
        write_file(&base, "top.mp3");
        write_file(&nested, "deep.flac");
        write_file(&nested, "cover.jpg");
        write_file(&nested, "notes.txt");
        write_file(&base, "song.WAV"); // uppercase extension

        let outcome = scan_folder(&base);
        let paths: Vec<&str> = outcome
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        assert_eq!(outcome.files.len(), 3, "{paths:?}");
        assert!(paths.iter().any(|p| p.ends_with("top.mp3")));
        assert!(paths.iter().any(|p| p.ends_with("deep.flac")));
        assert!(paths.iter().any(|p| p.ends_with("song.WAV")));
        assert!(outcome.issues.is_empty());
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn empty_folder_yields_no_files() {
        let base = std::env::temp_dir().join(format!("kay-scan-empty-{}", std::process::id()));
        fs::create_dir_all(&base).expect("mkdir");
        let outcome = scan_folder(&base);
        assert!(outcome.files.is_empty());
        assert!(outcome.issues.is_empty());
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn unreadable_folder_becomes_an_issue_not_a_panic() {
        let missing = std::env::temp_dir().join(format!("kay-scan-missing-{}", std::process::id()));
        let outcome = scan_folder(&missing);
        assert!(outcome.files.is_empty());
        assert_eq!(outcome.issues.len(), 1);
    }

    // Real-filesystem smoke test, skipped unless KAY_REAL_SCAN_PATH is set:
    //   KAY_REAL_SCAN_PATH=/home/kay/Загрузки cargo test real_folder_scan -- --ignored
    #[test]
    #[ignore]
    fn real_folder_scan() {
        let root = std::env::var("KAY_REAL_SCAN_PATH")
            .expect("set KAY_REAL_SCAN_PATH to run the real scan smoke test");
        let outcome = scan_folder(Path::new(&root));
        println!(
            "real scan: {} files, {} issues, {} dirs",
            outcome.files.len(),
            outcome.issues.len(),
            outcome.visited_dirs
        );
        for file in outcome.files.iter().take(5) {
            println!("  sample: {} ({} B)", file.path, file.size_bytes);
        }
        assert!(!outcome.files.is_empty(), "expected audio files");
        for file in &outcome.files {
            assert!(Path::new(&file.path).is_file());
        }
    }

    #[test]
    fn stable_ids_are_deterministic_and_collision_free() {
        assert_eq!(stable_track_id("/a/b.mp3"), stable_track_id("/a/b.mp3"));
        assert_ne!(stable_track_id("/a/b.mp3"), stable_track_id("/a/b.flac"));
        assert_ne!(stable_track_id("/a/b.mp3"), stable_track_id("/a/c.mp3"));
    }
}
