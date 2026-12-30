@echo off
setlocal
set "ROOT=%~dp0"
set "TEMP=%ROOT%src-tauri\target\build-temp"
set "TMP=%TEMP%"
set "WEBVIEW2_USER_DATA_FOLDER=%ROOT%.webview2-profile"
if not exist "%TEMP%" mkdir "%TEMP%"
if not exist "%WEBVIEW2_USER_DATA_FOLDER%" mkdir "%WEBVIEW2_USER_DATA_FOLDER%"
call "C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if errorlevel 1 (
  echo Failed to initialize the Visual Studio build environment.
  pause
  exit /b 1
)
call npm run tauri dev
