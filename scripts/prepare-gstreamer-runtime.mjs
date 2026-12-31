// Stages the GStreamer runtime that Tauri bundles into the KAY Music installer.
// The source is the GStreamer MSVC installation pointed to by the usual
// GSTREAMER_1_0_ROOT_MSVC_X86_64 / GSTREAMER_1_0_ROOT_X86_64 environment vars.
//
// Output layout (src-tauri/gstreamer-runtime, ignored by git):
//   bin/*.dll                 -> installed next to kay-shell.exe
//   plugins/*.dll             -> installed as gstreamer-plugins/
//   gio/*.dll                 -> installed as gstreamer-gio/
//   etc/ssl/certs/...         -> installed as etc/ssl/certs/ (CA bundle)
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = join(repoRoot, "src-tauri", "gstreamer-runtime");
const sourceRoot = process.env.GSTREAMER_1_0_ROOT_MSVC_X86_64
  || process.env.GSTREAMER_1_0_ROOT_X86_64;

if (!sourceRoot) {
  console.error("GStreamer root not found. Set GSTREAMER_1_0_ROOT_MSVC_X86_64 first.");
  process.exit(1);
}

const source = {
  bin: join(sourceRoot, "bin"),
  plugins: join(sourceRoot, "lib", "gstreamer-1.0"),
  gio: join(sourceRoot, "lib", "gio", "modules"),
};
const certFile = join(sourceRoot, "etc", "ssl", "certs", "ca-certificates.crt");
const scannerFile = join(sourceRoot, "libexec", "gstreamer-1.0", "gst-plugin-scanner.exe");

for (const [name, dir] of Object.entries(source)) {
  if (!existsSync(dir)) {
    console.error(`GStreamer ${name} directory is missing: ${dir}`);
    process.exit(1);
  }
}

rmSync(outRoot, { recursive: true, force: true });
for (const dir of ["bin", "plugins", "gio", "etc/ssl/certs"]) {
  mkdirSync(join(outRoot, dir), { recursive: true });
}

let files = 0;
let bytes = 0;

function copyDlls(fromDir, toDir) {
  for (const name of readdirSync(fromDir)) {
    if (!name.toLowerCase().endsWith(".dll")) continue;
    const from = join(fromDir, name);
    if (!statSync(from).isFile()) continue;
    copyFileSync(from, join(toDir, name));
    files += 1;
    bytes += statSync(from).size;
  }
}

// All core and third-party DLLs. They must sit next to kay-shell.exe because
// Windows resolves the app's import table from the executable directory.
copyDlls(source.bin, join(outRoot, "bin"));
// GStreamer plugins are loaded later by the app from gstreamer-plugins/.
copyDlls(source.plugins, join(outRoot, "plugins"));
// GIO's TLS module (gioopenssl) is loaded by libsoup for HTTPS streams.
copyDlls(source.gio, join(outRoot, "gio"));
// GStreamer imports VCRUNTIME140.dll. Include the VC runtime app-locally so a
// clean Windows install does not depend on a separate redistributable.
const system32 = join(process.env.SystemRoot || "C:\\Windows", "System32");
const vcRuntime = [
  "concrt140.dll",
  "msvcp140.dll",
  "msvcp140_1.dll",
  "msvcp140_2.dll",
  "msvcp140_atomic_wait.dll",
  "msvcp140_codecvt_ids.dll",
  "vcruntime140.dll",
  "vcruntime140_1.dll",
  "vcruntime140_threads.dll",
];
for (const name of vcRuntime) {
  const from = join(system32, name);
  if (!existsSync(from)) {
    console.warn(`VC runtime file not found, skipping: ${from}`);
    continue;
  }
  copyFileSync(from, join(outRoot, "bin", name));
  files += 1;
  bytes += statSync(from).size;
}

// HTTPS streams need this CA bundle; gst_pipeline resolves it from etc/ssl/certs.
if (!existsSync(certFile)) {
  console.error(`GStreamer CA bundle is missing: ${certFile}`);
  process.exit(1);
}
copyFileSync(certFile, join(outRoot, "etc", "ssl", "certs", "ca-certificates.crt"));
files += 1;
bytes += statSync(certFile).size;

// GStreamer uses this helper when scanning the plugin tree the first time.
if (!existsSync(scannerFile)) {
  console.error(`GStreamer plugin scanner is missing: ${scannerFile}`);
  process.exit(1);
}
copyFileSync(scannerFile, join(outRoot, "bin", "gst-plugin-scanner.exe"));
files += 1;
bytes += statSync(scannerFile).size;

if (files === 0) {
  console.error("No GStreamer files were staged.");
  process.exit(1);
}

console.log(`Prepared GStreamer runtime: ${files} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
console.log(`  from ${sourceRoot}`);
console.log(`  to   ${outRoot}`);
