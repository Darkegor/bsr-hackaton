param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('install','confluence','start','seed','audit','demo','stop','reset','doctor')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$Project = Split-Path -Parent $PSScriptRoot
$Port = if ($env:GUARDIAN_PORT) { [int]$env:GUARDIAN_PORT } else { 8787 }
$Base = "http://127.0.0.1:$Port"
$Runtime = Join-Path $Project '.runtime'
$DataPathFile = Join-Path $Runtime 'data-path.txt'
$Data = if ($env:GUARDIAN_DATA) {
    [IO.Path]::GetFullPath($env:GUARDIAN_DATA)
} elseif (Test-Path -LiteralPath $DataPathFile -PathType Leaf) {
    [IO.Path]::GetFullPath([IO.File]::ReadAllText($DataPathFile).Trim())
} else {
    Join-Path $Project '.data'
}
$ModeFile = Join-Path $Runtime 'mode.txt'
$UseDocker = if ($env:GUARDIAN_USE_DOCKER) { $env:GUARDIAN_USE_DOCKER -eq '1' } elseif (Test-Path -LiteralPath $ModeFile) {
    (Get-Content -LiteralPath $ModeFile -Raw).Trim() -eq 'docker'
} else { $false }
$NodeVersion = '24.22.3'
$Compose = Join-Path $Project 'docker-compose.yml'
$LogOut = Join-Path $Data 'guardian.out.log'
$LogErr = Join-Path $Data 'guardian.err.log'
$env:GUARDIAN_PORT = "$Port"

function Get-Health {
    try {
        $health = Invoke-RestMethod -Uri "$Base/api/health" -TimeoutSec 3
        if ($health.app -eq 'regulation-guardian' -and $health.ok) { return $health }
    } catch { }
    return $null
}

function Test-Port($Number) {
    $connection = New-Object System.Net.Sockets.TcpClient
    try {
        $connect = $connection.ConnectAsync('127.0.0.1', $Number)
        return $connect.Wait(650) -and $connection.Connected
    } catch { return $false }
    finally { $connection.Dispose() }
}

function Show-Page($Path = '') {
    if ($env:GUARDIAN_NO_BROWSER -ne '1') { Start-Process "$Base/$Path" }
    Write-Host "$Base/$Path"
}

function Get-Node {
    $fromPath = Get-Command node.exe -ErrorAction SilentlyContinue
    $candidates = @(
        (Join-Path $Runtime 'node.exe'),
        $env:GUARDIAN_NODE,
        $(if ($fromPath) { $fromPath.Source }),
        (Join-Path $env:ProgramFiles 'nodejs/node.exe'),
        (Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe')
    )
    foreach ($candidate in $candidates) {
        if (!$candidate -or !(Test-Path -LiteralPath $candidate)) { continue }
        $version = & $candidate --version
        if ($LASTEXITCODE -eq 0 -and $version -match '^v(\d+)\.') {
            if ([int]$Matches[1] -ge 24) { return $candidate }
        }
    }
    return $null
}

function Test-Ollama([string]$Endpoint) {
    try { return [bool](Invoke-RestMethod -Uri "$Endpoint/api/version" -TimeoutSec 2).version }
    catch { return $false }
}

function Start-ConfiguredOllama($Health) {
    if ($UseDocker -or $Health.model -ne 'ollama') { return }
    try {
        $settings = Invoke-RestMethod -Uri "$Base/api/settings" -TimeoutSec 3
        $uri = [Uri]$settings.aiUrl
        if ($uri.Scheme -ne 'http' -or $uri.Host -notin @('127.0.0.1', 'localhost') -or
            $uri.AbsolutePath.TrimEnd('/') -ne '/v1') { return }
        $endpoint = $uri.GetLeftPart([UriPartial]::Authority)
        if (Test-Ollama $endpoint) { return }
        if (Test-Port $uri.Port) {
            Write-Warning "Порт Ollama занят другим сервисом: $endpoint"
            return
        }
        $command = Get-Command ollama.exe -ErrorAction SilentlyContinue
        $executable = if ($command) {
            $command.Source
        } elseif ($env:LOCALAPPDATA) {
            Join-Path $env:LOCALAPPDATA 'Programs/Ollama/ollama.exe'
        }
        if (!$executable -or !(Test-Path -LiteralPath $executable -PathType Leaf)) {
            Write-Warning 'Ollama не найдена. Установите её или запустите отдельно, чтобы использовать модель.'
            return
        }
        $previousHost = $env:OLLAMA_HOST
        try {
            $env:OLLAMA_HOST = "127.0.0.1:$($uri.Port)"
            $runner = Start-Process -FilePath $executable -ArgumentList 'serve' -WindowStyle Hidden -PassThru
        } finally { $env:OLLAMA_HOST = $previousHost }
        $until = [DateTime]::UtcNow.AddSeconds(12)
        do {
            if (Test-Ollama $endpoint) { return }
            if ($runner.HasExited) { break }
            Start-Sleep -Milliseconds 400
        } until ([DateTime]::UtcNow -ge $until)
        Write-Warning "Ollama пока не отвечает по адресу $endpoint. Проверьте запуск модели в настройках."
    } catch {
        Write-Warning "Не удалось запустить Ollama. $($_.Exception.Message)"
    }
}

function Install-Node {
    $node = Get-Node
    if ($node) { return $node }
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
    if (![Environment]::Is64BitOperatingSystem) { throw 'Для запуска требуется 64-разрядная Windows.' }
    New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
    $filename = "node-v$NodeVersion-win-$arch.zip"
    $release = "https://nodejs.org/dist/v$NodeVersion"
    $archive = Join-Path $Runtime $filename
    Write-Host "Загружаем официальный Node.js $NodeVersion ($arch)…"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri "$release/$filename" -OutFile $archive -TimeoutSec 120
    $sha256 = @{
        'x64' = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'
        'arm64' = 'b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14'
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha256[$arch]) {
        throw 'Контрольная сумма Node.js не совпала. Установка прервана.'
    }
    $folder = 'node-v' + $NodeVersion + '-win-' + $arch
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        foreach ($file in @('node.exe','LICENSE')) {
            $item = $zip.GetEntry("$folder/$file")
            if (!$item) { throw "В архиве отсутствует $file." }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($item, (Join-Path $Runtime $file), $true)
        }
    } finally { $zip.Dispose() }
    Remove-Item -LiteralPath $archive -ErrorAction SilentlyContinue
    return Join-Path $Runtime 'node.exe'
}

