<#
.SYNOPSIS
  Sepril Docker 冒烟测试脚本（PowerShell）。

.DESCRIPTION
  启动镜像并将容器 8443 端口映射到 127.0.0.1（默认 8443），挂载临时数据卷到 /data，
  验证：容器健康运行、HTTPS /healthz 返回 200、首次启动日志含 "Setup token:"、
  管理员初始化成功后重启不再打印 token、/data 持久化（重启后可登录且数据仍在），
  最后自动清理临时容器与临时数据卷。

.PARAMETER Image
  被测镜像，默认读取环境变量 IMAGE，若未设置则为 ghcr.io/hyrchen/sepril:latest。

.PARAMETER HostPort
  映射到宿主机的 127.0.0.1 端口，默认 8443。

.PARAMETER Build
  传入该开关时不拉取远程镜像，而是使用 docker build 在本地构建临时镜像。

.PARAMETER BuildContext
  docker build 上下文目录，默认为仓库根目录。

.PARAMETER Dockerfile
  Dockerfile 路径，默认 docker/Dockerfile。

.EXAMPLE
  pwsh -File scripts/docker-smoke.ps1 -Image ghcr.io/hyrchen/sepril:latest
.EXAMPLE
  pwsh -File scripts/docker-smoke.ps1 -Build -HostPort 18443
#>
[CmdletBinding()]
param(
  [string]$Image = $(if ($env:IMAGE) { $env:IMAGE } else { 'ghcr.io/hyrchen/sepril:latest' }),
  [int]$HostPort = 8443,
  [switch]$Build,
  [string]$BuildContext = (Split-Path -Parent $PSScriptRoot),
  [string]$Dockerfile = 'docker/Dockerfile'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:ContainerName = "sepril-smoke-$PID"
$script:VolumeName = "sepril-smoke-data-$PID"
$script:ImageBuiltHere = $false
$script:EffectiveImage = $Image

function Write-Step([string]$Message) {
  Write-Host "[SMOKE] $Message" -ForegroundColor Cyan
}

function Invoke-Docker {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Args)
  $output = & docker @Args 2>&1
  $code = $LASTEXITCODE
  return [pscustomobject]@{ Output = ($output | Out-String).Trim(); ExitCode = $code }
}

function Get-CurlExe {
  $cmd = Get-Command curl.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $cmd2 = Get-Command curl -ErrorAction SilentlyContinue
  if ($cmd2 -and $cmd2.CommandType -ne 'Alias') { return $cmd2.Source }
  throw '未找到 curl 可执行文件（Windows 10+ 应自带 curl.exe）。'
}

$script:CurlPath = $null

function Invoke-Http {
  param(
    [string]$Method = 'GET',
    [string]$Path = '/healthz',
    [string]$Body = '',
    [string]$ContentType = 'application/json',
    [string]$CookieJar = ''
  )
  $args = @('-k', '-sS', '--max-time', '20', '-X', $Method, '-w', "`n%{http_code}", '-H', 'x-sepril-client: web')
  if ($CookieJar) { $args += @('-b', $CookieJar, '-c', $CookieJar) }
  if ($Body) { $args += @('-H', "Content-Type: $ContentType", '--data-binary', $Body) }
  $args += "https://127.0.0.1:$HostPort$Path"
  $raw = & $script:CurlPath @args 2>&1
  $code = $LASTEXITCODE
  $text = ($raw -join "`n")
  if ($code -ne 0) {
    throw "curl 请求失败（exit=$code）: $text"
  }
  $lastNewline = $text.LastIndexOf("`n")
  $statusStr = if ($lastNewline -ge 0) { $text.Substring($lastNewline + 1).Trim() } else { $text.Trim() }
  $bodyText = if ($lastNewline -gt 0) { $text.Substring(0, $lastNewline) } else { '' }
  return [pscustomobject]@{ Status = [int]$statusStr; Body = $bodyText }
}

function Wait-Healthz {
  param([int]$TimeoutSeconds = 90)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $lastErr = ''
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-Http -Method 'GET' -Path '/healthz'
      if ($r.Status -eq 200) { return $r }
      $lastErr = "HTTP $($r.Status): $($r.Body)"
    } catch {
      $lastErr = $_.Exception.Message
    }
    Start-Sleep -Milliseconds 500
  }
  throw "等待 https://127.0.0.1:$HostPort/healthz 超时（$TimeoutSeconds 秒）。最后错误: $lastErr"
}

