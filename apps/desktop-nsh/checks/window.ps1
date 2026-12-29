param([string]$Exe,[string]$Dir,[string]$ProfileName,[int]$Api,[int]$Ts,[int]$Go)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationTypes,UIAutomationClient,System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class WindowProbe {
 [DllImport("user32")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr p);
 [DllImport("user32")] public static extern uint GetDpiForWindow(IntPtr h);
 [DllImport("user32")] public static extern bool GetClientRect(IntPtr h, out RECT rect);
 [DllImport("user32")] public static extern bool GetWindowRect(IntPtr h, out RECT rect);
 [DllImport("user32")] public static extern bool ClientToScreen(IntPtr h, ref POINT pt);
 [DllImport("user32")] public static extern IntPtr WindowFromPoint(POINT pt);
 [DllImport("user32")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
 [DllImport("user32")] public static extern bool GetCursorPos(out POINT pt);
 [DllImport("user32")] public static extern bool SetCursorPos(int x, int y);
 [DllImport("user32")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
 [DllImport("user32")] public static extern bool PostMessage(IntPtr h, int m, IntPtr wp, IntPtr lp);
 [DllImport("user32")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x,int y,int w,int height,int flags);
 public struct POINT {public int x,y;}
 public struct RECT {public int x,y,r,b;}
}
'@
[void][WindowProbe]::SetThreadDpiAwarenessContext(-4)
function Read-HubWindow($h) {
 # 切换终态时 NSH 会替换子树，短暂失效的 UIA 节点只能重新读取，不能重放写操作。
 for($try=0;$try -lt 5;$try++){
   try{return (Get-HubElements $h)}
   catch{
     if($process.HasExited -or $try -eq 4){throw}
     Start-Sleep -Milliseconds 160
   }
 }
}
function Get-HubElements($h) {
 $root=[System.Windows.Automation.AutomationElement]::FromHandle($h)
 $cache=[System.Windows.Automation.CacheRequest]::new()
 foreach($prop in "Name","ControlType","BoundingRectangle","AutomationId","IsEnabled"){
   $cache.Add([System.Windows.Automation.AutomationElement]::($prop+"Property"))
 }
 $scope=$cache.Activate()
 try{$all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)}
 finally{$scope.Dispose()}
 $pt=New-Object WindowProbe+POINT
 [void][WindowProbe]::ClientToScreen($h,[ref]$pt)
 foreach($e in $all){
   $info=$e.Cached
   $b=$info.BoundingRectangle
   if (!$info.ControlType -or $b.IsEmpty){continue}
   [pscustomobject]@{role=$info.ControlType.ProgrammaticName.Replace("ControlType.","");text=$info.Name;id=$info.AutomationId;x=$b.X-$pt.x;y=$b.Y-$pt.y;w=$b.Width;h=$b.Height;enabled=$info.IsEnabled}
 }
}
function Save-HubFrame($h,$path){
 $box=New-Object WindowProbe+RECT
 if(![WindowProbe]::GetClientRect($h,[ref]$box) -or $box.r -ne $pw -or $box.b -ne $ph){
   throw "抓图时客户区尺寸不符 $($box.r)x$($box.b)"
 }
 $bmp=[Drawing.Bitmap]::new($box.r,$box.b,[Drawing.Imaging.PixelFormat]::Format24bppRgb)
 $g=[Drawing.Graphics]::FromImage($bmp)
 $dc=$g.GetHdc()
 try{if(![WindowProbe]::PrintWindow($h,$dc,3)){throw 'PrintWindow 失败'}}
 finally{$g.ReleaseHdc($dc);$g.Dispose()}
 $ms=[IO.MemoryStream]::new()
 $bmp.Save($ms,[Drawing.Imaging.ImageFormat]::Png)
 $bmp.Dispose()
 $data=$ms.ToArray()
 $ms.Dispose()
 [IO.File]::WriteAllBytes($path,$data)
 [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($data))
}

function Find-HubControl([string]$key) {
 $byId=$key.StartsWith('#')
 $property=if($byId){[System.Windows.Automation.AutomationElement]::AutomationIdProperty}else{[System.Windows.Automation.AutomationElement]::NameProperty}
 $cond=[System.Windows.Automation.PropertyCondition]::new($property,$key.TrimStart('#'))
 for($n=0;$n -lt 120;$n++){
   try{
     $e=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$cond)
     if($e -and $e.Current.IsEnabled){return $e}
   }catch{if($process.HasExited -or $n -eq 119){throw}}
   Start-Sleep -Milliseconds 85
 }
 throw "未找到可用控件 $key"
}
function Invoke-HubStep([string]$step) {
 if($step -eq '!replay'){
   $items=@(Read-HubWindow $h)
   if($items.id -contains '批准' -or $items.text -contains '取消巡检' -or $items.text -contains '拒绝'){throw '只读回看存在写操作'}
   $audit=Invoke-RestMethod "$service/_audit" -NoProxy
   if($audit.writes -ne 1 -or $audit.replays -ne 1 -or $audit.dispatches -ne [int]$group.approve -or $audit.approved -ne $group.approve){throw "回放或审批错误 $($audit|ConvertTo-Json -Compress)"}
   $audit|ConvertTo-Json -Depth 4|Set-Content -LiteralPath "$dest/$($group.id)-replay.json" -Encoding utf8
   return
 }
 if($step -eq '!finish'){Invoke-RestMethod "$service/_finish" -Method Post -NoProxy | Out-Null;return}
 if($step -eq '!nav'){if($width -gt 900){return};$step="导航"}
 if($step.StartsWith('wait:')){[void](Find-HubControl $step.Substring(5));return}
 if($step.Contains('=')){
   $id,$val=$step.Split('=',2)
   for($n=0;$n -lt 24;$n++){
     $e=Find-HubControl "#$id"
     $v=$e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
     if($v.Current.Value -eq $val){return}
     if($n -eq 0 -or $n -eq 12){$v.SetValue($val)}
     Start-Sleep -Milliseconds 85
   }
   throw "输入不匹配 $id"
 }
 $hover=$step.StartsWith('hover:')
 $e=Find-HubControl ($step -replace '^hover:','')
 $b=$e.Current.BoundingRectangle
 $pt=New-Object WindowProbe+POINT
 [void][WindowProbe]::ClientToScreen($h,[ref]$pt)
 $x=[int]($b.X+$b.Width/2-$pt.x)
 $y=[int]($b.Y+$b.Height/2-$pt.y)
 if ($b.IsEmpty -or $x -lt 0 -or $y -lt 0 -or $x -ge $pw -or $y -ge $ph){throw "控件不在客户区 $step ($x,$y)"}
 $at=($y -shl 16) -bor $x
 if($hover){
   $pt.x+=$x
   $pt.y+=$y
   $script:raised=[WindowProbe]::SetWindowPos($h,-1,0,0,0,0,19)
   Start-Sleep -Milliseconds 250
   if([WindowProbe]::GetAncestor([WindowProbe]::WindowFromPoint($pt),2) -ne $h){throw '图表被其他窗口遮挡'}
   $script:before=New-Object WindowProbe+POINT
   if(![WindowProbe]::GetCursorPos([ref]$script:before)){throw '鼠标位置未知'}
   $script:over=$pt
   if(![WindowProbe]::SetCursorPos($pt.x,$pt.y)){throw '无法悬停'}
   [void][WindowProbe]::PostMessage($h,512,0,$at)
 }
 else{
   if($e.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button){throw "$step 不是按钮"}
   [void][WindowProbe]::PostMessage($h,513,1,$at)
   [void][WindowProbe]::PostMessage($h,514,0,$at)
   [void][WindowProbe]::PostMessage($h,675,0,0)
 }
 Start-Sleep -Milliseconds 120
}
function Clear-HubHover($items) {
 # 关闭弹窗或切换布局时系统可能重新命中导航、图表等控件。
 # 非悬停场景只向本次 HWND 发送离开事件，保持系统指针原位。
 $top=$items|Where-Object id -eq 'top'|Select-Object -First 1
 if($top){
   $outside=([int]($top.y+$top.h/2) -shl 16) -bor [int]($top.x+$top.w/2)
   [void][WindowProbe]::PostMessage($h,512,0,$outside)
 }
 [void][WindowProbe]::PostMessage($h,675,0,0)
}
function Save-HubScene($case) {
 $file="$dest/$($case.name)"
 $items=@(Read-HubWindow $h)
 for($attempt=0;$attempt -lt 60;$attempt++){
   $labels=$items.text -join '|'
   $missing=@($case.required|Where-Object {!$labels.Contains($_)})
   if(!$script:over -and ($attempt -eq 0 -or $labels -match '温度曲线 · \d+ 小时 · ')){
     Clear-HubHover $items
     $missing+=@('等待非悬停状态稳定')
   }
   if(!$missing.Count){break}
   if($script:over -and $attempt -ge 8){break}
   Start-Sleep -Milliseconds 220
   $items=@(Read-HubWindow $h)
 }
 $items|ConvertTo-Json -Depth 5|Set-Content -Encoding utf8 -LiteralPath "$file.json"
 if($missing.Count){throw "缺少界面状态 $missing"}
 if($case.name -match 'accepted|result|refused' -and ($items.id -contains "批准" -or $items.text -contains '拒绝')){throw '受理后出现可重提按钮'}
 if($case.name -match 'accepted' -and $labels -match '模拟派工完成|已派工|查看报告'){throw '受理时展示了派工结果'}
 if($case.name -eq 'refused' -and $labels -match '模拟派工完成|已派工'){throw '拒绝后展示了派工结果'}
 $prev=''
 for($n=0;$n -lt 15;$n++){
   if($process.HasExited -or $process.MainWindowHandle -ne $h){throw '窗口已失效'}
   $sig=Save-HubFrame $h "$file.partial.png"
   if($sig -eq $prev){
     if($case.areas -contains 'plot'){
       $now=@(Read-HubWindow $h).text -join '|'
       if($script:over -and !$now.Contains($case.required[-1])){throw '悬停提示在稳定截图前消失'}
       if(!$script:over -and $now -match '温度曲线 · \d+ 小时 · '){
         Clear-HubHover $items
         $prev=''
         Start-Sleep -Milliseconds 100
         continue
       }
     }
     Move-Item -LiteralPath "$file.partial.png" -Destination "$file.png"
     return
   }
   $prev=$sig
   Start-Sleep -Milliseconds 95
 }
 throw "未得到连续两帧稳定图 $file"
}
function Start-HubCase($group){
 $width=$group.width
 $height=$group.height
 $dest="$Dir/$width"
 New-Item -ItemType Directory -Path $dest -Force|Out-Null
 Invoke-RestMethod "$service/_begin" -Method Post -NoProxy|Out-Null
 $p=[Diagnostics.ProcessStartInfo]::new($Exe)
 $p.UseShellExecute=$false
 $p.WorkingDirectory=Split-Path -LiteralPath $Exe
 $base="$Dir/local/"+[guid]::NewGuid().ToString("N")
 $p.Environment.Clear()
 foreach($name in 'SystemRoot','WINDIR','TEMP','TMP','PATH','USERPROFILE'){ $p.Environment[$name]=[Environment]::GetEnvironmentVariable($name) }
 $p.Environment['LOCALAPPDATA']="$base/local"
 $p.Environment['APPDATA']="$base/roaming"
 $p.Environment['AH_PROFILE']=$ProfileName
 $p.Environment['AH_API_PORT']="$Api"
 $p.Environment['AH_TS_PORT']="$Ts"
 $p.Environment['AH_GO_PORT']="$Go"
 $p.Environment['NO_PROXY']='127.0.0.1'
 $process=[Diagnostics.Process]::Start($p)
 try{
   for($n=0;$n -lt 160 -and $process.MainWindowHandle -eq 0;$n++){Start-Sleep -Milliseconds 100;$process.Refresh()}
   $h=$process.MainWindowHandle
   if(!$h.ToInt64() -or $process.Path -ne $Exe -or $process.MainWindowTitle -notlike '*巡检工作台*'){throw '未找到本次打包应用的工作台'}
   $dpi=[WindowProbe]::GetDpiForWindow($h)
   $pw=[math]::Round($width*$dpi/96)
   $ph=[math]::Round($height*$dpi/96)
   $box=New-Object WindowProbe+RECT
   $window=New-Object WindowProbe+RECT
   for($i=0;$i -lt 5;$i++){
     [void][WindowProbe]::GetClientRect($h,[ref]$box)
     if($box.r -eq $pw -and $box.b -eq $ph){break}
     [void][WindowProbe]::GetWindowRect($h,[ref]$window)
     [void][WindowProbe]::SetWindowPos($h,0,0,0,($pw+$window.r-$window.x-$box.r),($ph+$window.b-$window.y-$box.b),22)
     Start-Sleep -Milliseconds 250
   }
   if($box.r -ne $pw -or $box.b -ne $ph){throw "客户区尺寸错误 $($box.r)x$($box.b)"}
   $root=[System.Windows.Automation.AutomationElement]::FromHandle($h)
   if($root.Current.ProcessId -ne $process.Id){throw '窗口进程不符'}
   @{pid=$process.Id;hwnd=$h.ToInt64();path=$process.Path;dpi=$dpi;w=$pw;h=$ph;group=$group.id;clientOnly=$true}|ConvertTo-Json -Compress|Add-Content -Encoding utf8 -LiteralPath "$Dir/windows.jsonl"
   foreach($step in $group.setup){Invoke-HubStep $step}
   foreach($case in $group.cases){
      Write-Output "$width $($case.name)"
      $hover=$case.steps | Where-Object {$_ -like 'hover:*'}
      foreach($step in $case.steps){if($step -ne $hover){Invoke-HubStep $step}}
      # 只重试瞬时悬停。点击、审批、下单等动作不重放。
      for($attempt=1;$attempt -le 3;$attempt++){
       $script:over=$null
       $script:raised=$false
       try {
         if($hover){Invoke-HubStep $hover}
         Save-HubScene $case
         break
       } catch {
         if(!$hover -or $attempt -eq 3 -or $process.HasExited){throw}
         Write-Output "悬停第 $attempt 次样本无效，重新定位图表。$($_.Exception.Message)"
       } finally {
         if($script:over){
           $at=New-Object WindowProbe+POINT
           if([WindowProbe]::GetCursorPos([ref]$at) -and $at.Equals($script:over)){
             [void][WindowProbe]::SetCursorPos($script:before.x,$script:before.y)
           }
         }
         if($script:raised -and !$process.HasExited){[void][WindowProbe]::SetWindowPos($h,-2,0,0,0,0,19)}
       }
      }
   }
   foreach($step in $group.after){Invoke-HubStep $step}
   Start-Sleep -Milliseconds 250
   $audit=Invoke-RestMethod "$service/_audit" -NoProxy
   if($audit.writes -ne 1 -or $audit.replays -ne 1){throw '回看后出现额外审批或重放'}
   if($group.approve -and (@($audit.calls -eq '/api/orders/1/notify').Count -ne 2 -or @($audit.calls -eq '/api/tasks/care/confirm').Count -ne 1)){throw '支付、重放或归档次数不符'}
   $audit|ConvertTo-Json -Depth 4|Set-Content -LiteralPath "$dest/$($group.id)-audit.json" -Encoding utf8
 }catch{
   Invoke-RestMethod "$service/_audit" -NoProxy |ConvertTo-Json -Depth 4|Set-Content -LiteralPath "$dest/$($group.id)-partial.json" -Encoding utf8
   if($h -and !$process.HasExited -and $process.MainWindowHandle -eq $h){
    try{
     @(Read-HubWindow $h)|ConvertTo-Json -Depth 4|Set-Content -LiteralPath "$dest/$($group.id)-error.json" -Encoding utf8
     [void](Save-HubFrame $h "$dest/$($group.id)-error.png")
    }catch{Write-Warning "未能保留错误帧 $($_.Exception.Message)"}
   }
   throw
 }finally{
   if(!$process.HasExited){[void]$process.CloseMainWindow();if(!$process.WaitForExit(1600)){$process.Kill($true);$process.WaitForExit()}}
 }
}
$service="http://127.0.0.1:$Api"
$failed=$false
foreach($group in Get-Content -LiteralPath "$Dir/plan.json" -Raw -Encoding utf8|ConvertFrom-Json){
 try{Start-HubCase $group}catch{Write-Output "$($_.Exception.Message) $($_.ScriptStackTrace)";$failed=$true}
}
if($failed){exit 1}
