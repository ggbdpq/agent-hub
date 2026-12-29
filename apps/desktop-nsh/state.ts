import {
  AgentStreamEvent,
  RunEvent,
  ChatRequest,
  type Finding,
} from "../../packages/shared/src/contracts.ts";
import {
  createSseParser,
  decodeUtf8Stream,
  type RawSseFrame,
} from "../../packages/shared/src/sse-decoder.ts";
import { isNextEvent, pendingApproval, isTerminal } from "../web/src/features/runs/run-state.ts";

export { isTerminal, pendingApproval };
const risk = { critical: 0, warning: 1, normal: 2 };
export function byRisk(findings: Finding[]) {
  return findings.slice().sort((a, b) => risk[a.level] - risk[b.level]);
}
export function timeline(log: RunEvent[], tools: boolean) {
  return tools ? log : log.filter((e) => !e.type.startsWith("tool."));
}
export function terminal(log: RunEvent[]) {
  const last = log.at(-1);
  return !!last && last.type.startsWith("run.") && isTerminal(last.type.slice(4));
}
export function append(log: RunEvent[], id: string, event: RunEvent) {
  if (terminal(log) || !isNextEvent(id, log.at(-1)?.seq ?? 0, event)) return false;
  log.push(event);
  return true;
}
export function receipt(log: RunEvent[], id: string, status: number, readonly: boolean) {
  if (readonly || terminal(log) || pendingApproval(log)?.approvalId !== id) return "locked";
  return status === 200 ? "accepted" : status === 204 ? "open" : "unknown";
}
export function dispatches(log: RunEvent[], id: string) {
  // ponytail: reporter 串行派工。若改为并行，结果事件须提供调用 ID。
  let call: RunEvent | undefined;
  const devices = new Set<string>();
  for (const e of log) {
    if (e.payload.tool !== "dispatch_drone") continue;
    if (e.type === "tool.called") call = e;
    if (e.type !== "tool.result") continue;
    const args = call?.payload.args;
    if (
      call?.attempt === e.attempt &&
      e.payload.ok === true &&
      args &&
      typeof args === "object" &&
      "approval_id" in args &&
      args.approval_id === id &&
      "device_id" in args &&
      typeof args.device_id === "string"
    )
      devices.add(args.device_id);
    call = undefined;
  }
  return [...devices];
}

export function intent<T>(pending: { key: string; body: T } | null, body: T) {
  if (pending && JSON.stringify(pending.body) !== JSON.stringify(body))
    throw Error("请先核实上次提交");
  return pending ?? { key: crypto.randomUUID(), body };
}
export const canSend = (text: string, composing: boolean, busy: boolean) =>
  !busy && !composing && ChatRequest.safeParse({ message: text }).success;