function Wait-ContainerHealthy {
  param([int]$TimeoutSeconds = 90)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $st = Invoke-Docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' $script:ContainerName
    if ($st.ExitCode -eq 0) {
      $parts = $st.Output.Split('|')
      if ($parts[0] -ne 'running') { throw "容器未处于 running 状态: $($st.Output)" }
      if ($parts[1] -eq 'healthy' -or $parts[1] -eq 'no-healthcheck') { return $st.Output }
      Write-Step "容器健康状态: $($st.Output)"
    }
    Start-Sleep -Seconds 1
  }
  throw "容器在 $TimeoutSeconds 秒内未达到 healthy 状态"
}

try {
  $script:CurlPath = Get-CurlExe

  # 1. Docker 可用性检查
  $ver = Invoke-Docker version --format '{{.Server.Version}}'
  if ($ver.ExitCode -ne 0) {
    throw "Docker 守护进程不可用: $($ver.Output)"
  }
  Write-Step "Docker 服务版本: $($ver.Output)"

  # 2. 准备镜像
  if ($Build) {
    $script:EffectiveImage = "sepril-smoke-local:$PID"
    $script:ImageBuiltHere = $true
    $dfPath = Join-Path $BuildContext $Dockerfile
    Write-Step "本地构建镜像 $script:EffectiveImage（Dockerfile: $dfPath）"
    $b = Invoke-Docker build -f $dfPath -t $script:EffectiveImage $BuildContext
    if ($b.ExitCode -ne 0) { throw "docker build 失败:\n$($b.Output)" }
  } else {
    $p = Invoke-Docker pull $script:EffectiveImage
    if ($p.ExitCode -ne 0) {
      $inspectLocal = Invoke-Docker image inspect $script:EffectiveImage
      if ($inspectLocal.ExitCode -ne 0) {
        throw "无法拉取镜像 $script:EffectiveImage 且本地不存在: $($p.Output)"
      }
      Write-Warning "拉取镜像失败，使用本地已有同名镜像继续: $($p.Output)"
    }
  }

  # 3. 创建临时卷并启动容器（127.0.0.1 绑定 + /data 持久化）
  Write-Step "创建临时卷 $script:VolumeName 并启动容器 $script:ContainerName（映射 127.0.0.1:${HostPort}:8443）"
  $v = Invoke-Docker volume create $script:VolumeName
  if ($v.ExitCode -ne 0) { throw "创建数据卷失败: $($v.Output)" }

  # 用数组展开传递参数，避免 "-p" / "-v" 被 PowerShell 解析为函数公共参数
  $runArgs = @('run', '-d', '--name', $script:ContainerName, '-p', "127.0.0.1:${HostPort}:8443", '-v', "${script:VolumeName}:/data", $script:EffectiveImage)
  $run = Invoke-Docker @runArgs
  if ($run.ExitCode -ne 0) { throw "docker run 失败: $($run.Output)" }

  # 4. 验证容器健康与 HTTPS /healthz
  Wait-ContainerHealthy -TimeoutSeconds 90 | Out-Null
  $hz = Wait-Healthz -TimeoutSeconds 60
  Write-Step "首次 healthz 通过: HTTP $($hz.Status) $($hz.Body)"

  # 5. 日志中出现 Setup token
  $logs1 = (Invoke-Docker logs $script:ContainerName).Output
  $m = [regex]::Match($logs1, 'Setup token:\s*([^\s\r\n]+)')
  if (-not $m.Success) {
    throw "容器首次启动日志中未找到 'Setup token:'，日志摘录:`n$($logs1.Substring(0, [Math]::Min(1500, $logs1.Length)))"
  }
  $token = $m.Groups[1].Value
  Write-Step '已从容器日志提取 Setup token（不打印明文）'

  # 6. 初始化管理员 + 验证 setup-token.txt 被删除
  $setupBody = @{ token = $token; username = 'smoke_admin'; password = 'SmokeAdmin#2026Pass' } | ConvertTo-Json -Compress
  $setupRes = Invoke-Http -Method 'POST' -Path '/api/setup/admin' -Body $setupBody -CookieJar ''
  if ($setupRes.Status -ne 201) {
    throw "POST /api/setup/admin 期望 201，实际 $($setupRes.Status): $($setupRes.Body)"
  }
  Start-Sleep -Seconds 1
  $tokenFileCheck = Invoke-Docker exec $script:ContainerName test -f /data/setup-token.txt
  if ($tokenFileCheck.ExitCode -eq 0) {
    throw '管理员初始化成功后 /data/setup-token.txt 仍未删除'
  }
  Write-Step '管理员初始化成功，setup-token.txt 已删除'

  # 7. 重启容器 → 不再打印 Setup token，/data 持久化，可登录且 /api/auth/me 正常
  Write-Step "重启容器以验证持久化与 token 不再打印"
  $restart = Invoke-Docker restart $script:ContainerName
  if ($restart.ExitCode -ne 0) { throw "docker restart 失败: $($restart.Output)" }

  # 获取重启后的时间用于 --since 过滤日志（保险起见同时对比完整日志计数）
  $fullLogsBefore = (Invoke-Docker logs $script:ContainerName).Output
  $countTokenBefore = ([regex]::Matches($fullLogsBefore, 'Setup token:')).Count

  Wait-ContainerHealthy -TimeoutSeconds 90 | Out-Null
  Wait-Healthz -TimeoutSeconds 60 | Out-Null

  $fullLogsAfter = (Invoke-Docker logs $script:ContainerName).Output
  $countTokenAfter = ([regex]::Matches($fullLogsAfter, 'Setup token:')).Count
  if ($countTokenAfter -gt $countTokenBefore) {
    throw "重启后容器再次打印了 Setup token（次数由 $countTokenBefore 增至 $countTokenAfter）"
  }

  $loginBody = @{ username = 'smoke_admin'; password = 'SmokeAdmin#2026Pass' } | ConvertTo-Json -Compress
  $loginRes = Invoke-Http -Method 'POST' -Path '/api/auth/login' -Body $loginBody -CookieJar "$env:TEMP\sepril-smoke-cookie-$PID.txt"
  if ($loginRes.Status -ne 200) {
    throw "重启后登录失败（期望 200，实际 $($loginRes.Status)）: $($loginRes.Body)"
  }
  $meRes = Invoke-Http -Method 'GET' -Path '/api/auth/me' -CookieJar "$env:TEMP\sepril-smoke-cookie-$PID.txt"
  if ($meRes.Status -ne 200 -or $meRes.Body -notmatch 'smoke_admin') {
    throw "重启后 /api/auth/me 未返回原管理员（HTTP $($meRes.Status)）: $($meRes.Body)"
  }
  Write-Step '重启后未再次打印 Setup token，管理员账号与数据通过 /data 卷完整保留'

  Write-Host "`n[SMOKE] Docker 冒烟测试全部通过 ✔" -ForegroundColor Green
  exit 0
}
catch {
  Write-Host "`n[SMOKE] Docker 冒烟测试失败: $($_.Exception.Message)" -ForegroundColor Red
  try {
    $dump = Invoke-Docker logs --tail 100 $script:ContainerName
    if ($dump.ExitCode -eq 0) {
      # 诊断输出中对 Setup token 打码，避免泄露到测试报告
      $safeLogs = [regex]::Replace($dump.Output, '(Setup token:\s*)\S+', '$1***REDACTED***')
      Write-Host "`n[容器日志尾部]`n$safeLogs" -ForegroundColor Yellow
    }
  } catch {
    # 忽略诊断日志收集异常
  }
  exit 1
}
finally {
  Write-Step '清理临时容器、临时数据卷与测试 Cookie 文件'
  try { Invoke-Docker rm -f $script:ContainerName | Out-Null } catch {}
  try { Invoke-Docker volume rm -f $script:VolumeName | Out-Null } catch {}
  if ($script:ImageBuiltHere) {
    try { Invoke-Docker rmi -f $script:EffectiveImage | Out-Null } catch {}
  }
  $cookieFile = Join-Path $env:TEMP "sepril-smoke-cookie-$PID.txt"
  if (Test-Path $cookieFile) {
    Remove-Item $cookieFile -Force -ErrorAction SilentlyContinue
  }
}
