# 主线程集成请求

- [2026-12-19] B · `apps/api/app/agents/demo.py` 的 `_scripts`、`_sequence_factory` 和 inspector 离线脚本 / 按实际设备和本次运行提供脚本，补并发、重复运行回归 / 隔离库首条默认巡检 `6a6353d945864c15a04c1b9b47f64bd8` 中 INV-005 与 INV-002 摘要前缀互换，后续运行脚本耗尽后降级为空引用。脚本按调用顺序出队，检查任务并发。主线程已按设备核对引用并标出摘要冲突 / 不阻塞页面演示，阻塞脚本摘要跨设备一致性保证。
  - 第二批独立复现，已确认、未修复。新启动 scripted API 首次按默认顺序提交 INV-001、INV-005、INV-002，拒绝派机。运行 `6e75e72583074be486106f517c6c2670` 的三条 finding 摘要前缀依次为 INV-005、INV-002、INV-001，三条引用均指向同一告警阈值条款。后续两台设备的运行返回空引用。请用相同设备集合改变输入排列和完成顺序，逐台对照摘要与对应 evidence.attached，再在同进程重复运行。不能仅校验覆盖率和总数。

- [2026-12-19] A · `apps/api/app/tasks.py` 的 `_persist` 与 `tests/test_tasks.py` / 已确认、未修复。Windows 全量 `pnpm test:api` 中 `test_restore_resumes_running_snapshot` 偶发失败。起点为 wp6resume01 的 running 40% 快照，测试禁用模拟失败，终态文件为 failed、progress=100、result 已生成，failReason 为 [WinError 5]，wp6resume01.json.tmp 替换 wp6resume01.json 被拒绝。占用来源未确定 / 请在独立临时目录可控地模拟替换被拒，验证短暂占用不会丢失已生成方案，持续失败有明确错误且保留最近有效快照 / 影响恢复可靠性，不阻塞其他路径。
