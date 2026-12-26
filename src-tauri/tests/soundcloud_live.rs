//! Live read-only SoundCloud checks for SC-06. Ignored by default; run after
//! authenticating through the isolated WebView, with a valid Secret Service
//! item `webview_oauth_token`.
//!
//! No output contains tokens, cookies, client ids or signed URLs.

use std::sync::Arc;

use kay_shell_lib::soundcloud::api::SoundCloudApi;
use kay_shell_lib::soundcloud::models::SoundCloudSearchItem;
use kay_shell_lib::soundcloud::provider::SoundCloudProvider;
use kay_shell_lib::soundcloud::web_api::{SoundCloudLibrarySection, WebApiRuntime};
use kay_shell_lib::soundcloud::web_session::WebSession;

#[tokio::test]
#[ignore = "live read-only SoundCloud session test; requires WebView login"]
async fn live_web_session_library_and_stream() {
    let session = Arc::new(WebSession::new().expect("web session"));
    assert!(session.has_token(), "webview_oauth_token is missing");
    let user = session.verify().await.expect("token must verify via /me");
    assert!(!user.id.is_empty());
    assert!(!user.username.is_empty());

    let api = WebApiRuntime::new(session.clone()).expect("web api");
    let provider = SoundCloudProvider::from_web_session(session.clone()).expect("provider");
    let status = provider.status();
    assert!(status.connected);
    assert!(status.unofficial_enabled);
    assert!(status.account_id.is_some());

    let mut liked_track: Option<String> = None;
    for section in [
        SoundCloudLibrarySection::Liked,
        SoundCloudLibrarySection::History,
        SoundCloudLibrarySection::OwnTracks,
        SoundCloudLibrarySection::Followings,
        SoundCloudLibrarySection::Playlists,
    ] {
        let page = api
            .library_page(section, 0, 25)
            .await
            .unwrap_or_else(|error| panic!("library section {section:?} failed: {error:?}"));
        println!(
            "section={section:?} items={} skipped={} has_more={}",
            page.items.len(),
            page.skipped,
            page.has_more
        );
        if liked_track.is_none() {
            if let Some(SoundCloudSearchItem::Track(track)) = page.items.first() {
                if track.can_resolve_stream && !track.is_preview {
                    liked_track = Some(track.id.clone());
                }
            }
        }
    }

    let track_id = liked_track.expect("at least one playable track in personal library");
    for kind in [
        kay_shell_lib::soundcloud::SoundCloudSearchKind::Tracks,
        kay_shell_lib::soundcloud::SoundCloudSearchKind::Users,
        kay_shell_lib::soundcloud::SoundCloudSearchKind::Playlists,
        kay_shell_lib::soundcloud::SoundCloudSearchKind::Albums,
    ] {
        let page = api
            .search(&kay_shell_lib::soundcloud::SearchRequest {
                kind,
                query: "lofi".to_string(),
                offset: 0,
                limit: 5,
            })
            .await
            .expect("search must work");
        assert!(!page.items.is_empty());
        println!("search {kind:?} items={}", page.items.len());
    }

    let resolved = provider
        .resolve_stream(&track_id)
        .await
        .expect("stream must resolve for available track");
    assert!(resolved.uri.starts_with("https://"));
    assert!(!resolved.track_id.is_empty());
    println!(
        "resolved track={} protocol={} preset={} preview={}",
        resolved.track_id, resolved.protocol, resolved.preset, resolved.is_preview
    );

    // Spot-check that an invalid token is rejected cleanly by /me.
    let bogus = reqwest::Client::new()
        .get("https://api-v2.soundcloud.com/me?client_id=invalid")
        .header("Authorization", "OAuth invalid")
        .send()
        .await
        .expect("request");
    assert!(matches!(bogus.status().as_u16(), 401 | 403));
}
