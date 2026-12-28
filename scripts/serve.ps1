param(
    [int]$Port = 8081
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$EnvPath = Join-Path $ProjectRoot '.env'
$ProcessedDir = Join-Path $ProjectRoot 'data\processed'
$BaseGeoPath = Join-Path $ProcessedDir 'titik_pm_sppg.geojson'
$OverridesPath = Join-Path $ProcessedDir 'titik_pm_sppg_overrides.json'
$AuditLogPath = Join-Path $ProcessedDir 'audit_log.json'
$UsersOverridesPath = Join-Path $ProcessedDir 'users_overrides.json'

if (-not (Test-Path $ProcessedDir)) { New-Item -ItemType Directory -Path $ProcessedDir -Force | Out-Null }

# Load .env
$envMap = @{}
if (Test-Path $EnvPath) {
    foreach ($rawLine in (Get-Content -Path $EnvPath -Encoding UTF8)) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith('#') -or ($line -notmatch '=')) { continue }
        $pair = $line.Split('=', 2)
        $envMap[$pair[0].Trim()] = $pair[1].Trim().Trim('"').Trim("'")
    }
}

$apiKey = if ($env:ARCGIS_API_KEY) { $env:ARCGIS_API_KEY } elseif ($envMap.ContainsKey('ARCGIS_API_KEY')) { $envMap['ARCGIS_API_KEY'] } else { '' }
if ($Port -le 0) {
    if ($env:PORT) { $Port = [int]$env:PORT }
    elseif ($envMap.ContainsKey('PORT') -and $envMap['PORT']) { $Port = [int]$envMap['PORT'] }
    else { $Port = 8081 }
}

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$SessionTtlHours = 8
$Sessions = @{}

function Get-PasswordHash([string]$password, [string]$salt) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $inputBytes = [System.Text.Encoding]::UTF8.GetBytes("${salt}:${password}")
        $hashBytes = $sha.ComputeHash($inputBytes)
        return ([System.BitConverter]::ToString($hashBytes)).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function New-SessionToken() {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RNGCryptoServiceProvider]::Create()
    try {
        $rng.GetBytes($bytes)
        return ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
    } finally {
        $rng.Dispose()
    }
}

# Seed accounts (untuk pengujian lokal - hash SHA-256 + salt per akun)
$SeedUsers = @(
    @{
        user_id = 'usr-superadmin'
        username = 'superadmin'
        email = 'superadmin@sppg.local'
        nama = 'Administrator Pusat'
        role = 'superadmin'
        role_label = 'Superadmin'
        salt = 'sppg-sa-91a4'
        password_hash = (Get-PasswordHash 'SuperAdmin#2026' 'sppg-sa-91a4')
        scope_sppg = @('ALL')
        active = $true
    },
    @{
        user_id = 'usr-admin1'
        username = 'kepala.sppg'
        email = 'admin1@sppg.local'
        nama = 'Kepala SPPG Kesamben'
        role = 'admin1'
        role_label = 'Kepala SPPG'
        salt = 'sppg-a1-44c8'
        password_hash = (Get-PasswordHash 'KepalaSppg#2026' 'sppg-a1-44c8')
        scope_sppg = @('SPPG KESAMBEN 2', 'SPPG JOMBANG PODOROTO KESAMBEN', 'SPPG JOMBANG JOMBATAN', 'SPPG CARANGREJO')
        active = $true
    },
    @{
        user_id = 'usr-admin2'
        username = 'lapangan'
        email = 'admin2@sppg.local'
        nama = 'Asisten Lapangan'
        role = 'admin2'
        role_label = 'Asisten Lapangan'
        salt = 'sppg-a2-77e2'
        password_hash = (Get-PasswordHash 'Lapangan#2026' 'sppg-a2-77e2')
        scope_sppg = @('ALL')
        active = $true
    },
    @{
        user_id = 'usr-user'
        username = 'viewer'
        email = 'user@sppg.local'
        nama = 'Pengamat Publik'
        role = 'user'
        role_label = 'Read-Only Viewer'
        salt = 'sppg-u0-18f5'
        password_hash = (Get-PasswordHash 'Viewer#2026' 'sppg-u0-18f5')
        scope_sppg = @('ALL')
        active = $true
    }
)

function Load-JsonFile([string]$path, $defaultObj) {
    if (-not (Test-Path $path)) { return $defaultObj }
    try {
        $text = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
        if ([string]::IsNullOrWhiteSpace($text)) { return $defaultObj }
        return ($text | ConvertFrom-Json)
    } catch {
        return $defaultObj
    }
}

function Save-JsonFile([string]$path, $obj) {
    $json = $obj | ConvertTo-Json -Depth 15
    [System.IO.File]::WriteAllText($path, $json, $Utf8NoBom)
}

function Convert-PsObjectToHashtable($obj) {
    $ht = @{}
    if ($null -eq $obj) { return $ht }
    if ($obj -is [hashtable]) { return $obj.Clone() }
    foreach ($p in $obj.PSObject.Properties) {
        $ht[$p.Name] = $p.Value
    }
    return $ht
}

function Get-EffectiveUsers() {
    $overridesRaw = Load-JsonFile $UsersOverridesPath $null
    $ovMap = @{}
    if ($overridesRaw -and $overridesRaw.users) {
        foreach ($p in $overridesRaw.users.PSObject.Properties) {
            $ovMap[$p.Name] = Convert-PsObjectToHashtable $p.Value
        }
    }
    $result = @()
    foreach ($u in $SeedUsers) {
        $copy = $u.Clone()
        if ($ovMap.ContainsKey($u.user_id)) {
            $ov = $ovMap[$u.user_id]
            if ($ov.ContainsKey('nama') -and $ov['nama']) { $copy['nama'] = [string]$ov['nama'] }
            if ($ov.ContainsKey('active')) { $copy['active'] = [bool]$ov['active'] }
            if ($ov.ContainsKey('scope_sppg') -and $null -ne $ov['scope_sppg']) {
                $copy['scope_sppg'] = @($ov['scope_sppg'] | ForEach-Object { [string]$_ })
            }
        }
        $result += $copy
    }
    return $result
}

