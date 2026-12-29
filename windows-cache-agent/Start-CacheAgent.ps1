# Run as the same non-elevated Windows user who installed the agent.
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows starter only.' }
$env:JUPITER_CACHE_AGENT_DATA=$PSScriptRoot
$node=Get-Command node.exe -ErrorAction Stop
& $node.Source (Join-Path $PSScriptRoot 'agent.js')
exit $LASTEXITCODE
