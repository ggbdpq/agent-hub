import { z } from "zod";
import { request, ApiError } from "@/lib/api-client";
import { decodeUtf8Stream, createSseParser } from "@shared/index";
import type { RawSseFrame } from "@shared/index";
import {
  RunEvent,
  RunRecord,
  InspectionReport,
  InspectionRequest,
  type RunEvent as RunEventType,
} from "@shared/index";

/**
 * 巡检多智能体服务（/api/runs）
 *
 * 与花语服务同构：传输层只做"帧 → JSON"，契约白名单（RunEvent.parse）在边界处
 * 强制——事件必须过 zod 才进渲染。SSE 支持 Last-Event-ID 断点续传（ADR-0008）。
 */

/** 保留旧锚点兼容性，丢失内存时忽略历史序号。 */
const RESUME_KEY = "agent-hub-run";

export function saveResumeAnchor(runId: string): void {
  localStorage.setItem(RESUME_KEY, JSON.stringify({ runId }));
}

export function loadResumeAnchor(): { runId: string } | null {
  try {
    const raw = localStorage.getItem(RESUME_KEY);
    if (!raw) return null;
    return z.object({ runId: z.string().min(1) }).parse(JSON.parse(raw));
  } catch {
    localStorage.removeItem(RESUME_KEY);
    return null;
  }
}

export function clearResumeAnchor(runId: string): void {
  if (loadResumeAnchor()?.runId === runId) localStorage.removeItem(RESUME_KEY);
}

const InspectionRun = RunRecord.extend({ input: InspectionRequest });
export type InspectionRun = z.infer<typeof InspectionRun>;

/** 创建巡检 run；Idempotency-Key 供重试去重（服务端幂等返回同一 run） */
export async function createRun(body: z.infer<typeof InspectionRequest>): Promise<InspectionRun> {
  const idempotencyKey = crypto.randomUUID();
  let res: Response;
  try {
    res = await fetch("/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new ApiError("HTTP", `网络请求失败：${String(error)}`, error);
  }
  const payload: unknown = await res.json().catch(() => {
    throw new ApiError("CONTRACT", "响应不是合法 JSON");
  });
  if (!res.ok) {
    throw new ApiError("HTTP", `HTTP ${res.status} ${res.statusText}`, payload);
  }
  const parsed = InspectionRun.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError("CONTRACT", "run 响应不符合契约", parsed.error);
  }
  return parsed.data;
}

export async function getRun(
  runId: string,
  signal?: AbortSignal,
): Promise<InspectionRun> {
  return request({ url: `/runs/${encodeURIComponent(runId)}`, schema: InspectionRun, signal });
}

export function reportOf(
  record: z.infer<typeof RunRecord>,
): z.infer<typeof InspectionReport> | null {
  if (!record.result) return null;
  const parsed = InspectionReport.safeParse(record.result);
  return parsed.success ? parsed.data : null;
}

function approvalPath(runId: string, approvalId: string) {
  return `/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`;
}

/** 只核实受理状态。最终决定仍由同一审批单的 resolved 事件确认。 */
export async function approvalAccepted(runId: string, approvalId: string, signal?: AbortSignal) {
  const res = await fetch(`/api${approvalPath(runId, approvalId)}`, {
    method: "HEAD",
    cache: "no-store",
    signal,
  });
  if (res.status === 200) return true;
  if (res.status === 204) return false;
  throw new ApiError("HTTP", "无法核实审批结果");
}

export async function resolveApproval(
  runId: string,
  approvalId: string,
  approved: boolean,
  note?: string,
): Promise<void> {
  await request({
    url: approvalPath(runId, approvalId),
    method: "POST",
    data: { approved, note },
    schema: z.object({
      ok: z.literal(true),
      approval_id: z.literal(approvalId),
      approved: z.literal(approved),
    }),
  });
}

export interface StreamHandle {
  promise: Promise<void>;
  abort: () => void;
}

/**
 * 订阅 run 事件流（SSE + Last-Event-ID 续传）。
 *
 * 服务端在终态事件后关闭流；断线重连时调用方以已收最大 seq 作为 lastSeq 重入。
 */
export function streamRunEvents(
  runId: string,
  handlers: {
    lastSeq?: number;
    onEvent: (event: RunEventType) => void;
  },
): StreamHandle {
  const controller = new AbortController();
  const promise = (async () => {
    const headers: Record<string, string> = {};
    if (handlers.lastSeq && handlers.lastSeq > 0) {
      headers["Last-Event-ID"] = String(handlers.lastSeq);
    }
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/events`, {
      headers,
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      throw new ApiError("HTTP", `事件流请求失败：HTTP ${res.status}`);
    }
    const decoder = decodeUtf8Stream();
    const parser = createSseParser();
    const reader = res.body.getReader();
    const handleFrame = (frame: RawSseFrame): void => {
      let parsedEvent: unknown;
      try {
        parsedEvent = JSON.parse(frame.data);
      } catch {
        throw new ApiError("CONTRACT", `SSE 数据帧不是合法 JSON（event=${frame.event}）`);
      }
      const event = RunEvent.parse(parsedEvent); // 白名单：契约外数据不进 UI
      handlers.onEvent(event);
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.push(value);
        for (const frame of parser.push(text)) handleFrame(frame);
      }
      for (const frame of parser.push(decoder.flush())) handleFrame(frame);
      for (const frame of parser.flush()) handleFrame(frame);
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  })();
  return { promise, abort: () => controller.abort() };
}
