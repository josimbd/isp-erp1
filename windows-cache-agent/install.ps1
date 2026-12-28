# Windows PowerShell 5.1+ / PowerShell 7. Review package installer.
# No dependency downloads, firewall edits, service/task registration or traffic changes.
[CmdletBinding(SupportsShouldProcess=$true, ConfirmImpact='High')]
param(
  [Parameter(Mandatory=$true)][uri]$ErpOrigin,
  [Parameter(Mandatory=$false)][ValidateRange(0,65535)][int]$DashboardPort=0,
  [Parameter(Mandatory=$true)][string]$CacheRoot,
  [Parameter(Mandatory=$false)][string]$ReportInterface,
  [Parameter(Mandatory=$false)][ValidateRange(1000,86400000)][long]$LicenseMaxAgeMs = 300000
)
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows installer only.' }
if ($ErpOrigin.Scheme -ne 'https' -or $ErpOrigin.UserInfo -or $ErpOrigin.Query -or $ErpOrigin.Fragment -or $ErpOrigin.AbsolutePath -ne '/') { throw 'Use the ERP HTTPS origin, with no path, query or credentials.' }
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js >=22 is required. No software was installed. Review and approve the runtime installation separately.' }
$ver = (& $node.Source --version).TrimStart('v').Split('.')[0]
if ([int]$ver -lt 22) { throw 'Node.js >=22 is required; no upgrade was performed.' }
if ($DashboardPort -eq 0) { $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0); try { $listener.Start(); $DashboardPort=([Net.IPEndPoint]$listener.LocalEndpoint).Port } finally { $listener.Stop() } }
$source=Join-Path $PSScriptRoot 'agent.js'
if (-not (Test-Path -LiteralPath $source -PathType Leaf) -or -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'disk-inventory.mjs') -PathType Leaf) -or -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'public/index.html') -PathType Leaf)) { throw 'Agent package incomplete.' }
$data=Join-Path $env:LOCALAPPDATA 'JupiterCacheAgent'
if (-not [IO.Path]::IsPathRooted($CacheRoot)) { throw 'Use an absolute cache folder.' }
$CacheRoot=[IO.Path]::GetFullPath($CacheRoot)
if (-not [IO.Path]::IsPathRooted($CacheRoot) -or $CacheRoot.StartsWith('\\') -or $CacheRoot.Equals([IO.Path]::GetPathRoot($CacheRoot),[StringComparison]::OrdinalIgnoreCase)) { throw 'Use a dedicated, new local cache folder, not a drive root or network path.' }
if ((Test-Path -LiteralPath $data) -or (Test-Path -LiteralPath $CacheRoot)) { throw 'Installation refuses existing data/cache folders; no existing files changed.' }
if ($CacheRoot.StartsWith($data+'\',[StringComparison]::OrdinalIgnoreCase) -or $data.StartsWith($CacheRoot+'\',[StringComparison]::OrdinalIgnoreCase) -or $CacheRoot.Equals($data,[StringComparison]::OrdinalIgnoreCase)) { throw 'The secret data directory and cache root must be separate.' }
function Assert-RealAncestors([string]$Path) {
  $parent=Split-Path -Parent $Path
  if (-not (Test-Path -LiteralPath $parent -PathType Container)) { throw 'Create/review the parent directory separately.' }
  while ($parent) {
    $item=Get-Item -LiteralPath $parent -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse and linked ancestors are not allowed.' }
    $next=Split-Path -Parent $parent; if ($next -eq $parent) { break }; $parent=$next
  }
}
Assert-RealAncestors $data
Assert-RealAncestors $CacheRoot
if (-not $PSCmdlet.ShouldProcess("$data and $CacheRoot",'Create restricted local directories and configure the agent; no network actions')) { return }
function Set-PrivateAcl([string]$Path) {
  $owner=[Security.Principal.WindowsIdentity]::GetCurrent().User
  $security=New-Object Security.AccessControl.DirectorySecurity
  $security.SetOwner($owner)
  $security.SetAccessRuleProtection($true,$false)
  $inherit=[Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  foreach($sid in @($owner, ([Security.Principal.SecurityIdentifier]::new('S-1-5-18')), ([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')))) {
    $rule=New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl',$inherit,'None','Allow')
    $security.AddAccessRule($rule)
  }
  Set-Acl -LiteralPath $Path -AclObject $security
  $verify=Get-Acl -LiteralPath $Path
  if (-not $verify.AreAccessRulesProtected) { throw 'Failed to restrict directory ACL.' }
  $allowed=@($owner.Value,'S-1-5-18','S-1-5-32-544')
  foreach($rule in $verify.Access) {
    $id=$rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
    if ($id -notin $allowed) { throw 'Unexpected ACL principal; refusing secret writes.' }
  }
}
[IO.Directory]::CreateDirectory($data) | Out-Null
Set-PrivateAcl $data
[IO.Directory]::CreateDirectory($CacheRoot) | Out-Null
Set-PrivateAcl $CacheRoot
function Write-PrivateText([string]$Path,[string]$Value) {
  if (Test-Path -LiteralPath $Path) { throw 'Existing private file will not be overwritten.' }
  [IO.File]::WriteAllText($Path,$Value,(New-Object Text.UTF8Encoding($false)))
}
function Save-Secret([string]$Prompt,[string]$Path,[int]$MinLength) {
  $secret=Read-Host -Prompt $Prompt -AsSecureString
  $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  try {
    $plain=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if ($plain.Length -lt $MinLength -or $plain.Contains("`r") -or $plain.Contains("`n")) { throw 'Invalid secret length or characters.' }
    Write-PrivateText $Path $plain
  } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secret.Dispose(); Remove-Variable plain -ErrorAction SilentlyContinue }
}
Save-Secret 'ERP node token (input hidden; never echoed)' (Join-Path $data 'erp-token.secret') 1
$bytes=New-Object byte[] 32
$rng=[Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes); Write-PrivateText (Join-Path $data 'dashboard-password.secret') ([Convert]::ToBase64String($bytes)) } finally { $rng.Dispose(); [Array]::Clear($bytes,0,$bytes.Length) }
$config=[ordered]@{
  erp_origin=$ErpOrigin.GetLeftPart([UriPartial]::Authority)
  node_id=[guid]::NewGuid().ToString()
  dashboard_host='127.0.0.1'
  dashboard_port=$DashboardPort
  cache_root=$CacheRoot
  report_interface=$ReportInterface
  heartbeat_interval_ms=60000
  license_max_age_ms=$LicenseMaxAgeMs
  lan_opt_in=$false
  cleanup_opt_in=$false
  share_storage_path=$false
}
Write-PrivateText (Join-Path $data 'config.json') ($config | ConvertTo-Json)
Copy-Item -LiteralPath $source -Destination (Join-Path $data 'agent.js')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'disk-inventory.mjs') -Destination (Join-Path $data 'disk-inventory.mjs')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'public') -Destination (Join-Path $data 'public') -Recurse
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start-CacheAgent.ps1') -Destination (Join-Path $data 'Start-CacheAgent.ps1')
Write-Host 'Configured. No process, service, firewall, software installation or network connection was started.'
Write-Host ('Start manually, as the same Windows user: & "'+(Join-Path $data 'Start-CacheAgent.ps1')+'"')
Write-Host ("Dashboard: http://127.0.0.1:"+$DashboardPort+"/ (username owner; random password stored only in private dashboard-password.secret)")
