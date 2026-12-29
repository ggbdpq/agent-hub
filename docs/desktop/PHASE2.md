# 阶段 2 · 花语服务切换

沿用 main 793d1ff，阶段 1 新增 apps/desktop-nsh、docs/desktop 和 ADR-0013 尚未提交。首装使用 TypeScript。进入花语页，在空闲时点切换并确认。目标服务通过回环身份、版本、健康与证据检查后才写入偏好。旧进程由本窗口启动时才回收。切换保留每端草稿，不迁移可见消息和内存历史。巡检、任务、订单的拥有者始终是同一 Python 服务。

## 对照表

| 能力 | 契约与证据 | 验证范围 |
| --- | --- | --- |
| 健康、证据、路由 | GET /healthz 返回 ok，GET /api/evidence/{id} 核对原数据，未知路径与 ID 为 404 | TS 与 Go 均已实测 |
| 聊天输入 | POST /api/agent/chat，去空白后 1 至 2000 字符，可选 threadId 8 至 64，非法输入 422 | 两端已实测。Go 的错误详情较短，请求体限 1 MiB |
| 离线剧本 | 按用途与否定识别场景，检索画像、目录，再推荐。4 次模型、3 次工具。每段延迟 40 ms，思考按 12 字符、正文按 6 字符分片 | sync.mjs 比对 data.json。contract.mjs 比较真实 HTTP 帧，只有 replyId 归一化 |
| 流、因果校验 | thought 结束后出卡，再逐条给引用，正文 token，最后唯一 done 或 error。工具 6 次、模型 8 次上限。每轮清空检索范围 | TS 44 项测试通过，Go 反例见 main_test.go |
| 多轮与取消 | 仅内存，缺 threadId 为单轮，线程按最近使用淘汰。停止不自动重发 | 受控模型验证按实际调用与消息检查，离线剧本按本轮独立选场景 |
| 外部模型 | 测试服务限定 127.0.0.1。Go 仅支持本地 HTTP 兼容接口，未支持线上供应商与凭证。可选摘要按字节近似估算阈值，离线禁用 | 未完成真实模型等价验证，桌面仅启用离线模式 |
| 切换与回退 | NSH 模拟网络三次往返、偏好恢复、错误版本保留草稿 | 无头已验证，实窗与迁移包待错峰 |

## PowerShell 7 复验

Go 1.26.5 windows/amd64。gofmt 无差异，build、vet、test 均通过。两端各 8 轮离线剧本通过完整事件比较。受控 HTTP 服务按工具循环、推理和多轮、长前言、HTTP 500、断流的顺序分别记录 4、5、4、2、2 次请求，两端一致。Go 黑盒测试的 PATH 为空。未完成验证包括竞争检测，当前 CGO_ENABLED=0 且无 GCC，执行 -race 返回 requires cgo。

```powershell
node apps/agent-go/sync.mjs
Push-Location apps/agent-go
gofmt -l .
go build ./...
go vet ./...
go test -count=1 ./...
go test -race ./...
node contract.mjs
Pop-Location
pwsh -File apps/desktop-nsh/desktop.ps1 check
pwsh -File apps/desktop-nsh/desktop.ps1 package
```

在 Windows 下直接构建生成 agent-go.exe。TS 源数据确实变更时，先核对差异再显式运行 node apps/agent-go/sync.mjs --write。Go 进程和已打包的 NSH 窗口使用 Go 花语时不需要 Node。开发期生成数据、打包 TS、启动 TS 与执行 JS 测试仍需要 Node。关闭自启服务前先完成当前订单。缺二进制可重选 TypeScript。正式复验状态见阶段 3。
