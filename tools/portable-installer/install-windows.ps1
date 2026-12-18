[CmdletBinding()]
param(
    [ValidateSet("DockerWSL","Scan","KeepAlive")][string]$Mode="DockerWSL",
    [ValidatePattern("^[A-Z]$")][string]$Drive,
    [string]$Rootfs,
    [ValidatePattern("^[A-Fa-f0-9]{64}$")][string]$RootfsSha256,
    [string]$Bundle,
    [string]$TrustedKey,
    [string]$RuntimeEnv,
    [ValidatePattern("^[a-f0-9]{32}$")][string]$Instance,
    [ValidateRange(1024,65535)][int]$HostPort,
    [ValidateRange(1,65535)][int]$ContainerPort,
    [switch]$SkipDependencyInstall,
    [switch]$CollectorHealth
)
$ErrorActionPreference="Stop"
$wsl=Join-Path $env:SystemRoot "System32\wsl.exe"
function WslRun {
    param([string[]]$Arguments)
    & $wsl @Arguments
    if($LASTEXITCODE -ne 0){ throw "WSL step failed ($LASTEXITCODE)" }
}
function Show-Disks {
    Get-Volume | Sort-Object DriveLetter | Select-Object DriveLetter, FileSystem, DriveType,HealthStatus,Size,SizeRemaining,UniqueId
}
function Selected-Volume {
    param([string]$Letter)
    $v=Get-Volume -DriveLetter $Letter
    if($v.DriveType -ne "Fixed" -or $v.FileSystem -ne "NTFS" -or $v.HealthStatus -ne "Healthy" -or !$v.UniqueId -or !$v.Size){
        throw "Select an existing healthy fixed NTFS drive."
    }
    $v
}
function Used-Percent {
    param($Volume)
    [int][Math]::Floor(100.0*($Volume.Size-$Volume.SizeRemaining)/$Volume.Size)
}
function Grant-Private {
    param([string]$Path,[string]$Sid)
    & (Join-Path $env:SystemRoot "System32\icacls.exe") $Path /inheritance:r /grant:r "*${Sid}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
    if($LASTEXITCODE -ne 0){throw "Could not lock private Windows install directory"}
}
function No-JunctionPath {
    param([string]$Path)
    $p=Get-Item -LiteralPath $Path
    while($null -ne $p){
        if($p.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Storage may not traverse a junction or reparse point."}
        $p=if($p.PSIsContainer){$p.Parent}else{$p.Directory}
    }
}
function Wsl-Path {
    param([string]$Distro,[string]$Path)
    $resolved=(Resolve-Path -LiteralPath $Path).ProviderPath
    (WslRun -Arguments @("-d",$Distro,"--user","root","--exec","wslpath","-a","-u",$resolved) | Out-String).Trim()
}

if($Mode -eq "Scan"){Show-Disks;exit 0}
if(!(Test-Path -LiteralPath $wsl -PathType Leaf)){throw "WSL2 is required. Enable WSL in Windows, reboot if requested, and re-run."}
$controlRoot=Join-Path $env:ProgramData "ERPPortable"
if($Mode -eq "KeepAlive"){
    if(!$Instance){throw "Installation identifier required"}
    $control=Join-Path $controlRoot $Instance
    No-JunctionPath $control
    $state=Get-Content -LiteralPath (Join-Path $control "windows.json") -Raw | ConvertFrom-Json
    if($state.Instance -ne $Instance -or $state.Distro -ne "ERPPortable-$Instance" -or $state.LinuxInstance -notmatch "^[a-f0-9]{32}$"){
        throw "Invalid Windows startup state."
    }
    $selected=Selected-Volume $state.Drive
    if($selected.UniqueId -ne $state.Volume){throw "The selected Windows volume no longer matches."}
    $distro=$state.Distro
    $linuxId=$state.LinuxInstance
    $linuxState="/var/lib/erp-portable/$linuxId/state.json"
    $linuxLauncher="/var/lib/erp-portable/$linuxId/launcher.py"
    $service="erp-portable-$linuxId.service"
    # Keep WSL alive independently of service processes, which do not alone
    # hold a WSL instance open. No reboot, unregister or volume edits.
    $keeper=Start-Process -FilePath $wsl -ArgumentList @("-d",$distro,"--user","root","--exec","sleep","infinity") -WindowStyle Hidden -PassThru
    try {
        while(!$keeper.HasExited){
            $v=Selected-Volume $state.Drive
            if($v.UniqueId -ne $state.Volume){throw "The selected drive identity changed."}
            $used=Used-Percent $v
            $usedBytes=$v.Size-$v.SizeRemaining
            WslRun -Arguments @("-d",$distro,"--user","root","--exec","/usr/bin/python3",$linuxLauncher,"guard","--state",$linuxState,
                "--backing-pressure",[string]$used,"--backing-used-bytes",[string]$usedBytes,"--backing-total-bytes",[string]$v.Size) | Out-Null
            if($used -ge 90){
                WslRun -Arguments @("-d",$distro,"--user","root","--exec","systemctl","stop",$service) | Out-Null
            }else{
                WslRun -Arguments @("-d",$distro,"--user","root","--exec","systemctl","start",$service) | Out-Null
            }
            Start-Sleep -Seconds 60
        }
        throw "The WSL keepalive process exited."
    } finally {
        try { WslRun -Arguments @("-d",$distro,"--user","root","--exec","systemctl","stop",$service) | Out-Null } catch { }
        if(!$keeper.HasExited){ Stop-Process -Id $keeper.Id }
    }
}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin=([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if(!$isAdmin){throw "Run this installer once as an elevated Windows account which will own the WSL distribution."}
if(!$Drive){ Show-Disks | Format-Table; $Drive=(Read-Host "Choose fixed drive letter").Trim().ToUpperInvariant() }
if($Drive -notmatch "^[A-Z]$"){throw "Choose a single drive letter."}
$volume=Selected-Volume $Drive
if((Used-Percent $volume) -ge 90){throw "Windows backing drive has insufficient safe headroom."}
if(!$Rootfs){$Rootfs=Read-Host "Path to the approved Ubuntu WSL rootfs TAR"}
if(!$RootfsSha256){$RootfsSha256=Read-Host "Trusted SHA-256 from approved distributor"}
if(!$Bundle){$Bundle=Read-Host "Path to signed serving-runtime bundle directory"}
if(!$TrustedKey){$TrustedKey=Read-Host "Path to trusted serving-runtime signing public key"}
if(!$RuntimeEnv){$RuntimeEnv=Read-Host "Path to protected runtime environment file"}
foreach($p in @($Rootfs,$Bundle,$TrustedKey,$RuntimeEnv)){if(!(Test-Path -LiteralPath $p)){throw "Missing installation input."}}
if($RootfsSha256 -notmatch "^[A-Fa-f0-9]{64}$"){throw "Expected a trusted SHA-256 digest."}
if(($HostPort -and !$ContainerPort) -or ($ContainerPort -and !$HostPort)){throw "Set both host and container ports."}
No-JunctionPath $RuntimeEnv
foreach($rule in (Get-Acl -LiteralPath $RuntimeEnv).Access){
    $sid=$rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
    if($rule.AccessControlType -eq "Allow" -and $sid -notin @($identity.User.Value,"S-1-5-18","S-1-5-32-544") -and
       ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData)){throw "Protect the runtime environment file against other identities before installing."}
}
$instance=[guid]::NewGuid().ToString("N")
$distro="ERPPortable-$instance"
$destination=Join-Path ("${Drive}:\") $distro
if(Test-Path -LiteralPath $destination){throw "WSL install target already exists; no overwrite."}
No-JunctionPath ("${Drive}:\")
if(!(Test-Path -LiteralPath $controlRoot)){
    New-Item -ItemType Directory -Path $controlRoot | Out-Null
    Grant-Private $controlRoot $identity.User.Value
}else{
    foreach($rule in (Get-Acl -LiteralPath $controlRoot).Access){
        $sid=$rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
        if($rule.AccessControlType -eq "Allow" -and $sid -notin @($identity.User.Value,"S-1-5-18","S-1-5-32-544") -and
           ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Write)){throw "Existing Windows installer folder is writable by another identity."}
    }
}
No-JunctionPath $controlRoot
$control=Join-Path $controlRoot $instance
New-Item -ItemType Directory -Path $control | Out-Null
Grant-Private $control $identity.User.Value
$stagedRootfs=Join-Path $control "ubuntu-rootfs.tar"
Copy-Item -LiteralPath $Rootfs -Destination $stagedRootfs
if((Get-FileHash -LiteralPath $stagedRootfs -Algorithm SHA256).Hash -ne $RootfsSha256){throw "Ubuntu artifact digest mismatch."}
New-Item -ItemType Directory -Path $destination | Out-Null
Grant-Private $destination $identity.User.Value
$listed=(WslRun -Arguments @("--list","--quiet") | Out-String) -replace "`0",""
if(($listed -split "\r?\n").Trim() -contains $distro){throw "Refusing to replace an existing WSL distro."}
WslRun -Arguments @("--import",$distro,$destination,$stagedRootfs,"--version","2") | Out-Null
# Ubuntu paths are resolved through the isolated distro. The app storage is
# the native ext4 VHDX on the chosen host drive, never a DrvFs mount.
$stage="/root/erp-portable-input-$instance"
$rootExec=@("-d",$distro,"--user","root","--exec")
WslRun -Arguments ($rootExec+@("mkdir","-m","0700","--",$stage)) | Out-Null
WslRun -Arguments ($rootExec+@("install","-m","0600","--",(Wsl-Path $distro $RuntimeEnv),"$stage/runtime.env")) | Out-Null
WslRun -Arguments ($rootExec+@("install","-m","0600","--",(Wsl-Path $distro $TrustedKey),"$stage/trusted.pem")) | Out-Null
$linuxArgs=$rootExec+@("/bin/bash",(Wsl-Path $distro (Join-Path $PSScriptRoot "install-ubuntu.sh")),
    "install","--mount","/","--bundle",(Wsl-Path $distro $Bundle),"--trusted-key","$stage/trusted.pem",
    "--runtime-env","$stage/runtime.env","--confirm","INSTALL","--require-backing-guard")
if(!$SkipDependencyInstall){$linuxArgs+="--install-dependencies"}
if($CollectorHealth){$linuxArgs+="--collector-health"}
if($HostPort){$linuxArgs+=@("--host-port",[string]$HostPort,"--container-port",[string]$ContainerPort)}
try {
    $lines=@(WslRun -Arguments $linuxArgs)
} finally {
    # Remove only the new duplicate secret staged by this installer.
    WslRun -Arguments ($rootExec+@("rm","-f","--","$stage/runtime.env")) | Out-Null
}
$linuxId=($lines | Select-Object -Last 1).Trim()
if($linuxId -notmatch "^[a-f0-9]{32}$"){throw "No exact Linux instance receipt."}
@{Instance=$instance;Distro=$distro;LinuxInstance=$linuxId;Volume=$volume.UniqueId;Drive=$Drive} |
    ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $control "windows.json") -Encoding UTF8
$copy=Join-Path $control "install-windows.ps1"
Copy-Item -LiteralPath $PSCommandPath -Destination $copy
$action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe") -Argument ('-NoProfile -NonInteractive -File "'+$copy+'" -Mode KeepAlive -Instance '+$instance)
$trigger=New-ScheduledTaskTrigger -AtStartup
# Pin the owning user's service context; SYSTEM has a different WSL registry.
# Some Windows/WSL policies cannot start a distro under S4U. Treat an
# unattended reboot under this exact account/version as a release gate.
$principal=New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType S4U -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $distro -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Start-ScheduledTask -TaskName $distro
Write-Output "WSL runtime created: $instance. Verify the registered task after a controlled Windows reboot without signing in."
