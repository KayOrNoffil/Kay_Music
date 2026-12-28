// KAY is a GUI application: no console window in DEV or RELEASE builds.
#![windows_subsystem = "windows"]

fn main() {
    kay_shell_lib::run()
}
