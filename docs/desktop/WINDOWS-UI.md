# Agent Hub 打包实窗验收

在仓库根目录用 PowerShell 7 执行。默认原型位于当前用户下载目录的 `agent-hub-preview.html`。使用 [阶段 4](PHASE4.md) 的工具链，另需 Playwright Chromium 和已安装 Pillow、NumPy 的测试 Python。可用 `AH_CHROMIUM` 和 `AH_VISUAL_PYTHON` 指定本机可执行文件。

```powershell
pwsh -NoProfile -File .\apps\desktop-nsh\checks\accept.ps1 -WaitForIdle -Out .\apps\desktop-nsh\.nsh\acceptance
```

检测到压测时，`-WaitForIdle` 每分钟检查一次，不加此开关则直接退出。脚本只操作自行启动的工作台。需要切换原型时用 `-Html` 和新的 `-Out` 目录。默认重新打包。复查已有包时，`-Package` 指向包含 `AgentHub` 子目录的打包输出目录。

## 核对顺序

1. 在 `baseline-*.json` 核对原型 SHA-256、代码版本、工作区清单与测试日 `testDay`。测试服务在两轮开始前固定同一个 UTC 日期，按原型的时分生成巡检记录，并给“昨天”使用前一天的日期。已锁定的浏览器基准和业务时钟保持不变。两轮使用同一份 `AgentHub/apps/desktop-nsh/AgentHub.exe` 和 NSH 资源，指纹保存在每轮的 `build.txt`。
2. [场景清单](../../apps/desktop-nsh/checks/cases.mjs) 按 1366×900、1102×812、800×720 分别执行批准和拒绝流程。检查待审批、详情栏、温度时段与悬停、证据、轨迹、深色主题、审批受理、决定与派工、报告、只读回看、花语依据、下单、支付、养护计划。另核对归档和回调重放。
3. [原型驱动](../../apps/desktop-nsh/checks/reference.mjs) 通过 Chromium 操作 HTML，按实测 DPI 将 PNG、DOM 边界和样式锁在 `html-<DPI>/<宽度>`。同目录重复执行会复用首轮基准。原生窗口通过独立的本机回环端口读取[演示数据](../../apps/desktop-nsh/checks/scene.mjs)。计数只验证该客户端对演示服务的请求与回放。真实本地脚本服务的幂等、重启恢复和导出另跑 `pwsh -NoProfile -File .\apps\desktop-nsh\desktop.ps1 smoke`。
4. [实窗驱动](../../apps/desktop-nsh/checks/window.ps1) 用 UI Automation 识别控件，用窗口句柄抓取客户区。悬停期间短暂置顶本次窗口，只把鼠标移到已核对的图表上。鼠标未被另行移动时会恢复原位。提示提前消失时重新定位图表，最多尝试三次。各轮的 `windows.jsonl` 记录进程、窗口、DPI 和物理尺寸。对应宽度目录包含原始 PNG、控件树、交互回执和每页的 `*-metrics.json`。未完成的流程保留错误现场，不计为通过。
5. 打开每轮的 `results.md` 或 `results.csv`，从超差行进入 `<宽度>/<场景>/`。查看并排图 `side.png`、叠图 `overlay.png`、热图 `heat.png` 和三个局部放大图 `zoom1.png` 至 `zoom3.png`。放大图从左到右依次为原型、实窗、叠图和热图。

两轮结束后，入口还会运行桌面类型检查、状态与组件测试，并用包内 Python 启动器和 TypeScript 服务跑冒烟。日志位于输出目录的 `check-*.log` 和 `smoke-*.log`。这里的 `AH_PYTHON` 指向具有后端依赖的 Python 环境，与用于图片比较的环境分开。

## 通过条件

[比较脚本](../../apps/desktop-nsh/checks/diff.py) 按原始坐标逐像素比较。任一 RGB 通道绝对差大于 24 计一次差异。全图上限 1%，每个关键区域上限 3%，关键边缘最大误差 4 个逻辑像素，目标 2 个。邻近像素颜色相似仅作抗锯齿线索，不抵扣差异。原型的三条曲线独立生成，原生按同一组时间戳筛选。6 小时和 24 小时的差异照常计入。

纯文字按钮的 `channelSpread` 用来分辨彩色字缘和灰度字缘。每个像素的极差是 RGB 最大通道减去最小通道。如果原型像素的极差比实窗整个按钮的最大极差还大 48 以上（严格大于），至少一个通道必然超差。`minimumOverTolerance` 统计这类像素，即使文字完全对齐，在保持实窗当前色域的前提下也无法消除这些差异。该值仅作诊断，按钮和全图仍按原始像素判定。

两轮均须通过，并人工复核换行、截断、遮挡及反馈内容。缺图、状态不符、交互未证实、超差或缺少 Windows 缩放档位都会返回非零。测试宿主的 UI 缩放只能检查逻辑布局，不能替代实测 120 DPI。脚本不修改系统显示设置。