function Get-Docker {
    $cmd = Get-Command docker.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $fallback = Join-Path $env:ProgramFiles 'Docker/Docker/resources/bin/docker.exe'
    if (Test-Path -LiteralPath $fallback) { return $fallback }
    return $null
}

function Require-Docker([bool]$OfferInstall = $false) {
    $docker = Get-Docker
    if (!$docker -and $OfferInstall) {
        $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
        if ($winget -and (Read-Host 'Установить Docker Desktop через winget? Введите ДА') -eq 'ДА') {
            & $winget.Source install --exact --id Docker.DockerDesktop
            if ($LASTEXITCODE -ne 0) { throw 'Установка Docker завершилась ошибкой или была отменена.' }
            $docker = Get-Docker
        }
    }
    if (!$docker) { throw 'Docker Desktop не найден. Установите его с docs.docker.com или используйте локальный запуск 03.' }
    & $docker compose version | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose недоступен. Обновите Docker Desktop.' }
    $machine = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($machine -and $machine.VirtualizationFirmwareEnabled -eq $false) {
        Write-Host 'Windows не подтвердила аппаратную виртуализацию. Проверяем Docker Engine…'
    }
    & $docker info --format '{{.ServerVersion}}' | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw 'Docker Engine недоступен. Проверьте виртуализацию и WSL 2, откройте Docker Desktop, примите условия и перезагрузите ПК, если это запросил установщик.'
    }
    return $docker
}

function Compose-Run([string]$Docker, [string[]]$Arguments) {
    & $Docker compose --project-name regulation-guardian --project-directory $Project -f $Compose @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker Compose завершился с кодом $LASTEXITCODE." }
}

function Wait-Health([int]$Seconds = 45) {
    $until = [DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        $health = Get-Health
        if ($health) { return $health }
        Start-Sleep -Milliseconds 750
    } until ([DateTime]::UtcNow -gt $until)
    throw "Стенд не отвечает на $Base. Проверьте журнал $LogErr."
}

