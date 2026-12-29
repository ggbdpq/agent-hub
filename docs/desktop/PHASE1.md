# 阶段 1 · Windows 巡检工作台

基于 main 的 793d1ff4415645fbc9e61045dfbaa10368eec99a，开始时工作区干净。系统为 Windows 10 x64 19045，PowerShell 7，pnpm 12.6.0。默认 Node 26.12.1，验证改用已安装的 24.24.0。NSH 0.11.1（9b9260c），TypeScript 7.0.2。系统与仓库 Python 为 3.14.7，另建用户目录 Python 3.12.14 环境。未更改全局 PATH。

## 独立启动

从仓库根目录运行，先将 [NSH 0.11.1](https://github.com/longbridge/nsh/releases/tag/v0.11.1) 的 bin 放到当前会话 PATH，保留配套 runtime。源码依赖原仓库 pnpm 工作区。打包版由 PowerShell 注入程序目录和演示数据目录，完整解压后从 apps/desktop-nsh/desktop.ps1 启动。外置 Node 24.21+ 的 24.x 用于 TS 花语，外置 Python 3.12 和 apps/api/pyproject.toml 中的依赖用于巡检、任务和订单。

```powershell
$env:AH_PYTHON="$env:LOCALAPPDATA/AgentHub/python312/Scripts/python.exe"
# 仅首次新建环境时执行下面两行
python3.12 -m venv "$env:LOCALAPPDATA/AgentHub/python312"
& $env:AH_PYTHON -m pip install './apps/api[dev]'
pwsh -File apps/desktop-nsh/desktop.ps1 run
pwsh -File apps/desktop-nsh/desktop.ps1 check
pwsh -File apps/desktop-nsh/desktop.ps1 smoke
pwsh -File apps/desktop-nsh/desktop.ps1 package
```

启动器使用 127.0.0.1，Python 默认 8808，花语 TS 默认 8809。只附接带离线版本标识的服务，未知端口不接管。用 -Profile review -ApiPort 18808 -TsPort 18809 分开测试数据。每个 profile 使用独立的 runs.sqlite、checkpoints.sqlite、snapshots 和恢复键。使用同一参数重开恢复。窗口关闭回收自有进程。退出前完成订单，花语记忆与下单幂等均限服务进程。最近完成只在本窗口有效。

按 Ctrl+1 看巡检，Ctrl+2 进花语。默认 SITE-A 的三个设备包含高危目标。批准或拒绝都要再次确认。HEAD 成功仅说明已受理，决定看同单事件，派工看相同执行次数内配对的工具结果。回退时等巡检进入终态，关桌面后在根目录运行 pnpm demo 使用原 Web，两个入口的数据相互独立。

## 验收记录

- 既有基线通过 shared 23、web 18、agent 44。pnpm test:api 在原 .venv 收集时报缺 langchain_core，启动时报缺 langgraph。独立环境在 apps/api 下设置 $env:PYTHONPATH=$PWD.Path 后执行 & $env:AH_PYTHON -m pytest -q tests 得到 377 通过、1 跳过。缺 PYTHONPATH 时子进程找不到 app。
- 原 pnpm test:e2e 与 pnpm test:e2e:restart 都在 Windows 的 webServer 启动命令遇到 rm 不可用，尚未进入断言。未改原测试。
- 新增 Node 状态测试 5 项通过，nsh check 通过，nsh test 的导航、中文组合输入、Storage、签名共 2 项通过。无头结果与实窗分开记录。
- 真实本地进程已验证两轮花语、引用一致性、同键下单、重复通知、养护取消与重启恢复后归档。首次重复巡检复现既有离线队列耗尽，见 [集成请求](../integration-requests/main.md)。桌面入口改用 create_app 的模型注入点，根据本次请求和实际检索结果选择脚本步骤，复用原检查、审批与账本。测试专用延迟使运行中重启可复现。
- [脱敏进程记录](smoke.jsonl) 对应三个场景。审批前重启、提交后再重启，回执 200、反向提交 409、同一任务接管后每目标执行一次。运行中重启后拒绝，或审批超时后迟到批准，两种情形均无派工。每次均核对每台设备的报告引用、工单及只读账本。离线只验证流程，不代表模型效果。
- 错峰后 pnpm build 通过。Windows 兼容入口用 Playwright 需要的 Chromium headless shell 1243 复跑，原断言常规组 10 项、进程重启组 2 项通过。原命令环境问题仍在。测试与包的具体范围见[阶段 3](PHASE3.md)。
