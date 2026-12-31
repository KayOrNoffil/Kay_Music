//! Locates the GStreamer runtime bundled next to the installed executable.
//!
//! The installer puts the GStreamer core DLLs in the application directory and
//! its plugins in `gstreamer-plugins/`. Development builds do not have that
//! directory and keep using the system-wide GStreamer installation.

use std::env;
use std::path::PathBuf;

fn set_env(key: &str, value: &str) {
    // Called from Tauri's setup hook before any GStreamer thread starts.
    unsafe { env::set_var(key, value) };
}

pub fn configure() {
    let Ok(exe) = env::current_exe() else {
        return;
    };
    let Some(root) = exe.parent() else {
        return;
    };

    let plugin_dir = root.join("gstreamer-plugins");
    if !plugin_dir.is_dir() {
        return;
    }

    let Ok(plugin_path) = env::join_paths([&plugin_dir]) else {
        return;
    };
    let plugin_path = plugin_path.to_string_lossy().into_owned();

    // Use the bundled plugin tree explicitly. Setting the system path too
    // prevents GStreamer from also picking up plugins from another installation.
    set_env("GST_PLUGIN_PATH", &plugin_path);
    set_env("GST_PLUGIN_PATH_1_0", &plugin_path);
    set_env("GST_PLUGIN_SYSTEM_PATH", &plugin_path);
    set_env("GST_PLUGIN_SYSTEM_PATH_1_0", &plugin_path);

    let scanner = root.join("gst-plugin-scanner.exe");
    if scanner.is_file() {
        set_env("GST_PLUGIN_SCANNER", &scanner.to_string_lossy());
    }

    // gst_pipeline::gstreamer_ca_file() resolves the CA bundle from this base.
    let root_text = root.to_string_lossy();
    set_env("GSTREAMER_1_0_ROOT_MSVC_X86_64", &root_text);
    set_env("GSTREAMER_1_0_ROOT_X86_64", &root_text);

    let gio_modules: PathBuf = root.join("gstreamer-gio");
    if gio_modules.is_dir() {
        set_env("GIO_EXTRA_MODULES", &gio_modules.to_string_lossy());
    }

    log::info!(
        "using bundled GStreamer runtime at {} (plugins: {})",
        root.display(),
        plugin_path
    );
}