function Ensure-App {
    $health = Get-Health
    if ($health) { return $health }
    $mutex = New-Object Threading.Mutex($false, "Local\RegulationGuardianLauncher-$Port")
    $owned = $false
    try {
        try { $owned = $mutex.WaitOne([TimeSpan]::FromSeconds(50)) }
        catch [Threading.AbandonedMutexException] { $owned = $true }
        if (!$owned) { throw 'Другой запуск ещё выполняется.' }
        $health = Get-Health
        if ($health) { return $health }
        if (Test-Port $Port) { throw "Порт $Port занят другим приложением." }
        if ($UseDocker) {
            $docker = Require-Docker
            Compose-Run $docker @('up','-d','guardian') | Out-Host
        } else {
            $node = Install-Node
            New-Item -ItemType Directory -Force -Path $Data | Out-Null
            $env:GUARDIAN_DATA = $Data
            $entry = Join-Path $Project 'backend/server.mjs'
            $argsForNode = @{ FilePath=$node; WorkingDirectory=$Project; ArgumentList=('"' + $entry + '"'); WindowStyle='Hidden';
                RedirectStandardOutput=$LogOut; RedirectStandardError=$LogErr }
            Start-Process @argsForNode | Out-Null
        }
        return Wait-Health
    } finally {
        if ($owned) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Call-Api([string]$Path, $Body = @{}, [int]$Timeout = 35) {
    $health = Get-Health
    if (!$health) { throw 'Локальный сервер недоступен.' }
    $json = ConvertTo-Json -InputObject $Body -Depth 10 -Compress
    $parameters = @{ Uri="$Base/api/$Path"; Method='Post'; Headers=@{'X-Guardian-Token'=$health.csrf};
        ContentType='application/json; charset=utf-8'; Body=[Text.Encoding]::UTF8.GetBytes($json); TimeoutSec=$Timeout }
    try { return Invoke-RestMethod @parameters }
    catch {
        $reason = $_.ErrorDetails.Message
        if ($reason) {
            try { $detail = ($reason | ConvertFrom-Json).error } catch { $detail = $null }
            if ($detail) { throw $detail }
        }
        throw
    }
}

function Wait-Job($Id) {
    $until = [DateTime]::UtcNow.AddMinutes(25)
    $last = ''
    do {
        $job = Invoke-RestMethod -Uri "$Base/api/job" -TimeoutSec 5
        if ($job.id -ne $Id) { throw 'Выполняется другой запуск. Откройте историю аудитов.' }
        $stage = $job.stageName
        if ($stage -ne $last) { Write-Host $stage; $last = $stage }
        if ($job.status -eq 'failed') { throw $job.error }
        if ($job.status -eq 'done') { return $job }
        Start-Sleep -Milliseconds 750
    } until ([DateTime]::UtcNow -gt $until)
    throw 'Время ожидания истекло. Проверьте состояние задачи в центре агента.'
}

function Prepare-Demo {
    $health = Ensure-App
    if (!$health.setup) { Call-Api 'settings' @{provider='local'; aiProvider='local'} | Out-Null }
    if ($health.job -eq 'running') { throw 'Дождитесь завершения активной задачи.' }
    $seeded = Call-Api 'seed' @{} 120
    Write-Host "Создано страниц: $($seeded.created). Всего: $($seeded.total)."
    $job = Call-Api 'sync'
    Wait-Job $job.id | Out-Null
}

function Open-Confluence {
    Write-Host 'Для запуска необходима действующая лицензия Atlassian Confluence Data Center.'
    if ((Read-Host 'Есть лицензия? Для запуска введите ДА') -ne 'ДА') {
        Prepare-Demo
        Show-Page '#/demo'
        return
    }
    $docker = Require-Docker $true
    $dcPort = if ($env:CONFLUENCE_PORT) { [int]$env:CONFLUENCE_PORT } else { 8090 }
    $active = Compose-Run $docker @('--profile','confluence','ps','--status','running','-q','confluence')
    if (!$active -and (Test-Port $dcPort)) { throw "Порт $dcPort занят. Остановите использующий его сервис или измените CONFLUENCE_PORT." }
    New-Item -ItemType Directory -Force -Path $Data | Out-Null
    $passwordFile = Join-Path $Data 'confluence-postgres.key'
    if (!(Test-Path -LiteralPath $passwordFile)) {
        $bytes = New-Object byte[] 24
        $random = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $random.GetBytes($bytes) } finally { $random.Dispose() }
        [IO.File]::WriteAllText($passwordFile, ([Convert]::ToBase64String($bytes)))
    }
    $env:CONFLUENCE_DB_PASSWORD = [IO.File]::ReadAllText($passwordFile)
    Compose-Run $docker @('--profile','confluence','up','-d','confluence')
    $url = "http://127.0.0.1:$dcPort"
    $until = [DateTime]::UtcNow.AddMinutes(6)
    do {
        try {
            $reply = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 6
            if ($reply.StatusCode -eq 200) {
                if ($env:GUARDIAN_NO_BROWSER -ne '1') { Start-Process $url }
                Write-Host "Мастер Confluence: $url"
                Write-Host "PostgreSQL: jdbc:postgresql://confluence-db:5432/confluence · пользователь confluence."
                Write-Host "Пароль базы хранится в $passwordFile"
                return
            }
        } catch { }
        Start-Sleep -Seconds 4
    } until ([DateTime]::UtcNow -gt $until)
    throw 'Confluence не готов за 6 минут. Проверьте Docker Desktop и журналы контейнеров.'
}

try {
    if ($Port -lt 1024 -or $Port -gt 65535) { throw 'Порт приложения должен быть в диапазоне 1024–65535.' }
    switch ($Action) {
        'install' {
            $prior = Get-Health
            if (!$env:GUARDIAN_USE_DOCKER -and $env:GUARDIAN_NO_PAUSE -ne '1' -and !$prior) {
                Write-Host 'Режим установки: 1 — локально, 2 — Docker Desktop.'
                $choice = Read-Host 'Нажмите Enter для локального режима или введите 2 для Docker'
                $UseDocker = $choice -eq '2'
            }
            if ($UseDocker) {
                $docker = Require-Docker $true
                Compose-Run $docker @('config','--quiet')
                Compose-Run $docker @('build','guardian')
            } else {
                $node = Install-Node
                & $node --version
                $docker = Get-Docker
                if ($docker) { Write-Host 'Docker найден. Для контейнерного профиля выберите режим 2 при установке.' }
                else { Write-Host 'Выбран локальный запуск. Docker нужен только для контейнерного профиля.' }
            }
            $null = Ensure-App
            if (!$prior -and !$UseDocker) { Call-Api 'shutdown' | Out-Null }
            if (!$prior -and !$env:GUARDIAN_USE_DOCKER) {
                New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
                $mode = if ($UseDocker) { 'docker' } else { 'native' }
                [IO.File]::WriteAllText($ModeFile, $mode)
            }
            Write-Host 'Установка проверена. Запустите 03_ЗАПУСТИТЬ.bat или 06_ДЕМО_ХАКАТОН.bat.'
        }
        'confluence' { Open-Confluence }
        'start' {
            $health = Ensure-App
            Start-ConfiguredOllama $health
            Show-Page
        }
        'seed' { Prepare-Demo; Show-Page '#/documents' }
        'audit' {
            $null = Ensure-App
            $job = Call-Api 'audit'
            $result = Wait-Job $job.id
            Write-Host "Проанализировано пар: $($result.pairs). Записей: $($result.results.Count)."
            Show-Page '#/findings'
        }
        'demo' { Prepare-Demo; Show-Page '#/demo' }
        'stop' {
            $docker = Get-Docker
            if ((Get-Health)) {
                if ($UseDocker -and $docker) { Compose-Run $docker @('stop','guardian') }
                else { Call-Api 'shutdown' | Out-Null }
            }
            if ($docker) {
                $running = Compose-Run $docker @('--profile','confluence','ps','--status','running','-q','confluence')
                if ($running) { Compose-Run $docker @('--profile','confluence','stop','confluence','confluence-db') }
            }
            Write-Host 'Компоненты остановлены. Постоянные данные сохранены.'
        }
        'reset' {
            $null = Ensure-App
            if ((Read-Host 'Восстановить сгенерированные локальные страницы? Введите BSR-DEMO') -cne 'BSR-DEMO') {
                Write-Host 'Сброс отменён.'
                break
            }
            $reset = Call-Api 'demo/reset' @{confirm='BSR-DEMO'} 120
            Write-Host "Восстановлено страниц: $($reset.created)."
            $job = Call-Api 'sync'
            Wait-Job $job.id | Out-Null
            Show-Page '#/demo'
        }
        'doctor' {
            Write-Host "Журналы локального запуска: $LogOut и $LogErr"
            $docker = Get-Docker
            if ($docker) { Compose-Run $docker @('--profile','confluence','ps') }
            else { Write-Host 'Docker отсутствует; контейнеры не используются.' }
            $health = Get-Health
            if (!$health) { throw 'Backend недоступен. Запустите 03_ЗАПУСТИТЬ.bat.' }
            Write-Host "Backend и база $($health.database): доступны."
            $ui = Invoke-WebRequest -UseBasicParsing -Uri $Base -TimeoutSec 5
            if ($ui.Content -notmatch 'Regulation Guardian') { throw 'Frontend не прошёл проверку.' }
            Write-Host 'Frontend: доступен.'
            $source = Call-Api 'check/source'
            Write-Host "Источник $($source.provider): доступен. Пространств: $($source.spaces.Count)."
            $model = Call-Api 'check/ai' @{} 180
            Write-Host "Анализ: доступен; требований: $($model.requirements)."
            if ($model.embeddings) { Write-Host "Embeddings: доступен, размерность $($model.embeddings)." }
            else { Write-Host 'Embeddings: модель не настроена или используется автономный анализ.' }
        }
    }
    exit 0
} catch {
    Write-Host "Ошибка: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Журналы локального запуска: $LogOut и $LogErr" -ForegroundColor DarkGray
    exit 1
}
