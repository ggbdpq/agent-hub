# 阶段 3 · 原生工作台验收与默认引擎选择

新装保留 TypeScript。用户偏好优先。只要任一必需能力、稳定性或样本条件未满足，就不能依据局部耗时改变默认值。离线演示仅验证流程和本机性能，不代表模型效果。

基于 main 的 793d1ff。前两阶段的桌面端、Go 服务、ADR-0013 和 0014 及验收记录尚未提交。工作台前两版界面快照在本机 apps/desktop-nsh/.nsh/phase1 和 phase2，包输出均用新目录。切换引擎不会迁移进程内的花语历史。原 Web 与 Python 契约保持不变。

## 操作复验

| 任务 | 本轮变更与核对方式 |
| --- | --- |
| 找最高风险 | 从按报告顺序展示改为高危优先。按设备名打开依据，核对规程段落、来源事件与测量值。分别显示请求设备结论数和计划覆盖率。缺结论看排除、检查失败或暂无结论。时间线按接管次数分段，默认折叠工具，使用可见行列表。 |
| 审批与恢复 | 先看对象、影响、工单。批准和拒绝均需确认。受理以回执为准，决定看同单 resolved，执行看调用和成功结果。回看禁用写操作。创建丢回包时重开显示原表单并复用原键。 |
| 追问与支付 | 发送、查看引用、沙箱下单、重复通知、返回追问。保留滚动位置和同端草稿。输入法选词不发送，停止后忽略迟到帧。应用重连发现服务换代时保留草稿并提示新对话。 |

已用 TS 与本地 Python 对两个版本各做一次无头功能走查，均为 21 次按键或点击，不含输入文本。每次 2 轮问答、1 张工单、1 次获批模拟派工，未观察到重复扣款。测试脚本核对前后 Python 进程、巡检编号、回执、工具调用与账本。只读回看另有网络写次数断言。无头走查不能据此比较体验快慢、人工误触率或判定 Windows 实窗通过。

[无头样本](headless/samples.jsonl) · [事件](headless/events.jsonl) · [本地模型请求次数和到帧时间](headless/model.jsonl) · [汇总](headless/summary.csv) · [图表](headless/chart.svg) · [缺证据时的判定](headless/decision.json) · [采集环境](headless/environment.json)

[重启与审批记录](smoke.jsonl) 由真实 HTTP 请求和独立运行库产生。recoveryMs 从终止自有服务到重启后可以读取原巡检详情，未计入等待租约到期的时间。另测超时，测试进程将等待期缩短至 2 秒，落下拒绝回执，迟到批准返回 409，派工为零。

## 复验命令

在仓库根目录用 PowerShell 7，先准备[运行环境](PHASE1.md)与[花语构建工具](PHASE2.md)。新版目录、端口和运行库全部独立。指定 -Out 时使用全新目录，重算使用已有目录。重任务用 -WaitForIdle 等待其他项目释放机器。

```powershell
$bench='apps/desktop-nsh/bench/run.ps1'
$env:AH_PYTHON="$env:LOCALAPPDATA/AgentHub/python312/Scripts/python.exe"
$env:PLAYWRIGHT_BROWSERS_PATH=(Resolve-Path -LiteralPath 'apps/desktop-nsh/.nsh/ui-review/browser').Path
pwsh -File $bench headless -Engine ts
& $env:AH_PYTHON apps/desktop-nsh/bench/test_analyze.py
pwsh -File $bench analyze -Out docs/desktop/headless
pwsh -File $bench build -WaitForIdle
pwsh -File $bench verify -WaitForIdle
pwsh -File $bench service -Engine go -WaitForIdle
pwsh -File $bench window -Engine ts -WaitForIdle
pwsh -File $bench startup -WaitForIdle
pwsh -File $bench workflow -Engine ts -WaitForIdle
pwsh -File $bench history -Engine go -WaitForIdle
pwsh -File $bench matrix -WaitForIdle
pwsh -File $bench stability -WaitForIdle
$out=Join-Path $PWD ('apps/desktop-nsh/.nsh/full-'+[guid]::NewGuid())
$f='apps/desktop-nsh/.nsh/frozen'
$s='apps/desktop-nsh/.nsh/phase3/apps/desktop-nsh'
pwsh -File $bench full -Out $out -Seed 793 -WaitForIdle -Snapshot $s -Portable "$f/phase3b"
pwsh -File $bench analyze -Out $out
```

