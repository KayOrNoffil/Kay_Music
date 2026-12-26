//! Read-only live check for Phase 2/3 metadata + playlists (no mutations).
//! Run explicitly:
//!   cargo test --test vk_metadata_playlists_live -- --ignored --nocapture

use kay_shell_lib::vk::VkProvider;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "read-only real VK API check; requires stored session"]
async fn live_read_only_metadata_and_playlists() {
    let provider = VkProvider::from_keyring().expect("provider");
    let uid = provider.current_user_id().await.expect("current user id");
    println!("uid_present={}", uid > 0);

    let search = provider.search("Imagine Dragons", 0).await.expect("search");
    let first = search.tracks.first().expect("search track");
    println!(
        "search: total={:?} returned={} first={{ title={:?} genre={:?} artists={} album={} artwork={} file_id={} release={} }}",
        search.total,
        search.tracks.len(),
        first.title,
        first.genre,
        first.artists.len(),
        first.album.is_some(),
        first.artwork_url.is_some(),
        first.file_id.is_some(),
        first.release_audio_id.is_some(),
    );

    let library = provider.library_page(0, 10).await.expect("library");
    let genres = library
        .tracks
        .iter()
        .filter_map(|track| track.genre.as_deref())
        .collect::<Vec<_>>();
    println!(
        "library page: total={:?} returned={} with_genre={} with_artists={} with_album_art={}",
        library.total,
        library.tracks.len(),
        genres.len(),
        library
            .tracks
            .iter()
            .filter(|track| !track.artists.is_empty())
            .count(),
        library
            .tracks
            .iter()
            .filter(|track| track.artwork_url.is_some())
            .count(),
    );

    let playlists = provider
        .playlists_page(uid, 0, 10)
        .await
        .expect("playlists");
    println!(
        "playlists: total={:?} returned={} skipped={}",
        playlists.total,
        playlists.playlists.len(),
        playlists.skipped
    );
    if let Some(playlist) = playlists.playlists.first() {
        println!(
            "first playlist: id={} owner={} kind={} count={} tracks_meta={} can_edit={} can_delete={} cover={} year={:?} genres={}",
            playlist.playlist_id,
            playlist.owner_id,
            playlist.kind,
            playlist.track_count,
            playlist.track_count,
            playlist.can_edit,
            playlist.can_delete,
            playlist.cover_url.is_some(),
            playlist.year,
            playlist.genres.len(),
        );
        let tracks = provider
            .playlist_tracks_page(playlist.owner_id, playlist.playlist_id, 0, 5)
            .await
            .expect("playlist tracks");
        println!(
            "playlist tracks page: total={:?} returned={} first_ref={} first_artwork={}",
            tracks.total,
            tracks.tracks.len(),
            tracks
                .tracks
                .first()
                .map(|track| format!("{}:{}", track.track_ref.owner_id, track.track_ref.audio_id))
                .unwrap_or_default(),
            tracks
                .tracks
                .first()
                .map(|track| track.artwork_url.is_some())
                .unwrap_or(false),
        );
    }
}
