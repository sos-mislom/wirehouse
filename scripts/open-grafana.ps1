param(
  [Parameter(Mandatory)][string]$Server,
  [Parameter(Mandatory)][string]$KeyPath,
  [switch]$Check
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Net.Http
$ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
$sshArgs = @('-o','StrictHostKeyChecking=yes','-o','BatchMode=yes','-o','IdentitiesOnly=yes',
             '-o','ConnectTimeout=10','-i',(Resolve-Path -LiteralPath $KeyPath).Path)
$domain = 'grafana.bytrix.localhost:13307'
$http = [System.Net.Http.HttpClientHandler]::new()
$http.UseProxy = $false
$http.AllowAutoRedirect = $false
$client = [System.Net.Http.HttpClient]::new($http)
$client.Timeout = [TimeSpan]::FromSeconds(10)
$client.BaseAddress = [uri]'http://127.0.0.1:13307'
$client.DefaultRequestHeaders.Host = $domain
function Get-MonitorPassword {
  $pw = & $ssh @sshArgs $Server 'cat /opt/wirehouse/monitoring/keys/admin'
  if ($LASTEXITCODE -ne 0 -or $pw -isnot [string] -or $pw.Length -lt 32) {throw 'Cannot read Grafana credentials'}
  return $pw
}
function Clear-MonitorClipboard {
  if ($script:copied -and [Windows.Forms.Clipboard]::GetText() -ceq $script:copied) {
    [Windows.Forms.Clipboard]::Clear()
  }
  $script:copied = $null
}
try {
  $options = @('-N','-T','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=20','-o','ServerAliveCountMax=3',
     '-L','127.0.0.1:13307:127.0.0.1:13307') + $sshArgs + $Server
  $tunnel = Start-Process -FilePath $ssh -ArgumentList ($options | ForEach-Object { '"' + $_ + '"' }) -WindowStyle Hidden -PassThru
  $connected = $false
  for ($i=0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 250
    if ($tunnel.HasExited) {break}
    try {
      $reply = $client.GetAsync('/api/health').GetAwaiter().GetResult()
      if ($reply.IsSuccessStatusCode -and !$tunnel.HasExited) { $connected = $true; break }
    } catch { }
  }
  if (!$connected) { throw 'Проверьте подключение к серверу и закройте предыдущее окно Bytrix Grafana.' }
  $listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 13307 -State Listen
  if ($listener.OwningProcess -ne $tunnel.Id -or $tunnel.HasExited) { throw 'Локальный порт занят. Закройте предыдущее окно Bytrix Grafana.' }
  if ($Check) {
    if ([int]$client.GetAsync('/api/dashboards/uid/bytrix').Result.StatusCode -ne 401) { throw 'Unexpected anonymous access' }
    $auth = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('bytrix_admin:' + (Get-MonitorPassword)))
    $client.DefaultRequestHeaders.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Basic',$auth)
    $info = $client.GetStringAsync('/api/dashboards/uid/bytrix').GetAwaiter().GetResult() | ConvertFrom-Json
    $state = $client.GetStringAsync('/api/datasources/proxy/uid/bytrix-prom/api/v1/query?query=up').GetAwaiter().GetResult() | ConvertFrom-Json
    $sample = @($state.data.result | Where-Object { $_.metric.job -eq 'bytrix' })
    Write-Output "Grafana auth OK, panels=$($info.dashboard.panels.Count), API up=$($sample[0].value[1])"
    if ($sample[0].value[1] -ne '1') { throw 'API target down' }
    return
  }
  [Windows.Forms.Application]::EnableVisualStyles()
  $window = [Windows.Forms.Form]::new()
  $window.Text = 'Bytrix Grafana'
  $window.StartPosition = 'CenterScreen'
  $window.ClientSize = [Drawing.Size]::new(440,168)
  $window.FormBorderStyle = 'FixedDialog'
  $window.MaximizeBox = $false
  $window.Font = [Drawing.Font]::new('Segoe UI',10)
  $label = [Windows.Forms.Label]::new()
  $label.SetBounds(18,16,410,62)
  $label.Text = "Логин     bytrix_admin`r`nОставьте это окно открытым на время работы."
  $window.Controls.Add($label)
  $copy = [Windows.Forms.Button]::new()
  $copy.SetBounds(16,80,209,40)
  $copy.Text = 'Скопировать пароль'
  $copy.Add_Click({
    try {
      $script:copied = Get-MonitorPassword
      [Windows.Forms.Clipboard]::SetText($script:copied)
      $script:until = [DateTime]::UtcNow.AddSeconds(45)
      $copy.Text = 'Скопирован на 45 сек.'
    } catch { $copy.Text = 'Повторить копирование' }
  })
  $window.Controls.Add($copy)
  $open = [Windows.Forms.Button]::new()
  $open.SetBounds(233,80,190,40)
  $open.Text = 'Открыть Grafana'
  $open.Add_Click({ if (!$tunnel.HasExited) { Start-Process "http://$domain/d/bytrix" } })
  $window.Controls.Add($open)
  $close = [Windows.Forms.Label]::new()
  $close.SetBounds(18,129,410,28)
  $close.Text = 'Закройте это окно, чтобы отключиться.'
  $window.Controls.Add($close)
  $timer = [Windows.Forms.Timer]::new()
  $timer.Interval = 1000
  $timer.Add_Tick({
    if ($tunnel.HasExited) { $window.Close(); return }
    if ($script:copied -and [DateTime]::UtcNow -gt $script:until) {
      try { Clear-MonitorClipboard; $copy.Text = 'Скопировать пароль' } catch { }
    }
  })
  $timer.Start()
  [void]$window.ShowDialog()
} catch {
  if ($Check) { throw }
  [void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'Bytrix Grafana')
} finally {
  if ($timer) { $timer.Dispose() }
  if ($tunnel -and !$tunnel.HasExited) { $tunnel.Kill(); $tunnel.WaitForExit() }
  $client.Dispose()
  try { Clear-MonitorClipboard } catch { }
}