function Get-PublicUser($u) {
    return [ordered]@{
        user_id = $u['user_id']
        username = $u['username']
        email = $u['email']
        nama = $u['nama']
        role = $u['role']
        role_label = $u['role_label']
        scope_sppg = @($u['scope_sppg'])
        active = [bool]$u['active']
    }
}

function Get-OverridesState() {
    $raw = Load-JsonFile $OverridesPath $null
    $updated = @{}
    $created = New-Object System.Collections.Generic.List[object]
    $deleted = New-Object System.Collections.Generic.List[int]

    if ($null -ne $raw -and ($raw -is [psobject] -or $raw -is [hashtable])) {
        $rawHt = Convert-PsObjectToHashtable $raw
        if ($rawHt.ContainsKey('updated') -and $null -ne $rawHt['updated'] -and ($rawHt['updated'] -is [psobject] -or $rawHt['updated'] -is [hashtable])) {
            $updHt = Convert-PsObjectToHashtable $rawHt['updated']
            foreach ($k in $updHt.Keys) {
                $val = $updHt[$k]
                if ($null -ne $val -and ($val -is [psobject] -or $val -is [hashtable])) {
                    $updated[[string]$k] = Convert-PsObjectToHashtable $val
                }
            }
        }
        if ($rawHt.ContainsKey('created') -and $null -ne $rawHt['created']) {
            foreach ($c in @($rawHt['created'])) {
                if ($null -ne $c -and ($c -is [psobject] -or $c -is [hashtable])) {
                    $cHt = Convert-PsObjectToHashtable $c
                    if ($cHt.ContainsKey('properties') -and $null -ne $cHt['properties'] -and $cHt.ContainsKey('geometry') -and $null -ne $cHt['geometry']) {
                        $created.Add($c)
                    }
                }
            }
        }
        if ($rawHt.ContainsKey('deleted') -and $null -ne $rawHt['deleted']) {
            foreach ($d in @($rawHt['deleted'])) {
                $parsed = 0
                if ([int]::TryParse([string]$d, [ref]$parsed)) {
                    $deleted.Add($parsed)
                }
            }
        }
    }
    return @{ updated = $updated; created = $created; deleted = $deleted }
}

function Save-OverridesState($state) {
    $updatedOut = [ordered]@{}
    foreach ($k in ($state.updated.Keys | Sort-Object { [int]$_ })) {
        $updatedOut[$k] = $state.updated[$k]
    }
    $out = [ordered]@{
        updated_at = (Get-Date).ToUniversalTime().ToString('o')
        updated = $updatedOut
        created = @($state.created.ToArray())
        deleted = @($state.deleted.ToArray())
    }
    Save-JsonFile $OverridesPath $out
}

function Append-AuditLog($session, [string]$action, $featureId, [string]$featureName, [string[]]$changedFields, [string]$details) {
    $existing = Load-JsonFile $AuditLogPath @()
    $list = New-Object System.Collections.Generic.List[object]
    foreach ($item in @($existing)) {
        if ($null -ne $item) { $list.Add($item) }
    }
    $entry = [ordered]@{
        id = $list.Count + 1
        timestamp = (Get-Date).ToUniversalTime().ToString('o')
        user_id = if ($session) { $session['user_id'] } else { 'system' }
        nama = if ($session) { $session['nama'] } else { 'System' }
        role = if ($session) { $session['role'] } else { 'system' }
        action = $action
        feature_id = $featureId
        feature_name = $featureName
        changed_fields = @($changedFields)
        details = $details
    }
    $list.Add($entry)
    Save-JsonFile $AuditLogPath @($list.ToArray())
    return $entry
}

function Get-HaversineKm([double]$lat1, [double]$lon1, [double]$lat2, [double]$lon2) {
    $R = 6371.0
    $dLat = ($lat2 - $lat1) * [Math]::PI / 180.0
    $dLon = ($lon2 - $lon1) * [Math]::PI / 180.0
    $a = [Math]::Sin($dLat / 2) * [Math]::Sin($dLat / 2) +
         [Math]::Cos($lat1 * [Math]::PI / 180.0) * [Math]::Cos($lat2 * [Math]::PI / 180.0) *
         [Math]::Sin($dLon / 2) * [Math]::Sin($dLon / 2)
    $c = 2 * [Math]::Atan2([Math]::Sqrt($a), [Math]::Sqrt(1 - $a))
    return $R * $c
}

function Recompute-PmFields([hashtable]$props) {
    $b = $props['balita']; $m = $props['bumil']; $u = $props['busui']
    $vals = @()
    if ($null -ne $b) { $vals += [int]$b }
    if ($null -ne $m) { $vals += [int]$m }
    if ($null -ne $u) { $vals += [int]$u }
    if ($vals.Count -gt 0) {
        $sum = 0; foreach ($v in $vals) { $sum += $v }
        $props['total_pm'] = $sum
        $props['has_pm_values'] = $true
    } else {
        $props['total_pm'] = $null
        $props['has_pm_values'] = $false
    }
}

