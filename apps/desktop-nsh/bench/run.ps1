#requires -Version 7
param(
  [ValidateSet('build','quick','verify','headless','service','window','workflow','history','matrix','stability','startup','full','analyze','phase1')]
  [string]$Action='verify',
  [ValidateSet('ts','go')][string]$Engine='ts',
  [string]$Out,
  [string]$Snapshot,
  [string]$Portable,
  [int]$Seed=793,
  [switch]$WaitForIdle
)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$desk=Split-Path $PSScriptRoot
$root=(Resolve-Path -LiteralPath "$desk/../..").Path
if(!$env:AH_PYTHON){$env:AH_PYTHON="$env:LOCALAPPDATA/AgentHub/python312/Scripts/python.exe"}
if(!(Test-Path -LiteralPath $env:AH_PYTHON)){throw '请设置 AH_PYTHON 指向已安装 API 依赖的 python.exe'}
$env:PYTHONUTF8='1'
$env:PYTHONPATH="$root/apps/api"
$env:AGENT_HUB_LLM='scripted'
$env:OPENAI_API_KEY=''
$env:PATH=(($env:PATH -split ';')|Where-Object {$_ -notmatch '\.cargo[\\/]bin'}) -join ';'
$env:NO_PROXY='localhost,127.0.0.1'
$env:AGENT_HUB_SNAPSHOT_DIR=Join-Path $env:TEMP ('agenthub-tests-'+[guid]::NewGuid())
if($Action -eq 'analyze'){
  if(!$Out){throw '请用 -Out 选择已有的样本目录'}
  & $env:AH_PYTHON "$PSScriptRoot/analyze.py" $Out
  return
}
if($Action -ne 'quick' -and [bool]$Snapshot -ne [bool]$Portable){throw '复验固定版本时同时指定源码目录 -Snapshot 和打包输出目录 -Portable'}
if($Snapshot -and $Action -ne 'quick'){
  if($Action -in 'build','verify'){throw '固定版本仅用于采样。构建、验证使用现行源码'}
  $Snapshot=(Resolve-Path -LiteralPath $Snapshot).Path
  $Portable=(Resolve-Path -LiteralPath $Portable).Path
  foreach($file in "$Snapshot/App.tsx","$Portable/AgentHub-portable.zip","$Portable/AgentHub/apps/desktop-nsh/nsh/bundle.nshc"){
    if(!(Test-Path -LiteralPath $file)){throw "缺少文件 $file"}
  }
}
if(!$Out){$Out=Join-Path $desk ('.nsh/bench-'+[guid]::NewGuid())}
if(Test-Path -LiteralPath $Out){throw '请指定新目录。旧数据仅供 analyze 读取'}
$Out=(New-Item -ItemType Directory -Path $Out).FullName
Write-Output $Out
$node=Get-Command node.exe -All | Where-Object {$_.Version.Major -eq 24 -and $_.Version.Minor -ge 21} | Select-Object -First 1
if(!$node){throw '验证需 Node 24.21+ 的 24.x'}
$env:PATH="$(Split-Path $node.Source);$env:PATH"
if(!$env:NSH_TSC){
  $env:NSH_TSC=(Get-Item -Path "$root/node_modules/.pnpm/@typescript+typescript-win32-x64@*/node_modules/@typescript/typescript-win32-x64/lib/tsc.exe" | Select-Object -First 1).FullName
}
function Wait-HubIdle {
  while($true){
    $busy=Get-CimInstance Win32_Process | Where-Object {
      $_.ProcessId -ne $PID -and $_.Name -in 'node.exe','pwsh.exe','python.exe' -and
      $_.CommandLine -match 'bench[/\\]run\.mjs|[ /\\]bench\.ps1\b|[ /\\]benchmark\.py\b|desktop-nsh[/\\]bench[/\\]driver\.py|[ /\\]accept\.ps1\b|[ /\\]window\.ps1\b'
    }
    if(!$busy){return}
    if(!$WaitForIdle){throw '检测到其他项目正在压测。请错峰，或使用 -WaitForIdle'}
    Start-Sleep -Seconds 20
  }
}
function Build-Hub {
  node apps/agent-go/sync.mjs
  go build -C apps/agent-go -trimpath -o agent-go.exe .
  pwsh -File apps/desktop-nsh/desktop.ps1 package -Out "$Out/portable"
}
Push-Location -LiteralPath $root
try {
  if($Action -ne 'headless'){Wait-HubIdle}
  if($Action -eq 'quick'){
    $source=if($Snapshot){(Resolve-Path -LiteralPath $Snapshot).Path}else{$desk}
    node apps/agent-go/sync.mjs
    if(gofmt -l apps/agent-go){throw '请先运行 gofmt'}
    go test -C apps/agent-go -count=1 ./...
    & $env:AH_PYTHON "$PSScriptRoot/test_analyze.py"
    Push-Location -LiteralPath $source
    try {
      node --test checks/state.test.mjs
      nsh check
      nsh test
    } finally {Pop-Location}
    return
  }
  if($Snapshot){
    $null=New-Item -ItemType Directory -Path "$Out/portable"
    Copy-Item -LiteralPath "$Portable/AgentHub-portable.zip" -Destination "$Out/portable"
    Expand-Archive -LiteralPath "$Out/portable/AgentHub-portable.zip" -DestinationPath "$Out/portable/AgentHub"
  }elseif($Action -in 'build','verify','full'){Build-Hub}
  if($Action -eq 'build'){return}
  if($Action -eq 'verify'){
    if(gofmt -l apps/agent-go){throw '请先运行 gofmt'}
    go vet -C apps/agent-go ./...
    go test -C apps/agent-go -count=1 ./...
    if((go env CGO_ENABLED) -eq '1'){go test -C apps/agent-go -race ./...}
    else {Write-Warning '未完成验证，CGO 未开启，跳过 go test -race'}
    $env:AH_CONTRACT_LOG=Join-Path $Out 'model.jsonl'
    node apps/agent-go/contract.mjs
    pwsh -File apps/desktop-nsh/desktop.ps1 check
    & $env:AH_PYTHON "$PSScriptRoot/test_analyze.py"
    pwsh -File apps/desktop-nsh/desktop.ps1 smoke | Tee-Object -FilePath "$Out/smoke.log"
    & $env:AH_PYTHON "$PSScriptRoot/portable.py" "$Out/portable/AgentHub-portable.zip"
    pnpm build
    pnpm test:shared
    pnpm test:web
    pnpm test:agent
    Push-Location apps/api
    try {& $env:AH_PYTHON -m pytest -q tests} finally {Pop-Location}
    node apps/desktop-nsh/checks/web.mjs
    node apps/desktop-nsh/checks/web.mjs --restart
    return
  }
  $os=Get-CimInstance Win32_OperatingSystem
  $cpu=Get-CimInstance Win32_Processor | Select-Object -First 1
  if($Action -eq 'full'){
    $env:AH_CONTRACT_LOG=Join-Path $Out 'model.jsonl'
    node apps/agent-go/contract.mjs
    if($Snapshot){
      $env:AH_BENCH_RUNTIME="$Out/portable/AgentHub/apps/desktop-nsh"
      node "$Snapshot/checks/smoke.mjs" | Tee-Object -FilePath "$Out/smoke.log"
    }else{
      pwsh -File apps/desktop-nsh/desktop.ps1 smoke | Tee-Object -FilePath "$Out/smoke.log"
    }
  }
  $ui=if($Snapshot){$Snapshot}else{$desk}
  $runtime="$Out/portable/AgentHub/apps/desktop-nsh"
  $files=@((Get-Command node.exe).Source,(Get-Command nsh.exe).Source,$env:AH_PYTHON,
    "$Out/portable/AgentHub-portable.zip","$Out/portable/AgentHub/apps/desktop-nsh/flora.mjs",
    "$ui/App.tsx","$ui/nsh.json",'apps/desktop-nsh/bench/window.case','apps/agent-go/data.json',
    "$runtime/AgentHub.exe","$runtime/nsh/bundle.nshc",'apps/desktop-nsh/bench/driver.py')
  if(Test-Path -LiteralPath $runtime){$files+="$runtime/api.py","$runtime/agent-go.exe"}
  else{$files+='apps/agent-go/agent-go.exe','apps/desktop-nsh/api.py'}
  $files+=@(Get-ChildItem -LiteralPath $ui -File | Where-Object { $_.Extension -in '.tsx','.ts' -and $_.Name -notmatch '(^App\.tsx|test\.tsx)$' } | ForEach-Object {$_.FullName})
  $files+="$PSScriptRoot/resources.py"
  if($Action -eq 'full'){Wait-HubIdle}
  $meta=[ordered]@{
    os=$os.Caption;version=$os.Version;cpu=$cpu.Name;cores=$cpu.NumberOfLogicalProcessors
    ramKiB=$os.TotalVisibleMemorySize;power=(powercfg /GETACTIVESCHEME)
    seed=$Seed;intervalMs=200;node=(node -v);python=(& $env:AH_PYTHON --version)
    nsh=(nsh -V);go=(go version);powershell=$PSVersionTable.PSVersion.ToString()
    head=(git rev-parse HEAD);started=(Get-Date).ToUniversalTime().ToString('o')
    phase2App=if(Test-Path -LiteralPath "$desk/.nsh/phase2/apps/desktop-nsh/App.tsx"){(Get-FileHash -LiteralPath "$desk/.nsh/phase2/apps/desktop-nsh/App.tsx").Hash}
    files=@(foreach($file in $files){if(Test-Path -LiteralPath $file){
      @{name=(Split-Path $file -Leaf);sha256=(Get-FileHash -LiteralPath $file).Hash}
    }})
  }
  $meta | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$Out/environment.json" -Encoding utf8
  & $env:AH_PYTHON "$PSScriptRoot/driver.py" $Action $Out --engine $Engine --seed $Seed --ui $ui
} finally {Pop-Location}
