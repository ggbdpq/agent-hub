#requires -Version 7
param(
  [ValidateSet('run','check','package','smoke')][string]$Action='run',
  [string]$Out,
  [ValidateSet('phase1','phase2','phase3','final')][string]$Ui='final',
  [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Profile='demo',
  [int]$ApiPort=8808, [int]$TsPort=8809, [int]$GoPort=8810
)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$root=(Resolve-Path -LiteralPath "$PSScriptRoot/../..").Path
$packed=Test-Path -LiteralPath "$PSScriptRoot/AgentHub.exe"
$env:AH_ROOT=$PSScriptRoot
$env:AH_PROFILE=$Profile
$env:AH_DATA=Join-Path $env:LOCALAPPDATA "AgentHub/profiles/$Profile"
$env:AH_API_PORT="$ApiPort"
$env:AH_TS_PORT="$TsPort"
$env:AH_GO_PORT="$GoPort"
$env:AGENT_HUB_LLM='scripted'
foreach ($setting in 'OPENAI_API_KEY','OPENAI_BASE_URL','OPENAI_MODEL','OPENAI_PROVIDER','AGENT_SUMMARY_MODEL','NODE_OPTIONS') {
  [Environment]::SetEnvironmentVariable($setting,$null,'Process')
}
$env:PATH="$PSScriptRoot;$root/apps/agent-go;$env:PATH"
if((@($ApiPort,$TsPort,$GoPort) | Sort-Object -Unique).Count -ne 3){throw '服务端口必须不同'}
$python=$env:AH_PYTHON
if(!$python){
  $python="$env:LOCALAPPDATA/AgentHub/python312/Scripts/python.exe"
  if(!(Test-Path -LiteralPath $python)){$python="$root/apps/api/.venv/Scripts/python.exe"}
}
if(Test-Path -LiteralPath $python) {
  $env:AH_PYTHON=(Resolve-Path -LiteralPath $python).Path
  $env:PATH="$(Split-Path $env:AH_PYTHON);$env:PATH"
}
$node=Get-Command node.exe -All -ErrorAction SilentlyContinue | Where-Object {$_.Version.Major -eq 24 -and $_.Version.Minor -ge 21} | Select-Object -First 1
if($node){$env:PATH="$(Split-Path $node.Source);$env:PATH"}
if($packed) {
  if($Action -ne 'run'){throw '请在源代码目录执行开发命令'}
  # GUI 程序单独执行时 PowerShell 会立即返回，接入管道使启动器等待窗口退出。
  & "$PSScriptRoot/AgentHub.exe" | Out-Host
  return
}
if(!$env:NSH_TSC){
  $env:NSH_TSC=(Get-Item -Path "$root/node_modules/.pnpm/@typescript+typescript-win32-x64@*/node_modules/@typescript/typescript-win32-x64/lib/tsc.exe" -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
}
Push-Location -LiteralPath $PSScriptRoot
try {
  switch($Action) {
    run { nsh run }
    smoke { node checks/smoke.mjs }
    check {
      node --test checks/state.test.mjs
      nsh check
      nsh test
    }
    package {
      if(!$Out){$Out=Join-Path $PSScriptRoot ('.nsh/package-'+[guid]::NewGuid())}
      if(Test-Path -LiteralPath $Out){throw '请选择新目录，保留旧版包'}
      $source=if($Ui -eq 'final'){$PSScriptRoot}else{(Resolve-Path -LiteralPath ".nsh/$Ui/apps/desktop-nsh").Path}
      nsh package --target windows -o $Out $source
      $dest=Join-Path $Out 'AgentHub'
      $runtime=Get-ChildItem -LiteralPath $dest
      $desk=New-Item -ItemType Directory -Path "$dest/apps/desktop-nsh"
      Copy-Item -LiteralPath 'desktop.ps1',"$source/api.py" -Destination $desk.FullName
      foreach($item in $runtime){Copy-Item -LiteralPath $item.FullName -Destination $desk.FullName -Recurse}
      if($Ui -ne 'phase1'){
        node ../agent-go/sync.mjs
        go build -C "$root/apps/agent-go" -trimpath -o "$desk/agent-go.exe" .
      }
      node bundle.mjs "$desk/flora.mjs"
      $api=New-Item -ItemType Directory -Path "$dest/apps/api"
      Copy-Item -LiteralPath "$root/apps/api/app" -Destination $api.FullName -Recurse -Exclude '__pycache__','*.pyc'
      Copy-Item -LiteralPath "$root/apps/api/pyproject.toml" -Destination $api.FullName
      $fixtures=New-Item -ItemType Directory -Path "$dest/fixtures"
      Copy-Item -LiteralPath "$root/fixtures/inspection" -Destination $fixtures.FullName -Recurse -Exclude '__pycache__','*.pyc'
      Compress-Archive -LiteralPath "$dest/apps","$dest/fixtures" -DestinationPath "$Out/AgentHub-portable.zip"
      Get-FileHash -LiteralPath "$Out/AgentHub-portable.zip"
    }
  }
} finally {Pop-Location}
