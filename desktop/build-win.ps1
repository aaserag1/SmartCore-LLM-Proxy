$ErrorActionPreference = "Stop"
$desktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $desktopDir

Push-Location $repoRoot
try {
    Write-Host "=== 1. Building React UI (app/dist) ==="
    Push-Location (Join-Path $repoRoot "app")
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
    Pop-Location

    $venvPy = Join-Path $repoRoot ".venv\Scripts\python.exe"
    if (-not (Test-Path $venvPy)) { $venvPy = "python" }

    $outBackendDir = Join-Path $desktopDir "resources\backend"
    New-Item -ItemType Directory -Force -Path $outBackendDir | Out-Null

    Write-Host "=== 2. Building standalone smartcore-backend.exe ==="
    & $venvPy -m PyInstaller `
        --noconfirm `
        --clean `
        --onedir `
        --console `
        --name smartcore-backend `
        --distpath $outBackendDir `
        --workpath (Join-Path $repoRoot "build\pyinstaller") `
        --specpath (Join-Path $repoRoot "build") `
        --paths (Join-Path $repoRoot "scripts") `
        --collect-data playwright `
        --hidden-import browser_agent `
        --hidden-import chat_engine `
        --hidden-import check_config `
        --hidden-import doctor `
        --hidden-import media_studio `
        --hidden-import metrics_callback `
        --hidden-import presets `
        --hidden-import stats `
        --hidden-import studio_admin_routes `
        --hidden-import studio_bridge_routes `
        --hidden-import studio_browser_routes `
        --hidden-import studio_chat_routes `
        --hidden-import studio_computer_routes `
        --hidden-import studio_media_routes `
        --hidden-import studio_gateway_api `
        --hidden-import studio_models `
        --hidden-import studio_workspace_routes `
        --hidden-import studio_runtime `
        --hidden-import start_proxy `
        --hidden-import web_bridge `
        --hidden-import workspace_agent `
        --hidden-import computer_agent `
        --hidden-import agent_protocol `
        --hidden-import command_runner `
        --hidden-import skills `
        --hidden-import studio_skills_routes `
        --hidden-import mcp_client `
        --hidden-import mcp_agent `
        --hidden-import studio_mcp_routes `
        --hidden-import websockets `
        --hidden-import playwright `
        --hidden-import playwright.async_api `
        --hidden-import uvicorn.logging `
        --hidden-import uvicorn.loops.auto `
        --hidden-import uvicorn.protocols.http.auto `
        --hidden-import uvicorn.protocols.websockets.auto `
        --hidden-import uvicorn.protocols.websockets.websockets_impl `
        --hidden-import uvicorn.lifespan.on `
        --exclude-module litellm `
        --exclude-module polars `
        --exclude-module boto3 `
        --exclude-module botocore `
        --exclude-module azure `
        --exclude-module numpy `
        --exclude-module openai `
        --exclude-module tiktoken `
        --exclude-module tokenizers `
        (Join-Path $repoRoot "scripts\studio_api.py")
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed" }

    Write-Host "=== 3. Packaging Windows NSIS Installer & Portable .exe ==="
    $releaseDir = Join-Path $desktopDir "release"
    Get-Process -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and $_.Path.StartsWith($releaseDir, [System.StringComparison]::OrdinalIgnoreCase)
    } | Stop-Process -Force -ErrorAction SilentlyContinue
    if (Test-Path $releaseDir) {
        Start-Sleep -Milliseconds 300
        Remove-Item -Recurse -Force $releaseDir
    }
    Push-Location $desktopDir
    if (-not (Test-Path (Join-Path $desktopDir "node_modules"))) {
        Write-Host "Installing Electron packaging dependencies (desktop/node_modules)..."
        npm install
        if ($LASTEXITCODE -ne 0) { throw "desktop npm install failed" }
    }
    $env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
    npm run dist:win
    if ($LASTEXITCODE -ne 0) { throw "electron-builder failed" }
    Pop-Location

    Write-Host "=== Done! Artifacts in desktop\release ==="
    Get-ChildItem -Path (Join-Path $desktopDir "release") -Filter "*.exe" | Select-Object Name, Length
}
finally {
    Pop-Location
}
