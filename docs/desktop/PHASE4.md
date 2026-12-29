# Windows 原生工作台验收与回退

2026-12-29 在 Windows、NSH 0.11.1、Node 24.24 和 Python 3.12 上验证。巡检、花语、养护、沙箱支付、报告导出及便携包启动通过。离线脚本仅验证流程，不代表模型效果。没有访问实机设备或执行实际支付。

## 启动与回退

在仓库根目录用 PowerShell 7 执行。下列路径指向本机验收目录，产物不在 Git 中。使用本机已有的 Python 环境和 Node 24。其他电脑需按 [阶段 1](PHASE1.md) 准备运行环境，便携包内含 Go 服务。

```powershell
$review = 'apps/desktop-nsh/.nsh/ui-review'
$env:PATH = "$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin;$env:PATH"
$env:AH_PYTHON = "$env:LOCALAPPDATA\AgentHub\python312\Scripts\python.exe"
pwsh -NoProfile -File "$review/workbench/AgentHub/apps/desktop-nsh/desktop.ps1" run -Profile workbench -ApiPort 18808 -TsPort 18809 -GoPort 18810
```

新目录先显示新建巡检。用默认的 SITE-A 发起，打开 INV-005 的遥测和规程，确认站点、设备与动作后批准或拒绝。收到决定后在报告核对派工和草拟工单。当前终态报告可导出 JSON 到 `%LOCALAPPDATA%\AgentHub\profiles\workbench\reports`。历史回放只读。最近巡检、追问和滚动位置保留在本窗口。重开会恢复在途巡检或尚未核实的创建请求。花语切换引擎会开始新对话，分开保留草稿。

回退前关闭新版，等上一条命令返回。以下命令使用变更前的原生界面和 Python 启动器、修正了退出等待的 PowerShell 脚本。两版共用同一演示目录，避免同时运行。无需覆盖源码或删除数据。

```powershell
pwsh -NoProfile -File "$review/rollback/AgentHub/apps/desktop-nsh/desktop.ps1" run -Profile workbench -ApiPort 18808 -TsPort 18809 -GoPort 18810
```

新版与回退包分别位于 `workbench/AgentHub-portable.zip` 和 `rollback/AgentHub-portable.zip`。解压后从各自的 `apps/desktop-nsh/desktop.ps1` 启动。两个包都经 `bench/portable.py` 解压到独立中文路径，验证窗口、Python、TS、Go 和关闭后无残留进程。使用 CLI 预编译的 Windows 运行时。CLI 在重打包时偶发 Windows 图标资源写入拒绝，交付包复用同版本已成功打包的宿主，核对最新应用字节码后重新压缩并验证。未安装 Inno Setup，未生成安装向导。

## 实窗与数据

在 `$review` 打开 `compare.html`，选状态并拖动透明度滑块。离线对照包含两档尺寸各 15 组、共 255 个控件矩形。浏览器记录计算样式，NSH 测试窗口记录原生逻辑边界，`bounds.csv` 列出左、上、右、下四边的差值。阈值是 4 个逻辑像素。数值只衡量所列控件的边界，不衡量字体渲染、图标或所有内容像素。

| 客户区 | 侧栏 | 顶栏 | 右栏 | 图表宽 | 待审批最大偏差 | 全部状态最大偏差 |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| 1366 × 900 | 225 | 55 | 282 | 766 | 0.56 | 1.97 |
| 1102 × 812 | 207 | 55 | 按需展开 | 776 | 1.02 | 1.97 |

两档均核对待审批、收放详情、1 小时悬停、遥测、规程、轨迹、明暗确认、深色主屏和证据、已受理、派工结果、报告、花语推荐与依据。另测 6 小时与 24 小时切换、800 × 720 抽屉和 NSH 的 1.25 倍 UI 缩放。HTML 的三个时段各有一套独立数据，原生图按一条时间序列截取，6 与 24 小时不计入同数据对照。原型中的额外历史条目和订单计数不会写入正式界面。

