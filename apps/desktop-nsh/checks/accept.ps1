#requires -Version 7
param(
  [string]$Html="$env:USERPROFILE\Downloads\agent-hub-preview.html",
  [string]$Out,
  [string]$Package,
  [switch]$WaitForIdle
)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
$desk=Split-Path -LiteralPath $PSScriptRoot
$root=(Resolve-Path -LiteralPath "$desk/../..").Path
if(!$Out){$Out="$desk/.nsh/visual-"+[guid]::NewGuid()}
$Out=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
if($Package){$Package=(Resolve-Path -LiteralPath $Package).Path}
if(!(Test-Path -LiteralPath $Html) -and !$PSBoundParameters.ContainsKey('Html')){
  $found=@(Get-ChildItem -LiteralPath $root -Filter agent-hub-preview.html -File -Recurse)
  if($found.Count -ne 1){throw "未定位唯一原型。请用 -Html 指定。候选 $($found.FullName -join ', ')"}
  $Html=$found[0].FullName
}
$Html=(Resolve-Path -LiteralPath $Html).Path
$source=(Get-FileHash -LiteralPath $Html).Hash
$runtime="$env:USERPROFILE/.cache/codex-runtimes/codex-primary-runtime/dependencies"
if(Test-Path -LiteralPath "$runtime/node/bin/node.exe"){$env:PATH="$runtime/node/bin;$env:PATH"}
if(!(Get-Command nsh -ErrorAction SilentlyContinue)){$env:PATH="$env:TEMP\tcode-nsh-0111\cli\nsh\bin;$env:PATH"}
$py=$env:AH_VISUAL_PYTHON
if(!$py){$py=if(Test-Path -LiteralPath "$runtime/python/python.exe"){"$runtime/python/python.exe"}else{"python"}}
if(!$env:AH_CHROMIUM){
  $chrome="$env:LOCALAPPDATA/ms-playwright/chromium-1234/chrome-win64/chrome.exe"
  if(Test-Path -LiteralPath $chrome){$env:AH_CHROMIUM=$chrome}
}
$env:PYTHONUTF8='1'
$env:AGENT_HUB_LLM='scripted'
$env:OPENAI_API_KEY=''
$env:NO_PROXY='127.0.0.1,localhost'
$env:GOMAXPROCS='2'
$env:RAYON_NUM_THREADS='2'
$started=(Get-Process -Id $PID).StartTime
function Wait-HubTestSlot {
  while($true){
    $busy=Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='pwsh.exe' OR Name='python.exe'"|Where-Object {
      $_.ProcessId -ne $PID -and
      # 本仓库 run.ps1 也会等待 accept.ps1。仅为已启动的包装脚本预留启动时间，
      # 否则同时启动时双方会永久互等。实际采样驱动不受此时限约束。
      ($_.CommandLine -match 'bench[/\\]run\.mjs|[ /\\]bench\.ps1\b|[ /\\]benchmark\.py\b|desktop-nsh[/\\]bench[/\\]driver\.py' -or
       ($_.CommandLine -match 'bench[/\\]run\.ps1\b' -and $_.CreationDate -le $started -and
        ((Get-Date) - $started).TotalSeconds -lt 60))
    }
    if(!$busy){return}
    if(!$WaitForIdle){throw '另有压测在运行，未完成验证。加 -WaitForIdle 自动等待。'}
    Start-Sleep -Seconds 60
  }
}
function Get-HubFingerprint {
  $parts=foreach($name in 'AgentHub.exe','nsh/bundle.nshc','nsh/app.json','nsh/capabilities.json','api.py','flora.mjs','agent-go.exe'){
    (Get-FileHash -LiteralPath "$bin/$name").Hash
  }
  return ($parts -join '-')
}
Wait-HubTestSlot
New-Item -Path $Out -ItemType Directory -Force |Out-Null
Write-Output "验收目录 $Out"
Push-Location -LiteralPath $root
try{
 if((git remote get-url origin) -notmatch 'ggbdpq/agent-hub(\.git)?$' -or !(Test-Path -LiteralPath "$desk/App.tsx")){throw "工作区不匹配"}
 & $py -c "import PIL,numpy;print(PIL.__version__,numpy.__version__)"
 if($LASTEXITCODE){throw "验收 Python 需要 Pillow 与 NumPy，请通过 AH_VISUAL_PYTHON 指向已有测试环境"}
 $tag=Get-Date -Format yyyyMMdd-HHmmss
 $env:AH_TEST_DAY=[datetime]::UtcNow.ToString('yyyy-MM-dd')
 $info=[ordered]@{html=$Html;sha256=$source;head=(git rev-parse HEAD);branch=(git branch --show-current);changes=@(git status --porcelain -uall);node=(node -v);nsh=(nsh --version);python=(& $py --version);ps=$PSVersionTable.PSVersion.ToString()}
 $info.testDay=$env:AH_TEST_DAY
 $info|ConvertTo-Json -Depth 4|Set-Content -Encoding utf8 -LiteralPath "$Out/baseline-$tag.json"
 if(!$Package){
  $prior=$env:PATH
  try{
   # TSX 使用随 CLI 分发的宿主，避免测试时在同一台机器重新编译 Rust。
   $env:PATH=(($env:PATH -split ';')|Where-Object {$_ -notmatch '\.cargo[\\/]bin'}) -join ';'
   $Package=Join-Path $Out ("b"+[guid]::NewGuid().ToString('N').Substring(0,7))
   pwsh -NoProfile -File "$desk/desktop.ps1" package -Out $Package
   if($LASTEXITCODE){throw "打包失败"}
  }finally{$env:PATH=$prior}
 }
 $bin=(Resolve-Path -LiteralPath "$Package/AgentHub/apps/desktop-nsh").Path
 $build=Get-HubFingerprint
 $fail=$false
 $dpis=@()
 foreach($pass in 1,2){
   Wait-HubTestSlot
   $dir="$Out/$tag-$pass"
   if(Test-Path -LiteralPath $dir){throw "验收目录已存在"}
   if($source -ne (Get-FileHash -LiteralPath $Html).Hash -or $build -ne (Get-HubFingerprint)){throw '原型或构建发生变化'}
   node "$PSScriptRoot/window.mjs" "$bin/AgentHub.exe" $dir
   if($LASTEXITCODE){$fail=$true}
   Set-Content -LiteralPath "$dir/build.txt" -Value $build -Encoding utf8
   if(!(Test-Path -LiteralPath "$dir/windows.jsonl")){throw "未验证有效 Windows 窗口"}
   $screens=Get-Content -LiteralPath "$dir/windows.jsonl" -Encoding utf8|ConvertFrom-Json
   $dpis+=@($screens.dpi)
   foreach($dpi in ($screens.dpi|Sort-Object -Unique)){
      node "$PSScriptRoot/reference.mjs" $Html $Out $dpi
      if($LASTEXITCODE){$fail=$true}
   }
   & $py "$PSScriptRoot/diff.py" $dir
   if($LASTEXITCODE){$fail=$true}
 }
 if($source -ne (Get-FileHash -LiteralPath $Html).Hash -or $build -ne (Get-HubFingerprint)){throw '原型或构建发生变化'}
 Wait-HubTestSlot
 pwsh -NoProfile -File "$desk/desktop.ps1" check *> "$Out/check-$tag.log"
 if($LASTEXITCODE){Write-Warning "离线检查失败，见 check-$tag.log";$fail=$true}
 if(!$env:AH_PYTHON -and (Test-Path -LiteralPath "$env:LOCALAPPDATA/AgentHub/python312/Scripts/python.exe")){
   $env:AH_PYTHON="$env:LOCALAPPDATA/AgentHub/python312/Scripts/python.exe"
 }
 node "$PSScriptRoot/smoke.mjs" $bin *> "$Out/smoke-$tag.log"
 if($LASTEXITCODE){Write-Warning "打包服务检查失败，见 smoke-$tag.log";$fail=$true}
 if(120 -notin $dpis){Write-Warning "Windows 125% 未完成验证，未调整显示设置";$fail=$true}
 if(96 -notin $dpis){Write-Warning "Windows 100% 未完成验证";$fail=$true}
 if($fail){exit 1}
}finally{Pop-Location}