export async function paySign(id: string, channel: string) {
  const bytes = new TextEncoder().encode(id + channel + "sandbox-secret-do-not-use-in-prod");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function readStream(
  response: Response,
  ...[kind, emit]: ["run", (e: RunEvent) => void] | ["chat", (e: AgentStreamEvent) => void]
) {
  if (!response.ok || !response.body) throw Error("流请求失败 " + response.status);
  const reader = response.body.getReader();
  const decoder = decodeUtf8Stream(),
    parser = createSseParser();
  let done = false;
  function frame(f: RawSseFrame) {
    const value = JSON.parse(f.data);
    if (done || f.event !== value?.type) throw Error("事件顺序或类型不符");
    if (kind === "run") emit(RunEvent.parse(value));
    else {
      const e = AgentStreamEvent.parse(value);
      done = e.type === "done" || e.type === "error";
      emit(e);
    }
  }
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      parser.push(decoder.push(part.value)).forEach(frame);
    }
    parser.push(decoder.flush()).forEach(frame);
    parser.flush().forEach(frame);
    if (kind === "chat" && !done) throw Error("花语连接中断，未收到结束事件");
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** 只有完成判读的设备有等级。补充资料不能覆盖执行事件或最终报告。 */
export function observations(
  ids: string[],
  log: RunEvent[],
  extra: Finding[],
  report: { findings: Finding[] } | null,
) {
  const rows = new Map<string, Finding>();
  if (report) {
    for (const f of report.findings) rows.set(f.deviceId, f);
  } else {
    const refs = new Map<string, string[]>();
    for (const { type, node, payload } of log) {
      const { device_id: id, level, chunk_ids } = payload;
      if (typeof id !== "string" || !ids.includes(id)) continue;
      if (type === "evidence.attached" && Array.isArray(chunk_ids))
        refs.set(
          id,
          chunk_ids.filter((c): c is string => typeof c === "string"),
        );
      if (
        type === "node.completed" &&
        node === "inspector" &&
        (level === "normal" || level === "warning" || level === "critical")
      ) {
        rows.set(id, {
          deviceId: id,
          level,
          summary: "",
          metrics: {},
          evidenceChunkIds: refs.get(id) ?? [],
        });
      }
    }
  }
  return byRisk(
    [...rows.values()].map((f) => {
      const data = extra.find((e) => e.deviceId === f.deviceId && e.level === f.level);
      return data
        ? { ...f, summary: f.summary || data.summary, metrics: { ...data.metrics, ...f.metrics } }
        : f;
    }),
  );
}

export function recentStamp(ts: string, now = new Date()) {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return "—";
  const stamp = date.toISOString();
  const day = stamp.slice(0, 10);
  if (day === now.toISOString().slice(0, 10)) return stamp.slice(11, 16);
  const yesterday = new Date(now.getTime() - 86400000);
  return day === yesterday.toISOString().slice(0, 10) ? "昨天" : day.slice(5).replace("-", "/");
}

export function procedureRefs(f: Finding) {
  const { quotes, telemetrySource } = f.metrics;
  return f.evidenceChunkIds.flatMap((id) => {
    const quote =
      quotes && typeof quotes === "object" && Object.hasOwn(quotes, id)
        ? Reflect.get(quotes, id)
        : null;
    // 仅当遥测可直接查看、且没有独立原文时，才不重复列为缺失规程。
    if (!quote && id === telemetrySource && samples(f.metrics, 1).some((p) => p.value !== null))
      return [];
    return [{ id, quote: typeof quote === "string" && quote ? quote : null }];
  });
}

export function samples(metrics: Finding["metrics"], hours: number) {
  const points = metrics.points;
  if (!Array.isArray(points)) return [];
  const sorted = points
    .flatMap((p) => {
      if (!Array.isArray(p) || typeof p[0] !== "string") return [];
      const time = Date.parse(p[0]);
      if (!Number.isFinite(time)) return [];
      const value: number | null = Number.isFinite(p[1]) ? p[1] : null;
      return [{ time, value, label: new Date(time).toISOString().slice(11, 16) }];
    })
    .sort((a, b) => a.time - b.time);
  const last = sorted.at(-1);
  const interval = metrics.intervalMs;
  const visible = last ? sorted.filter((p) => last.time - p.time <= hours * 3600000) : [];
  return visible.map((p, i) => ({
    ...p,
    breakBefore:
      i > 0 &&
      typeof interval === "number" &&
      interval > 0 &&
      p.time - visible[i - 1].time > interval,
  }));
}

// 横轴和曲线使用同一时间尺度。只生成刻度，不补采样值。
export function timeTicks(series: ReturnType<typeof samples>) {
  if (!series.length) return [];
  const first = series[0].time;
  const duration = series.at(-1)!.time - first;
  if (!duration) return [series[0].label];
  const steps = Math.min(5, series.length - 1);
  return Array.from({ length: steps + 1 }, (_, i) =>
    new Date(first + (duration * i) / steps).toISOString().slice(11, 16),
  );
}

export function decision(log: RunEvent[]) {
  const ticket = log.findLast((e) => e.type === "approval.required")?.payload;
  const id = ticket?.approvalId;
  if (typeof id !== "string" || !id) return null;
  const result = log.findLast(
    (e) => e.type === "approval.resolved" && (e.payload.approvalId ?? e.payload.approval_id) === id,
  )?.payload;
  const approved = typeof result?.approved === "boolean" ? result.approved : null;
  return {
    id,
    approved,
    note: typeof result?.note === "string" ? result.note : "",
    executed: approved === true ? dispatches(log, id) : [],
  };
}