function Get-MergedGeoJson() {
    $base = Load-JsonFile $BaseGeoPath @{ type = 'FeatureCollection'; features = @() }
    $baseFeatures = @()
    if ($null -ne $base) {
        $baseHt = Convert-PsObjectToHashtable $base
        if ($baseHt.ContainsKey('features') -and $null -ne $baseHt['features']) {
            $baseFeatures = @($baseHt['features'])
        }
    }
    $state = Get-OverridesState
    $deletedSet = @{}
    foreach ($d in $state.deleted) { $deletedSet[[string]$d] = $true }

    $merged = New-Object System.Collections.Generic.List[object]

    foreach ($f in $baseFeatures) {
        if ($null -eq $f -or $null -eq $f.properties -or $null -eq $f.geometry -or $null -eq $f.geometry.coordinates) { continue }
        $rawCoords = @($f.geometry.coordinates)
        if ($rawCoords.Count -lt 2) { continue }
        $idStr = [string]$f.properties.id
        if (-not $idStr -or $deletedSet.ContainsKey($idStr)) { continue }
        $props = Convert-PsObjectToHashtable $f.properties
        $coords = @([double]$rawCoords[0], [double]$rawCoords[1])

        if ($state.updated.ContainsKey($idStr)) {
            $ov = $state.updated[$idStr]
            foreach ($k in $ov.Keys) {
                $props[$k] = $ov[$k]
            }
            if ($props.ContainsKey('longitude') -and $props.ContainsKey('latitude') -and $null -ne $props['longitude'] -and $null -ne $props['latitude']) {
                $coords = @([double]$props['longitude'], [double]$props['latitude'])
            }
            $props['is_edited'] = $true
        }

        if (-not $props.ContainsKey('verification_status')) { $props['verification_status'] = 'pending' }
        if (-not $props.ContainsKey('verification_note')) { $props['verification_note'] = $null }
        if (-not $props.ContainsKey('catatan_lapangan')) { $props['catatan_lapangan'] = $null }
        if (-not $props.ContainsKey('foto_url')) { $props['foto_url'] = $null }
        if (-not $props.ContainsKey('assigned_sppg')) { $props['assigned_sppg'] = $null }

        $merged.Add([ordered]@{
            type = 'Feature'
            geometry = [ordered]@{ type = 'Point'; coordinates = $coords }
            properties = $props
        })
    }

    foreach ($cf in $state.created) {
        if ($null -eq $cf -or $null -eq $cf.properties -or $null -eq $cf.geometry -or $null -eq $cf.geometry.coordinates) { continue }
        $rawCCoords = @($cf.geometry.coordinates)
        if ($rawCCoords.Count -lt 2) { continue }
        $idStr = [string]$cf.properties.id
        if (-not $idStr -or $deletedSet.ContainsKey($idStr)) { continue }
        $props = Convert-PsObjectToHashtable $cf.properties
        $coords = @([double]$rawCCoords[0], [double]$rawCCoords[1])
        if ($state.updated.ContainsKey($idStr)) {
            $ov = $state.updated[$idStr]
            foreach ($k in $ov.Keys) { $props[$k] = $ov[$k] }
            if ($null -ne $props['longitude'] -and $null -ne $props['latitude']) {
                $coords = @([double]$props['longitude'], [double]$props['latitude'])
            }
        }
        $props['is_custom'] = $true
        $merged.Add([ordered]@{
            type = 'Feature'
            geometry = [ordered]@{ type = 'Point'; coordinates = $coords }
            properties = $props
        })
    }

    # Hitung nearest_sppg untuk pemetaan binaan otomatis
    $sppgHubs = @($merged | Where-Object { $_.properties['kategori'] -eq 'SPPG' })
    foreach ($feat in $merged) {
        $fp = $feat.properties
        if ($fp['kategori'] -eq 'SPPG') {
            $fp['nearest_sppg'] = $fp['nama']
            if (-not $fp['assigned_sppg']) { $fp['assigned_sppg'] = $fp['nama'] }
        } elseif ($sppgHubs.Count -gt 0) {
            $lat = [double]$feat.geometry.coordinates[1]
            $lon = [double]$feat.geometry.coordinates[0]
            $bestName = $null; $bestDist = [double]::MaxValue
            foreach ($hub in $sppgHubs) {
                $d = Get-HaversineKm $lat $lon ([double]$hub.geometry.coordinates[1]) ([double]$hub.geometry.coordinates[0])
                if ($d -lt $bestDist) { $bestDist = $d; $bestName = $hub.properties['nama'] }
            }
            $fp['nearest_sppg'] = $bestName
            if (-not $fp['assigned_sppg']) { $fp['assigned_sppg'] = $bestName }
        }
    }

    return [ordered]@{
        type = 'FeatureCollection'
        features = @($merged.ToArray())
        meta = [ordered]@{
            base_count = $baseFeatures.Count
            override_count = $state.updated.Count
            created_count = $state.created.Count
            deleted_count = $state.deleted.Count
            merged_count = $merged.Count
        }
    }
}

function Send-JsonResponse($res, [string]$method, [int]$statusCode, $payload) {
    $json = $payload | ConvertTo-Json -Depth 15 -Compress
    $bytes = $Utf8NoBom.GetBytes($json)
    $res.StatusCode = $statusCode
    $res.ContentType = 'application/json; charset=utf-8'
    $res.Headers.Add('Cache-Control', 'no-store')
    $res.ContentLength64 = $bytes.Length
    if ($method -ne 'HEAD') { $res.OutputStream.Write($bytes, 0, $bytes.Length) }
}

function Read-JsonBody($req) {
    $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
    try {
        $raw = $reader.ReadToEnd()
        if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
        return ($raw | ConvertFrom-Json)
    } finally {
        $reader.Dispose()
    }
}