江北站的 A-03 读数来自 `checks/scene.mjs`，仅供验收。实际服务用随包的巡检数据，默认站点返回 3 台设备，INV-005 有 24 条小时采样。缺采样保留断点，未判读不归入正常。巡检追问依据已收到的任务数据回答，文字不会派工。花语预算追问由当前脚本服务处理。核对真实服务的图片见 `live4/screenshots` 和 `live3/screenshots`。

以上记录来自阶段 4 的测试宿主。对最终便携包做逐像素验收时，按[打包实窗验收](WINDOWS-UI.md)复跑，单独检查显示缩放、交互回执和误差。

## 变更与验证

起点是 `main` 上的 `793d1ff4415645fbc9e61045dfbaa10368eec99a`。开始时没有已跟踪文件差异，`apps/agent-go`、`apps/desktop-nsh`、ADR 0013 至 0015 和 `docs/desktop` 已存在且未跟踪。完整清单在本机 `before.txt`。没有提交、推送或发布。原 Web 入口、共享契约、生成数据与服务核心保持原样。

| 文件范围 | 改动 |
| --- | --- |
| `apps/desktop-nsh/App.tsx`、`ui.tsx`、`Chart.tsx` | 工作台、主题、原生图标和花束、图表与交互 |
| 同目录 `inspection.ts`、`service.ts`、`state.ts`、`api.py` | 证据、回执和执行记录、报告导出。见 [ADR-0016](../adr/0016-desktop-evidence.md) |
| 同目录 `desktop.ps1`、`.gitignore` | 等待 GUI 正常退出，排除本机编译缓存 |
| 同目录 `App.test.tsx`、`checks/state.test.mjs`、`checks/smoke.mjs`、`checks/preview.case`、`bench/window.case` | 续读与输入、状态、隔离服务、原型与实窗流程 |

在上述 PowerShell 环境中复验。源码检查需安装 NSH 并将其置于 PATH。本机 NSH 和 Playwright 缓存分别在 `$env:TEMP\tcode-nsh-0111\cli\nsh\bin` 和 `$review/browser`。

```powershell
$env:PATH = "$env:TEMP\tcode-nsh-0111\cli\nsh\bin;$env:PATH"
$env:PLAYWRIGHT_BROWSERS_PATH = (Resolve-Path -LiteralPath "$review/browser").Path
pwsh -NoProfile -File apps/desktop-nsh/desktop.ps1 check
pwsh -NoProfile -File apps/desktop-nsh/desktop.ps1 smoke
node apps/desktop-nsh/checks/web.mjs
node apps/desktop-nsh/checks/web.mjs --restart
& $env:AH_PYTHON apps/desktop-nsh/bench/portable.py "$review/workbench/AgentHub-portable.zip"
& $env:AH_PYTHON apps/desktop-nsh/bench/portable.py "$review/rollback/AgentHub-portable.zip"
```

- NSH 类型检查、9 项状态测试、11 项交互测试、6 项 Windows 原型测试通过。测试覆盖缺帧续读、重复帧、冲突或丢回包后只查原回执、只读回放、输入法组合事件和 Shift+Enter。
- 本地 HTTP 测试覆盖审批前后重启、双提交、断流和导出。批准只执行一次模拟派工，拒绝与超时各为零。养护取消、重启恢复与归档通过，下单重试和重复回调未重复入账。TS、Go 各完成一次实窗流程，各切换 6 次，巡检服务进程不变。
- `pnpm build` 首轮在转换阶段中止，限制并发后通过。共享、Web、Agent 分别通过 23、18、44 项。Windows 兼容入口沿用原 Web 测试，常规 10 项、重启 2 项通过。Go 测试、vet 和双端黑盒契约通过。
- 原 `pnpm test:api` 因项目 `.venv` 缺少 `langchain_core` 失败，未更改该目录。在 `apps/api` 用已有的独立 Python 3.12 执行 `python -m pytest -q tests`，377 项通过，1 项因未装可选的 `jieba` 跳过。
- 未完成验证包括 Windows 系统 DPI 125%、人工中文输入法选词、其他电脑的全新环境及长时间性能对照。保留原有的 TS 默认值。
