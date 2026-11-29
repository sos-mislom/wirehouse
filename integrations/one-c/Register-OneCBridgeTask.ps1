param(
    [Parameter(Mandatory = $true)][string[]]$EnvFile,
    [string]$PythonPath = "pythonw",
    [string]$TaskName = "Wirehouse-OneC-Exchange-Attach"
)
$ErrorActionPreference = "Stop"
if ($TaskName -notmatch '^Wirehouse-OneC-Exchange-Attach(?:-[A-Za-z0-9_-]{1,48})?$') {
    throw "Use a dedicated Wirehouse-OneC-Exchange-Attach task name; the legacy task name is reserved for retirement."
}
$privateFiles = @($EnvFile | ForEach-Object { (Resolve-Path -LiteralPath $_).Path })
$pythonExecutable = (Get-Command $PythonPath -ErrorAction Stop).Source
$guardPython = $pythonExecutable
if ([IO.Path]::GetFileName($pythonExecutable) -ieq 'pythonw.exe') {
    $guardPython = Join-Path ([IO.Path]::GetDirectoryName($pythonExecutable)) 'python.exe'
}
if (-not (Test-Path -LiteralPath $guardPython -PathType Leaf)) {
    throw 'LEGACY_ONE_C_WATCHER_STATUS_UNAVAILABLE: console Python is required for the read-only retirement guard.'
}
& $guardPython (Join-Path $PSScriptRoot 'legacy_watcher.py') | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw 'LEGACY_ONE_C_WATCHER_MUST_BE_RETIRED: archive, disable and stop the old task and its owned processes before registering a new watcher.'
}
$runnerPath = Join-Path $PSScriptRoot "watch_one_c.py"
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$arguments = '"' + $runnerPath + '"' + (($privateFiles | ForEach-Object { ' --env-file "' + $_ + '"' }) -join '')
$action = New-ScheduledTaskAction -Execute $pythonExecutable -Argument $arguments -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description "Wirehouse attach-only watcher. Reuses one matching open Automation client; pauses if unavailable. No fresh COM connections." -Force | Select-Object TaskName, State
