//! Real read-only VK provider check against the connected user session.
//!
//! Ignored by default; run explicitly with:
//!   cargo test --test vk_provider_live -- --ignored --nocapture
//!
//! Only read-only `audio.search` and `audio.getById` are used. The signed
//! stream URL is never printed (only length/redaction flags).

use kay_shell_lib::vk::VkProvider;

#[tokio::test]
#[ignore = "uses the real VK session from Secret Service; read-only"]
async fn live_read_only_search_and_resolve() {
    let provider = VkProvider::from_keyring().expect("provider from keyring");
    let page = provider
        .search("Imagine Dragons", 0)
        .await
        .expect("read-only audio.search");
    assert!(!page.tracks.is_empty(), "search returned no tracks");

    let track = &page.tracks[0];
    println!(
        "search: total={:?} returned={} first={{ provider={} id={} title={:?} artist={:?} duration={:?} album={} artwork={} has_lyrics={:?} explicit={:?} can_resolve_stream={} }}",
        page.total,
        page.tracks.len(),
        track.provider_id,
        track.id,
        track.title,
        track.artist,
        track.duration_sec,
        track.album.is_some(),
        track.artwork_url.is_some(),
        track.has_lyrics,
        track.explicit,
        track.can_resolve_stream,
    );

    let resolved = provider
        .resolve_stream(&track.track_ref)
        .await
        .expect("read-only stream resolve");
    let debug = format!("{:?}", resolved);
    assert!(debug.contains("[redacted]"));
    assert!(!debug.contains(&resolved.uri));
    assert!(!debug.contains("siren="));
    println!(
        "resolve_stream: format={} content_type={:?} uri_len={} uri_redacted={} track_id={}",
        resolved.format.as_str(),
        resolved.content_type,
        resolved.uri.len(),
        !debug.contains(&resolved.uri),
        resolved.track_id,
    );
}

#[tokio::test]
#[ignore = "uses the real VK session from Secret Service; read-only"]
async fn live_read_only_personal_library_page() {
    let provider = VkProvider::from_keyring().expect("provider from keyring");
    let page = provider
        .library_page(0, 5)
        .await
        .expect("read-only audio.get");
    println!(
        "library page: total={:?} returned={} skipped={}",
        page.total,
        page.tracks.len(),
        page.skipped
    );
    if let Some(first) = page.tracks.first() {
        println!(
            "first library track: {{ provider={} id={} title={:?} artist_present={} duration={:?} album={} artwork={} has_lyrics={:?} explicit={:?} can_resolve_stream={} }}",
            first.provider_id,
            first.id,
            first.title,
            first.artist.is_some(),
            first.duration_sec,
            first.album.is_some(),
            first.artwork_url.is_some(),
            first.has_lyrics,
            first.explicit,
            first.can_resolve_stream,
        );
        assert!(!format!("{first:?}").contains("vkuseraudio"));
    }
}