verify 依次运行打包、Go、黑盒契约、NSH、独立测试、重启、移机、Web 构建和仓库测试。Windows 兼容入口为 node apps/desktop-nsh/checks/web.mjs 和追加 --restart 的命令。它们将原 spec 原样复制到临时目录，自选端口和 Python 环境，常规组使用桌面脚本模型，重启组沿用原进程编排。与原 pnpm 命令的基线分列。上面的浏览器路径使用本机独立缓存。其他机器可用 pnpm exec playwright install chromium --only-shell 准备相应版本。

错峰期间工作区另有阶段 4 的 UI 改动。单独保留了 0.3.0 源码和包，已将 8 个入口、状态和配置文件与变更前副本比对，只有嵌套层级引起的相对路径差异。阶段 3 的结果不外推至阶段 4。上面的 -Snapshot 和 -Portable 必须配套使用。去掉这两个参数使用当前源码，重新构建、生成单独一批数据。

## Windows 实窗发现与修正

0.3.0 原生窗口进入花语后，横向布局下垂直居中的容器没有可用高度。控件树已有推荐，实际窗口看不到消息，点击依据超时，两端均能复现。三版在各自副本中明确容器高度，新增消息区高度、卡片未被裁剪、审批时不显示排队中的断言。1366×768 的原生窗口复测消息区为 860×436。另修正了待审批标题并隐藏摘要里的临时审批编号。原始包都保留，修正后的窗口版本为 0.1.1、0.2.1、0.3.1。

| 本机目录 | 实窗功能复验 | 解压启动 |
| --- | --- | --- |
| frozen/phase1b | TS 2 轮对话、下单及巡检共 21 次操作 | Python、TS，关闭后残留 0 |
| frozen/phase2b | TS 起步，审批时并发追问、来回 3 次，共 36 次操作 | Python、TS、Go，关闭后残留 0 |
| frozen/phase3b | Go 起步，审批时并发追问、来回 3 次，共 36 次操作 | Python、TS、Go，关闭后残留 0 |

上表的目录都在 apps/desktop-nsh/.nsh 下。三版均在同一原生窗口验证了审批、逐目标派工一次、工单一次、回看、同一订单重复通知未重复入账。以上次数是自动化路径计数，不能据此认定人工操作时间改善。独立程序在同机新中文路径解压 [三个包并复核 SHA-256](verification/packages.jsonl)。phase-replay.zip 在 frozen 下，包含针对基线的三个界面快照。还原时在新的基线副本中保持压缩包相对路径，配合本次源码和依赖。调用 desktop.ps1 package -Ui phase3 可重新打包。使用实际包时请完整解压 AgentHub-portable.zip，再从其中的 apps/desktop-nsh/desktop.ps1 run 启动。

- [修改前报告](verification/verify2-report.png)与[修改后报告](verification/verify3-report.png)展示同一组设备。原始结论顺序中 INV-005 排第二，新版将它提到第一位并显示证据所属设备。两图用于核对内容与布局。
- [审批前](verification/verify2-approval.png)与[新版审批](verification/verify3-approval.png)保留危险操作确认。[旧版引用](verification/verify2-evidence.png)和[新版引用](verification/verify3-evidence.png)均使用离线资料。
- [功能实窗原始记录](verification/native-checks.jsonl)保留旧版控件不可见和停止测试的失败尝试。停止测试中曾出现回复已完成后才匹配停止按钮，以及模拟组合键未触发发送。调整为在同一个操作队列中依次发送、停止，检查已停止提示，再执行新线程十轮追问与滚动。Go 两次、TS 一次通过。stop 包含按键派发到反馈的延迟。快捷键自动化未完成验证。

