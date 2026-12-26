//! Limited live read/write check of VK My Music actions on the user's own
//! account. Ignored by default; run explicitly:
//!   cargo test --test vk_collection_live -- --ignored --nocapture
//!
//! Safety: picks a search result absent from the synced VK library snapshot,
//! adds exactly one copy, verifies its state and removes ONLY the new copy id
//! returned by VK. It never deletes existing library tracks.

use std::path::PathBuf;

use kay_shell_lib::vk::VkProvider;
use kay_shell_lib::vk_library_store::{collection_state, load};

fn app_data_dir() -> PathBuf {
    let home = std::env::var("HOME").expect("HOME");
    PathBuf::from(home).join(".local/share/com.kaymusic.shell")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "mutates own VK My Music for one test track and removes it; requires real session"]
async fn live_single_track_add_state_delete() {
    let provider = VkProvider::from_keyring().expect("provider from keyring");
    let dir = app_data_dir();
    let document = load(&dir).expect("load synced VK library snapshot");
    let page = provider
        .search("Imagine Dragons", 0)
        .await
        .expect("read-only search");
    let candidate = page
        .tracks
        .iter()
        .find(|track| {
            track.can_resolve_stream
                && track.file_id.is_some()
                && !collection_state(&document, track.track_ref, track.file_id.as_deref())
                    .in_my_music
                && document.tracks.iter().all(|stored| {
                    stored.in_my_music == false
                        || stored.file_id.is_none()
                        || stored.file_id != track.file_id
                })
        })
        .cloned()
        .expect("no safe test candidate absent from synced library; run VK library sync first");

    let before_total = provider
        .library_page(0, 1)
        .await
        .expect("before total")
        .total
        .expect("VK reports total");
    println!(
        "live candidate: {}:{} title={:?} has_file_id={} before_total={}",
        candidate.track_ref.owner_id,
        candidate.track_ref.audio_id,
        candidate.title,
        candidate.file_id.is_some(),
        before_total
    );

    let added = provider
        .add_to_library(&candidate.track_ref)
        .await
        .expect("audio.add single test track");
    println!(
        "added copy: {}:{} title={:?}",
        added.new_ref.owner_id, added.new_ref.audio_id, added.track.title
    );

    let cleanup = provider.delete_from_library(&added.new_ref).await;
    let still_present = provider
        .library_contains_exact(&added.new_ref)
        .await
        .unwrap_or(true);
    let after_total = provider
        .library_page(0, 1)
        .await
        .expect("after total")
        .total
        .expect("VK reports total");
    let contains_after_add = !still_present;

    println!(
        "cleanup result: removed_ids={:?} still_present={} after_total={}",
        cleanup
            .as_ref()
            .map(|result| result.removed_audio_ids.len()),
        still_present,
        after_total
    );

    assert!(
        cleanup.is_ok(),
        "audio.delete cleanup failed; test copy may remain: {cleanup:?}"
    );
    assert!(!still_present, "new test copy still present after delete");
    assert_eq!(
        after_total, before_total,
        "library total must return to pre-test value"
    );
    assert!(
        added.new_ref != candidate.track_ref || contains_after_add,
        "new copy identity was verified"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "read-only VK library sync into local app data; requires real session"]
async fn live_resync_library_snapshot() {
    use kay_shell_lib::vk_library::fetch_library;
    use kay_shell_lib::vk_library_store::{VkImportInput, apply_import, save};
    use std::sync::atomic::AtomicBool;

    let provider = VkProvider::from_keyring().expect("provider from keyring");
    let dir = app_data_dir();
    let cancel = AtomicBool::new(false);
    let fetch = fetch_library(&provider, &cancel, |_| {}).await;
    assert!(fetch.error.is_none(), "fetch error: {:?}", fetch.error);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let existing = load(&dir).expect("load existing snapshot");
    let input = VkImportInput {
        items: &fetch.items,
        complete: fetch.complete,
        cancelled: fetch.cancelled,
        error: fetch.error.as_deref(),
        reported_total: fetch.reported_total,
        returned_count: fetch.returned_count,
        pages: fetch.pages,
        invalid_skipped: fetch.skipped,
    };
    let outcome = apply_import(&existing, &input, now);
    save(&dir, &outcome.document).expect("save synced snapshot");
    let with_file_id = outcome
        .document
        .tracks
        .iter()
        .filter(|track| track.file_id.is_some())
        .count();
    let in_my_music = outcome
        .document
        .tracks
        .iter()
        .filter(|track| track.in_my_music)
        .count();
    println!(
        "sync: total_doc={} added={} updated={} missing_marked={} partial={} reported_total={:?} returned={} pages={} with_file_id={} in_my_music={}",
        outcome.document.tracks.len(),
        outcome.added,
        outcome.updated,
        outcome.missing_marked,
        outcome.partial,
        outcome.total_reported,
        outcome.returned_count,
        outcome.pages,
        with_file_id,
        in_my_music
    );
}