function Get-AuthenticatedSession($req) {
    $auth = $req.Headers['Authorization']
    if (-not $auth -or -not $auth.StartsWith('Bearer ')) { return $null }
    $token = $auth.Substring(7).Trim()
    if (-not $token -or -not $Sessions.ContainsKey($token)) { return $null }
    $sess = $Sessions[$token]
    $exp = [DateTime]::Parse($sess['expires_at']).ToUniversalTime()
    if ([DateTime]::UtcNow -gt $exp) {
        $Sessions.Remove($token)
        return $null
    }
    # Sinkronkan active/scope terbaru
    $effUser = Get-EffectiveUsers | Where-Object { $_['user_id'] -eq $sess['user_id'] } | Select-Object -First 1
    if (-not $effUser -or -not $effUser['active']) {
        $Sessions.Remove($token)
        return $null
    }
    $sess['nama'] = $effUser['nama']
    $sess['scope_sppg'] = @($effUser['scope_sppg'])
    return @{ token = $token; session = $sess }
}

function Test-ScopeAccess($session, $featureProps) {
    $role = $session['role']
    if ($role -eq 'superadmin' -or $role -eq 'admin2') { return $true }
    if ($role -eq 'user') { return $false }
    if ($role -eq 'admin1') {
        $scope = @($session['scope_sppg'])
        if ($scope -contains 'ALL') { return $true }
        $name = [string]$featureProps['nama']
        $assigned = [string]$featureProps['assigned_sppg']
        $nearest = [string]$featureProps['nearest_sppg']
        foreach ($s in $scope) {
            if (($name -and $name -ieq $s) -or ($assigned -and $assigned -ieq $s) -or ($nearest -and $nearest -ieq $s)) {
                return $true
            }
        }
        return $false
    }
    return $false
}

function Parse-OptionalNonNegInt($val, [string]$fieldName) {
    if ($null -eq $val -or ([string]$val).Trim() -eq '') { return $null }
    $parsed = 0.0
    if (-not [double]::TryParse([string]$val, [System.Globalization.NumberStyles]::Any, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsed)) {
        throw "Field '$fieldName' harus berupa angka valid."
    }
    if ([double]::IsNaN($parsed) -or [double]::IsInfinity($parsed) -or $parsed -lt 0) {
        throw "Field '$fieldName' tidak boleh negatif atau NaN."
    }
    return [int][Math]::Floor($parsed)
}

function Parse-OptionalDouble($val, [string]$fieldName, [double]$minVal, [double]$maxVal) {
    if ($null -eq $val -or ([string]$val).Trim() -eq '') { return $null }
    $parsed = 0.0
    if (-not [double]::TryParse([string]$val, [System.Globalization.NumberStyles]::Any, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsed)) {
        throw "Field '$fieldName' harus berupa angka valid."
    }
    if ([double]::IsNaN($parsed) -or [double]::IsInfinity($parsed) -or $parsed -lt $minVal -or $parsed -gt $maxVal) {
        throw "Field '$fieldName' di luar rentang ($minVal s.d. $maxVal)."
    }
    return $parsed
}

$mimeTypes = @{
    '.html'    = 'text/html; charset=utf-8'
    '.css'     = 'text/css; charset=utf-8'
    '.js'      = 'application/javascript; charset=utf-8'
    '.json'    = 'application/json; charset=utf-8'
    '.geojson' = 'application/json; charset=utf-8'
    '.svg'     = 'image/svg+xml'
    '.png'     = 'image/png'
    '.jpg'     = 'image/jpeg'
    '.jpeg'    = 'image/jpeg'
    '.ico'     = 'image/x-icon'
}

$prefix = "http://127.0.0.1:$Port/"
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
$listener.Start()

$mode = if ($apiKey.Trim()) { 'ArcGIS API Key aktif' } else { 'Fallback Basemap (OSM + World Imagery)' }
Write-Host "Server berjalan di http://127.0.0.1:$Port/app/"
Write-Host "Mode basemap: $mode"
Write-Host "Endpoint Auth & Persistensi Lokal: AKTIF"
Write-Host "Tekan Ctrl+C untuk berhenti."

$fullRoot = [System.IO.Path]::GetFullPath($ProjectRoot)
$blockedFileNames = @('.env', '.git', '.gitignore', 'audit_log.json', 'users_overrides.json', 'users_local.json', '.sessions.json', 'titik_pm_sppg_overrides.json')