## 数据口径与选择

- full 固定版本、输入与脚本延迟。服务组先跑，两批各 5 对预热、30 对正式。随后区分全新数据和同一已完成巡检数据的副本。矩阵固定 TS，对照两版界面、两种分辨率、两种主题与 1、1.25、1.5 倍 UI 缩放。UI 缩放为代理，系统 DPI 另验。长稳每端至少 7200 秒、500 轮，每十轮换线程，容量 8，合计切换 100 次。最终实窗两批各 5 对预热、100 对正式，随机均衡 AB/BA。单项命令仅供排障。
- environment.json 含环境和哈希，samples.jsonl 含每次独立启动的样本及失败，events.jsonl 保留单调时钟及每轮时长，resources.jsonl 按 200 ms 记录进程树资源，model.jsonl 记录受控模型请求量。保留异常值。仅发布脱敏数据，原始运行库和个人路径不随包交付。
- 时间单位毫秒。服务起点为创建进程，终点为健康检查成功。窗口计时包括 NSH release 测试宿主启动，首帧和可操作性按原生控件可匹配及可用状态估算，首字按正文匹配，未把 thought 计入。两端时钟用同一事件的差值检查漂移。绘制和模型内部等待无法单独观测的部分不拆分。巡检耗时单列。
- 内存单位字节。私有内存取同一时刻进程树总量，角色峰值不能直接相加。CPU 时间为活动段的进程增量，百分比除以逻辑处理器数。排除驱动和假模型。长稳另记每分钟私有内存斜率、进程残留和失败。
- 重算只用最终实窗 decision 组。门槛见 [ADR-0015](../adr/0015-desktop-default.md)。预热与空闲时间必须能从样本核查。evidence.json 为单独核验的前置证据，字段见 bench/analyze.py 的 gates，seconds 与 rounds 按 TS、Go 顺序填写，switches 为总数，warmups 为每端每批次数，severe 列出严重问题端。缺失即保留 TS。使用固定种子对有效配对重采样 2000 次。主指标及回归指标的统计值、最大值、失败率和区间见 decision.json，离线重算不修改偏好。
- 恢复 TS 时先停止生成，在花语页选 TypeScript 并确认。回退到旧包时保留同一 profile 与原数据目录，关闭新版后再启动旧版。禁止两个 Python 实例同时访问同一目录。

## 快速验收通过，完整采样已停止

按用户最新要求改用快速验收。第三阶段固定版实测 10.66 秒，退出码 0。数据同步校验、gofmt、Go 测试、5 项决策测试、6 项状态测试、NSH 类型检查和 11 项无头交互测试全部通过。复验时在准备好工具链的仓库根目录执行下面的命令。去掉 -Snapshot 可检查当前工作区的桌面版本。

```powershell
pwsh -NoProfile -File apps/desktop-nsh/bench/run.ps1 quick -Snapshot apps/desktop-nsh/.nsh/phase3/apps/desktop-nsh
```

此前已分别通过构建、两端[黑盒测试](verification/models.jsonl)、[真实服务重启与超时](verification/restart.jsonl)、Windows 原生主流程、便携包解压启动和 Web 兼容入口的 10 项常规、2 项重启测试。仓库原始脚本与独立环境差异见[阶段 1](PHASE1.md)。重测结果只覆盖上述固定版本。

长任务结束在独立服务预热期，已确认本次采样进程退出。未完成验证包括两批正式配对、双端各两小时和 500 轮长稳、100 次连续切换、全尺寸与系统 DPI 组合、人工输入法和快捷键，以及需要 CGO 的 Go 竞争检测。没有可用于更改默认值的实窗统计结论，保留 TypeScript。
