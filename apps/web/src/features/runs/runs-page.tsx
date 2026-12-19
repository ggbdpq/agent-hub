import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  pendingApproval,
  isTerminal,
  isNextEvent,
  missingDevices,
  deviceSummary,
} from "./run-state";
import { ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import type { RunEvent } from "@shared/index";
import type { InspectionReport } from "@shared/index";
import {
  createRun,
  getRun,
  approvalAccepted,
  resolveApproval,
  reportOf,
  streamRunEvents,
  type StreamHandle,
  type InspectionRun,
} from "@/services/runs";
import {
  saveResumeAnchor,
  loadResumeAnchor,
  finishRun,
  forgetRun,
  lastFinishedRun,
} from "@/services/run-anchors";

/**
 * 巡检运行时间线页（I7）
 *
 * - 创建：站点 + 设备 ID 列表（逗号分隔）+ 巡检目标；
 * - 时间线：按节点分组，默认只显示阶段与结论，工具调用折叠；
 * - 审批：approval.required 出现即显示审批条，决定经 POST 下发（结果只消费一次）；
 * - 刷新后按 runId 全量重放，页内按 Last-Event-ID 续传（ADR-0008）。
 */

/** 阶段级事件直接展示；工具级事件折叠（默认收起） */
const NODE_ORDER = ["supervisor", "planner", "inspector", "reporter"] as const;
const NODE_LABEL: Record<string, string> = {
  supervisor: "调度 Supervisor",
  planner: "规划 Planner",
  inspector: "巡检分析 Inspector",
  reporter: "报告与审批 Reporter",
  "-": "运行",
};
const TOOL_EVENTS = new Set(["tool.called", "tool.result", "tool.denied", "tool.deduplicated"]);

function ApprovalBar({
  runId,
  approval,
}: {
  runId: string;
  approval: NonNullable<ReturnType<typeof pendingApproval>>;
}) {
  const [phase, setPhase] = useState<"ready" | "sending" | "unknown" | "checking" | "accepted">(
    "checking",
  );
  const { approvalId, question, devices } = approval;

  async function decide(approved: boolean) {
    setPhase("sending");
    try {
      await resolveApproval(runId, approvalId, approved);
      setPhase("accepted");
    } catch {
      setPhase("unknown");
    }
  }

  useEffect(() => {
    if (phase !== "checking") return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const accepted = await approvalAccepted(runId, approvalId, signal);
        if (!signal.aborted) setPhase(accepted ? "accepted" : "ready");
      } catch {
        if (!signal.aborted) setPhase("unknown");
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [runId, approvalId, phase]);

  return (
    <div className="rounded border border-amber-300 bg-amber-50 p-3">
      <div className="mb-2 text-sm font-medium">{question}</div>
      <div className="mb-3 text-xs text-muted-foreground">
        待复核设备：{devices.join("、") || "-"}
      </div>
      <div role="status" className="mb-2 text-sm">
        {phase === "sending" && "正在提交审批…"}
        {phase === "accepted" && "已受理，等待审批结果…"}
        {phase === "unknown" && "审批结果待核实，请先核实再重试。"}
        {phase === "checking" && "正在核实审批结果…"}
      </div>
      {phase === "unknown" || phase === "checking" ? (
        <Button size="sm" disabled={phase === "checking"} onClick={() => setPhase("checking")}>
          核实审批结果
        </Button>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" disabled={phase !== "ready"} onClick={() => decide(true)}>
            批准派无人机
          </Button>
          <Button
            size="sm"
            disabled={phase !== "ready"}
            variant="outline"
            onClick={() => decide(false)}
          >
            拒绝
          </Button>
        </div>
      )}
    </div>
  );
}

function eventNode(event: RunEvent): string {
  return event.node ?? "-";
}

function summarizeEvent(event: RunEvent): string | null {
  // 阶段与结论级事件的一句话摘要；工具事件折叠区展示，metric 走专用徽标
  switch (event.type) {
    case "run.queued":
      return "任务已创建，等待认领";
    case "run.started":
      return "Worker 认领，开始执行";
    case "run.resumed":
      return `续跑（第 ${event.attempt} 次执行）`;
    case "run.completed":
      return "巡检完成";
    case "run.failed":
      return `执行失败：${String(event.payload.error ?? "未知错误")}`;
    case "run.cancelled":
      return "已取消";
    case "run.partial":
      return "部分完成（子任务降级，见覆盖率）";
    case "plan.created":
      return `规划完成：${Array.isArray(event.payload.steps) ? event.payload.steps.length : "?"} 台设备`;
    case "approval.resolved":
      return event.payload.approved ? "审批通过" : "审批拒绝";
    default:
      return null;
  }
}

function groupByNode(events: RunEvent[]): Map<string, RunEvent[]> {
  const groups = new Map<string, RunEvent[]>();
  for (const event of events) {
    const node = eventNode(event);
    const bucket = groups.get(node);
    if (bucket) bucket.push(event);
    else groups.set(node, [event]);
  }
  return groups;
}

function NodeSection({ node, events }: { node: string; events: RunEvent[] }) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolEvents = events.filter((e) => TOOL_EVENTS.has(e.type));
  const phaseEvents = events.filter((e) => !TOOL_EVENTS.has(e.type) && e.type !== "metric.usage");
  const summaries = phaseEvents.map(summarizeEvent).filter((s): s is string => s !== null);

  return (
    <section className="rounded-lg border p-3">
      <div className="mb-2 flex items-center gap-2">
        <Badge variant="outline">{NODE_LABEL[node] ?? node}</Badge>
        <span className="text-xs text-muted-foreground">{events.length} 个事件</span>
      </div>
      <ul className="space-y-1 text-sm">
        {summaries.map((line, i) => (
          <li key={`${node}-s-${i}`} className="text-foreground/90">
            · {line}
          </li>
        ))}
      </ul>
      {toolEvents.length > 0 ? (
        <div className="mt-2">
          <button
            type="button"
            className="text-xs text-muted-foreground underline underline-offset-2"
            onClick={() => setToolsOpen((open) => !open)}
          >
            {toolsOpen ? "收起工具调用" : `展开工具调用（${toolEvents.length}）`}
          </button>
          {toolsOpen ? (
            <ul className="mt-1 space-y-0.5 font-mono text-xs text-muted-foreground">
              {toolEvents.map((e) => (
                <li key={`tool-${e.seq}`}>
                  #{e.seq} {e.type} {JSON.stringify(e.payload).slice(0, 120)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function Timeline({ events }: { events: RunEvent[] }) {
  const groups = useMemo(() => groupByNode(events), [events]);
  const ordered = [...groups.entries()].sort(
    (a, b) =>
      NODE_ORDER.indexOf(a[0] as (typeof NODE_ORDER)[number]) -
      NODE_ORDER.indexOf(b[0] as (typeof NODE_ORDER)[number]),
  );
  return (
    <div className="space-y-3">
      {ordered.map(([node, nodeEvents]) => (
        <NodeSection key={node} node={node} events={nodeEvents} />
      ))}
    </div>
  );
}

function ReportView({
  report,
  requested,
  events,
}: {
  report: InspectionReport;
  requested: unknown;
  events: RunEvent[];
}) {
  const missing = missingDevices(requested, report.findings, events);
  const levels = { normal: "未发现异常", warning: "预警", critical: "严重" };
  const orders = {
    draft: "草稿，待确认",
    approved: "已批准",
    rejected: "已拒绝",
    executed: "已执行",
  };
  const levelColor: Record<string, string> = {
    normal: "bg-emerald-100 text-emerald-800",
    warning: "bg-amber-100 text-amber-800",
    critical: "bg-red-100 text-red-800",
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          巡检报告
          <Badge variant="outline">
            {{ completed: "已完成", partial: "部分完成", failed: "检查失败" }[report.status]}
          </Badge>
          <span className="text-xs font-normal text-muted-foreground">
            覆盖率 {Math.round(report.coverage * 100)}%
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {missing.map(({ id, label }) => (
          <div key={id} className="rounded bg-amber-50 p-2 text-amber-900">
            {id} · {label}，请核对设备信息后复查。
          </div>
        ))}
        {report.findings.map((f) => (
          <div key={f.deviceId} className="flex items-start gap-2">
            <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${levelColor[f.level] ?? ""}`}>
              {levels[f.level]}
            </span>
            <div>
              <div className="font-medium">{f.deviceId}</div>
              <div className="text-muted-foreground">
                {deviceSummary(f.deviceId, f.summary, report.findings)}
              </div>
              {f.evidenceChunkIds.length > 0 ? (
                <div className="font-mono text-xs text-muted-foreground">
                  证据：{f.evidenceChunkIds.join("，")}
                </div>
              ) : (
                <div className="text-xs text-muted-foreground">暂无证据引用</div>
              )}
            </div>
          </div>
        ))}
        {report.workOrders.length > 0 ? (
          <div className="border-t pt-2">
            {report.workOrders.map((o) => (
              <div key={o.deviceId} className="text-sm">
                工单：{o.title}（{o.deviceId}，{orders[o.status]}）—— {o.action}
              </div>
            ))}
          </div>
        ) : null}
        {report.notes ? <div className="text-xs text-muted-foreground">{report.notes}</div> : null}
      </CardContent>
    </Card>
  );
}

export function RunsPage() {
  const [site, setSite] = useState("SITE-A");
  const [deviceIds, setDeviceIds] = useState("INV-001, INV-005, INV-002");
  const [goal, setGoal] = useState("例行巡检：遥测比对与异常判读");
  const [record, setRecord] = useState<InspectionRun | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const approval = pendingApproval(events);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [runId, setRunId] = useState(() => loadResumeAnchor()?.runId);
  const [retry, setRetry] = useState(0);
  // 只有本页已消费的事件可以作续传游标，刷新后从头重建。
  const lastEvent = useRef<RunEvent | null>(null);

  const terminal = record !== null && isTerminal(record.status);
  const started = events.findLast((e) => e.type === "run.started" || e.type === "run.resumed");

  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    const { signal } = controller;
    let stream: StreamHandle | undefined;

    async function follow(id: string) {
      try {
        for (;;) {
          const fresh = await getRun(id, signal);
          if (signal.aborted) return;
          setRecord(fresh);
          // 回看终态时不覆盖用户正在填写的下一次巡检。
          if (id !== lastFinishedRun()) {
            setSite(fresh.input.site);
            setDeviceIds(fresh.input.deviceIds.join(", "));
            setGoal(fresh.input.goal ?? "");
          }
          if (isTerminal(fresh.status) && lastEvent.current?.type === `run.${fresh.status}`) {
            finishRun(id);
            setRunId(undefined);
            return;
          }
          const cursor = lastEvent.current?.seq ?? 0;
          stream = streamRunEvents(id, {
            lastSeq: cursor,
            onEvent(event) {
              if (signal.aborted || !isNextEvent(id, lastEvent.current?.seq ?? 0, event)) return;
              lastEvent.current = event;
              setEvents((prev) => [...prev, event]);
            },
          });
          await stream.promise;
          if (signal.aborted) return;
          if ((lastEvent.current?.seq ?? 0) === cursor) throw new Error("事件流未返回新进度");
        }
      } catch (err) {
        if (signal.aborted) return;
        if (err instanceof ApiError && err.status === 404) {
          forgetRun(id);
          lastEvent.current = null;
          setEvents([]);
          setRunId(undefined);
          setRecord(null);
          setError("原巡检不存在，可重新发起。");
        } else {
          setError("巡检连接中断，已保留原任务。");
        }
      }
    }

    const timer = window.setTimeout(() => void follow(runId), 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      stream?.abort();
    };
  }, [runId, retry]);

  const start = useCallback(async () => {
    setError(null);
    setStarting(true);
    setEvents([]);
    lastEvent.current = null;
    try {
      const ids = deviceIds
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await createRun({
        site: site.trim(),
        deviceIds: ids,
        goal: goal.trim() || null,
      });
      setRecord(created);
      saveResumeAnchor(created.runId);
      setRunId(created.runId);
    } catch (err) {
      setError(String((err as Error).message ?? err));
    } finally {
      setStarting(false);
    }
  }, [site, deviceIds, goal]);

  const report = record ? reportOf(record) : null;
  const locked = starting || !!runId;
  const restoring = runId && !record;
  const previous = !locked && !record ? lastFinishedRun() : null;

  return (
    <div className="mx-auto h-full w-full max-w-3xl space-y-4 overflow-y-auto p-4 [overflow-wrap:anywhere] sm:p-6">
      <h1 className="text-xl font-semibold">巡检多智能体</h1>

      <Card>
        <CardContent className="grid gap-3 sm:flex sm:flex-wrap sm:items-end sm:pt-6">
          <label className="flex flex-col gap-1 text-sm">
            站点
            <Input readOnly={locked} value={restoring ? "" : site} onChange={(e) => setSite(e.target.value)} className="sm:w-36" />
          </label>
          <label className="flex flex-1 flex-col gap-1 text-sm">
            设备 ID（逗号分隔）
            <Input readOnly={locked} value={restoring ? "" : deviceIds} onChange={(e) => setDeviceIds(e.target.value)} />
          </label>
          <label className="flex flex-1 flex-col gap-1 text-sm">
            巡检目标
            <Input readOnly={locked} value={restoring ? "" : goal} onChange={(e) => setGoal(e.target.value)} />
          </label>
          <Button onClick={() => void start()} disabled={locked}>
            {starting ? "创建中…" : "发起巡检"}
          </Button>
          {previous && (
            <Button
              variant="outline"
              onClick={() => {
                setError(null);
                setRunId(previous);
              }}
            >
              查看上次巡检
            </Button>
          )}
        </CardContent>
      </Card>

      {error ? (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {error}
          {runId && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setError(null);
                setRetry((n) => n + 1);
              }}
            >
              重新连接巡检
            </Button>
          )}
        </div>
      ) : null}

      {record && !terminal && approval && !error ? (
        <ApprovalBar key={approval.approvalId} runId={record.runId} approval={approval} />
      ) : null}

      {record ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm">
            <Badge variant="outline">
              {terminal ? record.status : approval ? "审批中" : started ? "巡检中" : "排队中"}
            </Badge>
            <span className="font-mono text-xs text-muted-foreground">
              run {record.runId.slice(0, 8)} · 第 {started?.attempt ?? record.attempt} 次执行
            </span>
          </div>
          {terminal && (
            <p className="text-sm text-muted-foreground">
              本次巡检：{record.input.site} · {record.input.deviceIds.join("、")}
              {record.input.goal && ` · ${record.input.goal}`}
            </p>
          )}
          {events.length > 0 ? <Timeline events={events} /> : null}
          {terminal && report ? (
            <ReportView report={report} requested={record.input.deviceIds} events={events} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
