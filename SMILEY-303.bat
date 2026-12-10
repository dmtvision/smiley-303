@echo off
rem SMILEY-303 desktop launcher (Windows).
rem Starts the local server, then opens the app in an Edge/Chrome app window.
rem Use "SMILEY-303.bat --simulate" to start without connecting to a TD-3 over USB.
title SMILEY-303 - Behringer TD-3 / TD-3-MO controller
cd /d "%~dp0"

if not defined SMILEY303_PORT set SMILEY303_PORT=3030
set URL=http://127.0.0.1:%SMILEY303_PORT%

where python >nul 2>nul
if errorlevel 1 (
    echo Python was not found. Install Python 3.10+ from python.org and tick "Add python.exe to PATH".
    pause
    exit /b 1
)

python -c "import fastapi, uvicorn, mido, rtmidi, multipart" >nul 2>nul
if errorlevel 1 (
    echo Some Python packages are missing. Installing them now with:
    echo     python -m pip install -r requirements.txt
    python -m pip install -r requirements.txt
    if errorlevel 1 (
        echo Installation failed. See the messages above.
        pause
        exit /b 1
    )
)

echo.
echo   SMILEY-303 :: Behringer TD-3 / TD-3-MO controller
echo   Starting the local server on %URL%
echo   Close the "SMILEY-303 Server" window to stop the app.
echo.

rem Start the server in its own (minimised) window.
start "SMILEY-303 Server" /min python -m acid303.server %*

rem Give the server a moment to start.
timeout /t 2 /nobreak >nul

rem Open in a chromeless Edge or Chrome window, otherwise in the default browser.
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
    start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=%URL% --window-size=1440,900
) else if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
    start "" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" --app=%URL% --window-size=1440,900
) else if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
    start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=%URL% --window-size=1440,900
) else (
    start "" %URL%
)
