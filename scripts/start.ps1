<#
.SYNOPSIS
  Start the PanelProse engine (127.0.0.1:8000) and reader (localhost:3000) together.

.EXAMPLE
  .\scripts\start.ps1              # uses API keys from the OS keychain or engine\.env
  .\scripts\start.ps1 -LocalOnly   # never send chapter text to a cloud model
#>
param(
    [switch]$LocalOnly,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$root = Resolve-Path "$PSScriptRoot\.."
$engineDir = Join-Path $root "engine"
$readerDir = Join-Path $root "reader"

foreach ($tool in "uv", "npm") {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        Write-Error "$tool was not found on PATH. See the Quickstart in README.md."
    }
}

if (-not (Test-Path (Join-Path $engineDir ".venv"))) {
    Write-Host "Installing engine dependencies..." -ForegroundColor Cyan
    Push-Location $engineDir; uv sync; Pop-Location
}
if (-not (Test-Path (Join-Path $readerDir "node_modules"))) {
    Write-Host "Installing reader dependencies..." -ForegroundColor Cyan
    Push-Location $readerDir; npm install; Pop-Location
}

$engineArgs = @("run")
if (Test-Path (Join-Path $engineDir ".env")) { $engineArgs += @("--env-file", ".env") }
$engineArgs += @("python", "-m", "uvicorn", "panelprose.api:app", "--host", "127.0.0.1", "--port", "8000")

if ($LocalOnly) {
    $env:PANELPROSE_LOCAL_ONLY = "1"
    Write-Host "Local-only mode: no chapter text will be sent to cloud models." -ForegroundColor Yellow
} else {
    Write-Host "Note: when a Groq or Gemini key is configured, chapter text is sent to that provider for speaker attribution. Use -LocalOnly to prevent this." -ForegroundColor DarkGray
}

Write-Host "Starting engine on http://127.0.0.1:8000 ..." -ForegroundColor Cyan
$engine = Start-Process -FilePath "uv" -ArgumentList $engineArgs -WorkingDirectory $engineDir -PassThru -NoNewWindow

try {
    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        try {
            Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" -TimeoutSec 1 | Out-Null
            $ready = $true; break
        } catch { Start-Sleep -Milliseconds 500 }
    }
    if (-not $ready) { throw "The engine did not start within 30 seconds." }

    if (-not $NoBrowser) {
        Start-Job -ScriptBlock { Start-Sleep -Seconds 6; Start-Process "http://localhost:3000" } | Out-Null
    }
    Write-Host "Starting reader on http://localhost:3000 (Ctrl+C stops both) ..." -ForegroundColor Cyan
    Write-Host "Try the demo: import demo\the_fog_at_pier_nine.txt from the library." -ForegroundColor Green
    Push-Location $readerDir
    npm run dev
} finally {
    Pop-Location -ErrorAction SilentlyContinue
    if ($engine -and -not $engine.HasExited) {
        Write-Host "Stopping engine..." -ForegroundColor Cyan
        Stop-Process -Id $engine.Id -Force -ErrorAction SilentlyContinue
        Get-CimInstance Win32_Process -Filter "ParentProcessId=$($engine.Id)" -ErrorAction SilentlyContinue |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    }
}
