import type { RunEvent } from "@shared/index";

// reporter 恢复会再发 required。超时拒绝由 ApprovalHub 产生，使用 approval_id。
export function pendingApproval(events: RunEvent[]) {
  const event = events.findLast((e) => e.type === "approval.required");
  if (!event) return null;
  const { approvalId, question, devices } = event.payload;
  if (typeof approvalId !== "string" || !approvalId) return null;
  if (events.some((e) => e.type === "approval.resolved" &&
      (e.payload.approvalId ?? e.payload.approval_id) === approvalId)) return null;
  return {
    seq: event.seq,
    approvalId,
    question: String(question ?? "是否批准？"),
    devices: Array.isArray(devices) ? devices.map(String) : [],
  };
}

export function isTerminal(status: string) {
  return ["completed", "failed", "cancelled", "partial"].includes(status);
}

export function isNextEvent(runId: string, lastSeq: number, event: RunEvent) {
  if (event.runId !== runId || event.seq > lastSeq + 1) {
    throw new Error("巡检事件不连续");
  }
  return event.seq === lastSeq + 1;
}