try {
    while ($listener.IsListening) {
        $ctx = $null
        try {
            $ctx = $listener.GetContext()
            $req = $ctx.Request
            $res = $ctx.Response
            $res.KeepAlive = $false

            $method = $req.HttpMethod.ToUpperInvariant()
            $urlPath = [System.Uri]::UnescapeDataString($req.Url.AbsolutePath)

            # Blokir file rahasia & log internal dari akses statis langsung
            $segments = $urlPath.Split('/', [System.StringSplitOptions]::RemoveEmptyEntries)
            $isBlocked = $false
            foreach ($seg in $segments) {
                $ls = $seg.ToLowerInvariant()
                if ($ls.StartsWith('.env.') -or ($blockedFileNames -contains $ls)) {
                    $isBlocked = $true
                    break
                }
            }
            if ($isBlocked) {
                $res.StatusCode = 403
                $msg = $Utf8NoBom.GetBytes('403 Forbidden: akses ke file konfigurasi/internal diblokir.')
                $res.ContentType = 'text/plain; charset=utf-8'
                $res.ContentLength64 = $msg.Length
                if ($method -ne 'HEAD') { $res.OutputStream.Write($msg, 0, $msg.Length) }
                continue
            }

            if ($urlPath -eq '/' -or $urlPath -eq '/app') {
                $res.StatusCode = 302
                $res.RedirectLocation = '/app/'
                $res.ContentLength64 = 0
                continue
            }

            if ($urlPath -eq '/favicon.ico') {
                $res.StatusCode = 204
                $res.ContentLength64 = 0
                continue
            }

            if ($urlPath -eq '/health') {
                Send-JsonResponse $res $method 200 ([ordered]@{ status = 'ok'; auth_enabled = $true })
                continue
            }

            if ($urlPath -eq '/env.js') {
                $escapedKey = ($apiKey | ConvertTo-Json -Compress)
                $jsBody = "window.__APP_ENV__ = {`"ARCGIS_API_KEY`":$escapedKey};`n"
                $bytes = $Utf8NoBom.GetBytes($jsBody)
                $res.StatusCode = 200
                $res.ContentType = 'application/javascript; charset=utf-8'
                $res.Headers.Add('Cache-Control', 'no-store')
                $res.ContentLength64 = $bytes.Length
                if ($method -ne 'HEAD') { $res.OutputStream.Write($bytes, 0, $bytes.Length) }
                continue
            }

            # ============ AUTH API ============
            if ($urlPath -eq '/api/auth/login' -and $method -eq 'POST') {
                $body = Read-JsonBody $req
                $identifier = if ($body -and $body.identifier) { ([string]$body.identifier).Trim().ToLowerInvariant() } else { '' }
                $password = if ($body -and $null -ne $body.password) { [string]$body.password } else { '' }

                if (-not $identifier -or -not $password) {
                    Send-JsonResponse $res $method 400 ([ordered]@{ error = 'Username/email dan password wajib diisi.' })
                    continue
                }

                $user = Get-EffectiveUsers | Where-Object {
                    ($_['username'].ToLowerInvariant() -eq $identifier) -or ($_['email'].ToLowerInvariant() -eq $identifier)
                } | Select-Object -First 1

                if (-not $user) {
                    Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Akun tidak ditemukan atau password salah.' })
                    continue
                }
                if (-not $user['active']) {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Akun sedang dinonaktifkan oleh superadmin.' })
                    continue
                }
                $checkHash = Get-PasswordHash $password $user['salt']
                if ($checkHash -ne $user['password_hash']) {
                    Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Akun tidak ditemukan atau password salah.' })
                    continue
                }

                $now = [DateTime]::UtcNow
                $expires = $now.AddHours($SessionTtlHours)
                $token = New-SessionToken
                $sessionObj = [ordered]@{
                    user_id = $user['user_id']
                    username = $user['username']
                    email = $user['email']
                    nama = $user['nama']
                    role = $user['role']
                    role_label = $user['role_label']
                    scope_sppg = @($user['scope_sppg'])
                    issued_at = $now.ToString('o')
                    expires_at = $expires.ToString('o')
                }
                $Sessions[$token] = $sessionObj
                $null = Append-AuditLog $sessionObj 'login' $null '' @() "Login berhasil dari sesi lokal"

                Send-JsonResponse $res $method 200 ([ordered]@{ token = $token; session = $sessionObj })
                continue
            }

            if ($urlPath -eq '/api/auth/me' -and $method -eq 'GET') {
                $authCtx = Get-AuthenticatedSession $req
                if (-not $authCtx) {
                    Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Sesi tidak valid atau telah berakhir.' })
                    continue
                }
                Send-JsonResponse $res $method 200 ([ordered]@{ session = $authCtx.session })
                continue
            }

            if ($urlPath -eq '/api/auth/logout' -and $method -eq 'POST') {
                $authCtx = Get-AuthenticatedSession $req
                if ($authCtx) {
                    $null = Append-AuditLog $authCtx.session 'logout' $null '' @() "Logout pengguna"
                    $Sessions.Remove($authCtx.token)
                }
                Send-JsonResponse $res $method 200 ([ordered]@{ ok = $true })
                continue
            }

            # ============ FEATURES API ============
            if ($urlPath -eq '/api/features' -and ($method -eq 'GET' -or $method -eq 'HEAD')) {
                $merged = Get-MergedGeoJson
                Send-JsonResponse $res $method 200 $merged
                continue
            }

            if ($urlPath -eq '/api/features/update' -and $method -eq 'POST') {
                $authCtx = Get-AuthenticatedSession $req
                if (-not $authCtx) {
                    Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Silakan login terlebih dahulu.' })
                    continue
                }
                $sess = $authCtx.session
                $role = $sess['role']
                if ($role -eq 'user') {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Peran read-only (user) tidak diizinkan mengubah data.' })
                    continue
                }

                $body = Read-JsonBody $req
                if (-not $body -or $null -eq $body.id -or -not $body.updates) {
                    Send-JsonResponse $res $method 400 ([ordered]@{ error = 'Payload harus memuat id dan updates.' })
                    continue
                }

                $targetId = [int]$body.id
                $idStr = [string]$targetId
                $merged = Get-MergedGeoJson
                $targetFeat = $merged.features | Where-Object { [int]$_.properties['id'] -eq $targetId } | Select-Object -First 1
                if (-not $targetFeat) {
                    Send-JsonResponse $res $method 404 ([ordered]@{ error = "Titik #$targetId tidak ditemukan." })
                    continue
                }

                if (-not (Test-ScopeAccess $sess $targetFeat.properties)) {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Titik ini berada di luar wilayah SPPG binaan Anda.' })
                    continue
                }

                $allowedFields = switch ($role) {
                    'superadmin' { @('nama','kategori','assigned_sppg','balita','bumil','busui','akurasi_m','pm_date_note','catatan_lapangan','foto_url','verification_status','verification_note','data_belum_update','needs_review','review_reason','latitude','longitude') }
                    'admin1'     { @('balita','bumil','busui','pm_date_note','verification_status','verification_note','data_belum_update','needs_review','review_reason','catatan_lapangan') }
                    'admin2'     { @('balita','bumil','busui','akurasi_m','pm_date_note','catatan_lapangan','foto_url','needs_review','review_reason') }
                    default      { @() }
                }

                $rawUpdates = Convert-PsObjectToHashtable $body.updates
                $forbiddenField = $null
                foreach ($k in $rawUpdates.Keys) {
                    if ($allowedFields -notcontains $k) {
                        $forbiddenField = $k
                        break
                    }
                }
                if ($null -ne $forbiddenField) {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = "Peran '$role' tidak memiliki izin mengubah field '$forbiddenField'." })
                    continue
                }

                $state = Get-OverridesState
                $ov = if ($state.updated.ContainsKey($idStr)) { $state.updated[$idStr] } else { @{} }
                $curProps = Convert-PsObjectToHashtable $targetFeat.properties
                $changed = New-Object System.Collections.Generic.List[string]

                try {
                    foreach ($k in $rawUpdates.Keys) {
                        $val = $rawUpdates[$k]
                        switch ($k) {
                            { $_ -in @('balita','bumil','busui') } {
                                $v = Parse-OptionalNonNegInt $val $k
                                $ov[$k] = $v; $curProps[$k] = $v; $changed.Add($k)
                            }
                            'akurasi_m' {
                                $v = Parse-OptionalDouble $val 'akurasi_m' 0 100000
                                $ov[$k] = $v; $curProps[$k] = $v; $changed.Add($k)
                            }
                            'latitude' {
                                $v = Parse-OptionalDouble $val 'latitude' -90 90
                                if ($null -ne $v) { $ov[$k] = [Math]::Round($v, 7); $curProps[$k] = [Math]::Round($v, 7); $changed.Add($k) }
                            }
                            'longitude' {
                                $v = Parse-OptionalDouble $val 'longitude' -180 180
                                if ($null -ne $v) { $ov[$k] = [Math]::Round($v, 7); $curProps[$k] = [Math]::Round($v, 7); $changed.Add($k) }
                            }
                            { $_ -in @('data_belum_update','needs_review') } {
                                $bv = [bool]$val
                                $ov[$k] = $bv; $curProps[$k] = $bv; $changed.Add($k)
                            }
                            'verification_status' {
                                $vs = ([string]$val).Trim().ToLowerInvariant()
                                if ($vs -notin @('pending','verified','rejected')) { throw "Status verifikasi tidak valid." }
                                $ov[$k] = $vs; $curProps[$k] = $vs; $changed.Add($k)
                            }
                            'kategori' {
                                $kat = ([string]$val).Trim()
                                if ($kat -notin @('SPPG','Satuan Pendidikan','Posyandu','Lainnya')) { throw "Kategori tidak valid." }
                                $ov[$k] = $kat; $curProps[$k] = $kat; $changed.Add($k)
                            }
                            'nama' {
                                $nm = ([string]$val).Trim()
                                if (-not $nm) { throw "Nama titik tidak boleh kosong." }
                                $ov[$k] = $nm; $curProps[$k] = $nm; $ov['is_unnamed'] = $false; $curProps['is_unnamed'] = $false; $changed.Add($k)
                            }
                            default {
                                $sv = if ($null -eq $val -or ([string]$val).Trim() -eq '') { $null } else { ([string]$val).Trim() }
                                $ov[$k] = $sv; $curProps[$k] = $sv; $changed.Add($k)
                            }
                        }
                    }
                } catch {
                    Send-JsonResponse $res $method 400 ([ordered]@{ error = $_.Exception.Message })
                    continue
                }

                Recompute-PmFields $curProps
                $ov['total_pm'] = $curProps['total_pm']
                $ov['has_pm_values'] = $curProps['has_pm_values']
                $ov['updated_by'] = $sess['nama']
                $ov['updated_by_role'] = $role
                $ov['updated_at'] = (Get-Date).ToUniversalTime().ToString('o')

                $state.updated[$idStr] = $ov
                Save-OverridesState $state
                $null = Append-AuditLog $sess 'update' $targetId ([string]$curProps['nama']) @($changed.ToArray()) ("Memperbarui: " + ($changed -join ', '))

                $updatedMerged = Get-MergedGeoJson
                $updatedFeature = $updatedMerged.features | Where-Object { [int]$_.properties['id'] -eq $targetId } | Select-Object -First 1
                Send-JsonResponse $res $method 200 ([ordered]@{ ok = $true; feature = $updatedFeature; meta = $updatedMerged.meta })
                continue
            }

            if ($urlPath -eq '/api/features/create' -and $method -eq 'POST') {
                $authCtx = Get-AuthenticatedSession $req
                if (-not $authCtx) { Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Silakan login terlebih dahulu.' }); continue }
                $sess = $authCtx.session
                if ($sess['role'] -ne 'superadmin') {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Hanya superadmin yang dapat menambah titik master.' })
                    continue
                }
                $body = Read-JsonBody $req
                try {
                    $nama = if ($body -and $body.nama) { ([string]$body.nama).Trim() } else { '' }
                    if (-not $nama) { throw 'Nama lokasi wajib diisi.' }
                    $kategori = if ($body -and $body.kategori) { ([string]$body.kategori).Trim() } else { 'Lainnya' }
                    if ($kategori -notin @('SPPG','Satuan Pendidikan','Posyandu','Lainnya')) { throw 'Kategori tidak valid.' }
                    $lat = Parse-OptionalDouble $body.latitude 'latitude' -90 90
                    $lon = Parse-OptionalDouble $body.longitude 'longitude' -180 180
                    if ($null -eq $lat -or $null -eq $lon) { throw 'Koordinat latitude & longitude wajib diisi.' }
                    $balita = Parse-OptionalNonNegInt $body.balita 'balita'
                    $bumil = Parse-OptionalNonNegInt $body.bumil 'bumil'
                    $busui = Parse-OptionalNonNegInt $body.busui 'busui'
                    $akurasi = Parse-OptionalDouble $body.akurasi_m 'akurasi_m' 0 100000
                } catch {
                    Send-JsonResponse $res $method 400 ([ordered]@{ error = $_.Exception.Message })
                    continue
                }

                $merged = Get-MergedGeoJson
                $maxId = 0
                foreach ($f in $merged.features) {
                    $fid = [int]$f.properties['id']
                    if ($fid -gt $maxId) { $maxId = $fid }
                }
                $newId = $maxId + 1
                $nowIso = (Get-Date).ToUniversalTime().ToString('o')
                $props = [ordered]@{
                    id = $newId
                    kml_id = "manual-$newId"
                    nama = $nama
                    nama_asli = $nama
                    kategori = $kategori
                    latitude = [Math]::Round($lat, 6)
                    longitude = [Math]::Round($lon, 6)
                    elevation_m = $null
                    akurasi_m = $akurasi
                    balita = $balita
                    bumil = $bumil
                    busui = $busui
                    total_pm = $null
                    has_pm_values = $false
                    pm_date_note = if ($body.pm_date_note) { ([string]$body.pm_date_note).Trim() } else { $null }
                    description_text = $null
                    has_belum_update_note = $false
                    data_belum_update = [bool]($null -eq $balita -and $null -eq $bumil -and $null -eq $busui)
                    is_unnamed = $false
                    needs_review = [bool]$body.needs_review
                    review_reason = if ($body.review_reason) { ([string]$body.review_reason).Trim() } else { $null }
                    assigned_sppg = if ($body.assigned_sppg) { ([string]$body.assigned_sppg).Trim() } else { $null }
                    catatan_lapangan = if ($body.catatan_lapangan) { ([string]$body.catatan_lapangan).Trim() } else { $null }
                    foto_url = if ($body.foto_url) { ([string]$body.foto_url).Trim() } else { $null }
                    verification_status = 'verified'
                    verification_note = 'Ditambahkan melalui panel Superadmin'
                    gx_mid = $null
                    gx_fid = $null
                    is_custom = $true
                    created_by = $sess['nama']
                    created_at = $nowIso
                }
                $propsHt = Convert-PsObjectToHashtable ([pscustomobject]$props)
                Recompute-PmFields $propsHt
                $props['total_pm'] = $propsHt['total_pm']
                $props['has_pm_values'] = $propsHt['has_pm_values']

                $newFeat = [ordered]@{
                    type = 'Feature'
                    geometry = [ordered]@{ type = 'Point'; coordinates = @([Math]::Round($lon, 7), [Math]::Round($lat, 7)) }
                    properties = $props
                }
                $state = Get-OverridesState
                $state.created.Add($newFeat)
                Save-OverridesState $state
                $null = Append-AuditLog $sess 'create' $newId $nama @('nama','kategori','latitude','longitude') "Menambahkan titik baru ($kategori)"

                Send-JsonResponse $res $method 200 ([ordered]@{ ok = $true; feature = $newFeat })
                continue
            }

            if ($urlPath -eq '/api/features/delete' -and $method -eq 'POST') {
                $authCtx = Get-AuthenticatedSession $req
                if (-not $authCtx) { Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Silakan login terlebih dahulu.' }); continue }
                $sess = $authCtx.session
                if ($sess['role'] -ne 'superadmin') {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Hanya superadmin yang dapat menghapus titik master.' })
                    continue
                }
                $body = Read-JsonBody $req
                if (-not $body -or $null -eq $body.id) {
                    Send-JsonResponse $res $method 400 ([ordered]@{ error = 'ID titik wajib diisi.' })
                    continue
                }
                $targetId = [int]$body.id
                $merged = Get-MergedGeoJson
                $targetFeat = $merged.features | Where-Object { [int]$_.properties['id'] -eq $targetId } | Select-Object -First 1
                if (-not $targetFeat) {
                    Send-JsonResponse $res $method 404 ([ordered]@{ error = "Titik #$targetId tidak ditemukan." })
                    continue
                }
                $state = Get-OverridesState
                if ($state.deleted -notcontains $targetId) {
                    $state.deleted.Add($targetId)
                }
                Save-OverridesState $state
                $null = Append-AuditLog $sess 'delete' $targetId ([string]$targetFeat.properties['nama']) @('deleted') "Menghapus titik dari layer aktif (tersimpan di override lokal)"

                Send-JsonResponse $res $method 200 ([ordered]@{ ok = $true; deleted_id = $targetId })
                continue
            }

            # ============ AUDIT & EXPORT & USERS API ============
            if ($urlPath -eq '/api/audit' -and $method -eq 'GET') {
                $authCtx = Get-AuthenticatedSession $req
                if (-not $authCtx) { Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Silakan login terlebih dahulu.' }); continue }
                if ($authCtx.session['role'] -notin @('superadmin','admin1')) {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Akses audit log hanya untuk superadmin dan admin1.' })
                    continue
                }
                $logs = Load-JsonFile $AuditLogPath @()
                $arr = @($logs)
                [array]::Reverse($arr)
                Send-JsonResponse $res $method 200 ([ordered]@{ items = $arr })
                continue
            }

            if ($urlPath -eq '/api/export' -and $method -eq 'GET') {
                $authCtx = Get-AuthenticatedSession $req
                if (-not $authCtx) { Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Silakan login terlebih dahulu.' }); continue }
                $role = $authCtx.session['role']
                if ($role -notin @('superadmin','admin1')) {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Ekspor data hanya diizinkan untuk superadmin dan admin1.' })
                    continue
                }
                $merged = Get-MergedGeoJson
                $null = Append-AuditLog $authCtx.session 'export' $null '' @('geojson') ("Ekspor GeoJSON (" + $merged.features.Count + " fitur)")
                $json = $merged | ConvertTo-Json -Depth 15
                $bytes = $Utf8NoBom.GetBytes($json)
                $res.StatusCode = 200
                $res.ContentType = 'application/json; charset=utf-8'
                $res.Headers.Add('Content-Disposition', 'attachment; filename="titik_pm_sppg_export.geojson"')
                $res.Headers.Add('Cache-Control', 'no-store')
                $res.ContentLength64 = $bytes.Length
                $res.OutputStream.Write($bytes, 0, $bytes.Length)
                continue
            }

            if ($urlPath -eq '/api/users' -and $method -eq 'GET') {
                $authCtx = Get-AuthenticatedSession $req
                if (-not $authCtx) { Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Silakan login terlebih dahulu.' }); continue }
                if ($authCtx.session['role'] -ne 'superadmin') {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Manajemen akun hanya untuk superadmin.' })
                    continue
                }
                $users = @(Get-EffectiveUsers | ForEach-Object { Get-PublicUser $_ })
                Send-JsonResponse $res $method 200 ([ordered]@{ users = $users })
                continue
            }

            if ($urlPath -eq '/api/users/update' -and $method -eq 'POST') {
                $authCtx = Get-AuthenticatedSession $req
                if (-not $authCtx) { Send-JsonResponse $res $method 401 ([ordered]@{ error = 'Silakan login terlebih dahulu.' }); continue }
                if ($authCtx.session['role'] -ne 'superadmin') {
                    Send-JsonResponse $res $method 403 ([ordered]@{ error = 'Manajemen akun hanya untuk superadmin.' })
                    continue
                }
                $body = Read-JsonBody $req
                if (-not $body -or -not $body.user_id) {
                    Send-JsonResponse $res $method 400 ([ordered]@{ error = 'user_id wajib diisi.' })
                    continue
                }
                $targetUid = [string]$body.user_id
                $targetUser = Get-EffectiveUsers | Where-Object { $_['user_id'] -eq $targetUid } | Select-Object -First 1
                if (-not $targetUser) {
                    Send-JsonResponse $res $method 404 ([ordered]@{ error = 'Akun tidak ditemukan.' })
                    continue
                }

                $ovRoot = Load-JsonFile $UsersOverridesPath $null
                $usersMap = @{}
                if ($ovRoot -and $ovRoot.users) {
                    foreach ($p in $ovRoot.users.PSObject.Properties) {
                        $usersMap[$p.Name] = Convert-PsObjectToHashtable $p.Value
                    }
                }
                $entry = if ($usersMap.ContainsKey($targetUid)) { $usersMap[$targetUid] } else { @{} }
                $changed = New-Object System.Collections.Generic.List[string]
                if ($null -ne $body.nama -and ([string]$body.nama).Trim()) {
                    $entry['nama'] = ([string]$body.nama).Trim(); $changed.Add('nama')
                }
                if ($null -ne $body.active) {
                    $newActive = [bool]$body.active
                    if ($targetUid -eq $authCtx.session['user_id'] -and -not $newActive) {
                        Send-JsonResponse $res $method 400 ([ordered]@{ error = 'Tidak dapat menonaktifkan akun sendiri.' })
                        continue
                    }
                    $entry['active'] = $newActive; $changed.Add('active')
                }
                if ($null -ne $body.scope_sppg) {
                    $entry['scope_sppg'] = @($body.scope_sppg | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
                    $changed.Add('scope_sppg')
                }
                $usersMap[$targetUid] = $entry
                Save-JsonFile $UsersOverridesPath ([ordered]@{ updated_at = (Get-Date).ToUniversalTime().ToString('o'); users = $usersMap })
                $null = Append-AuditLog $authCtx.session 'user_update' $null $targetUser['username'] @($changed.ToArray()) ("Memperbarui akun $targetUid")

                $updatedUsers = @(Get-EffectiveUsers | ForEach-Object { Get-PublicUser $_ })
                Send-JsonResponse $res $method 200 ([ordered]@{ ok = $true; users = $updatedUsers })
                continue
            }

            # ============ STATIC FILES ============
            $relPath = $urlPath.TrimStart('/').Replace('/', '\')
            if (-not $relPath -or $urlPath.EndsWith('/')) {
                $relPath = Join-Path $relPath 'index.html'
            }
            $candidate = [System.IO.Path]::GetFullPath((Join-Path $fullRoot $relPath))

            if (-not $candidate.StartsWith($fullRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                $res.StatusCode = 403
                $res.ContentLength64 = 0
                continue
            }

            if (Test-Path $candidate -PathType Container) {
                $res.StatusCode = 302
                $res.RedirectLocation = ($urlPath.TrimEnd('/') + '/')
                $res.ContentLength64 = 0
                continue
            }

            if (-not (Test-Path $candidate -PathType Leaf)) {
                $res.StatusCode = 404
                $msg = $Utf8NoBom.GetBytes("404 Not Found: $urlPath")
                $res.ContentType = 'text/plain; charset=utf-8'
                $res.ContentLength64 = $msg.Length
                if ($method -ne 'HEAD') { $res.OutputStream.Write($msg, 0, $msg.Length) }
                continue
            }

            $ext = [System.IO.Path]::GetExtension($candidate).ToLowerInvariant()
            $contentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { 'application/octet-stream' }
            $bytes = [System.IO.File]::ReadAllBytes($candidate)

            $res.StatusCode = 200
            $res.ContentType = $contentType
            if ($ext -eq '.geojson' -or $ext -eq '.json' -or $ext -eq '.html' -or $ext -eq '.js') {
                $res.Headers.Add('Cache-Control', 'no-store')
            }
            $res.ContentLength64 = $bytes.Length
            if ($method -ne 'HEAD') { $res.OutputStream.Write($bytes, 0, $bytes.Length) }
        }
        catch {
            if ($ctx -and $ctx.Response) {
                try { $ctx.Response.Abort() } catch {}
            }
        }
        finally {
            if ($ctx -and $ctx.Response) {
                try { $ctx.Response.Close() } catch {}
            }
        }
    }
}
finally {
    if ($listener.IsListening) { $listener.Stop() }
    $listener.Close()
}
