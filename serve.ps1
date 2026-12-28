param(
    [int]$Port = 8081
)

$target = Join-Path $PSScriptRoot 'scripts\serve.ps1'
if (-not (Test-Path $target)) {
    Write-Error "File tidak ditemukan: $target"
    exit 1
}

if ($Port -gt 0) {
    & $target -Port $Port
} else {
    & $target
}
