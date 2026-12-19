import type { RunEvent } from "@shared/index";

// reporter 恢复会再发 required。旧版超时拒绝使用 approval_id。
export function pendingApproval(events: RunEvent[]) {
  const event = events.findLast((e) => e.type === "approval.required");
  if (!event) return null;
  const { approvalId, question, devices } = event.payload;
  if (typeof approvalId !== "string" || !approvalId) return null;
  if (
    events.some(
      (e) =>
        e.type === "approval.resolved" &&
        (e.payload.approvalId ?? e.payload.approval_id) === approvalId,
    )
  )
    return null;
  return {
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

/** 缺失结论不等于正常。仅在计划明确排除或检查明确失败时标注原因。 */
export function missingDevices(
  requested: unknown,
  findings: { deviceId: string }[],
  events: RunEvent[],
) {
  if (!Array.isArray(requested)) return [];
  const plan = events.findLast((event) => event.type === "plan.created")?.payload.steps;
  const covered = new Set(findings.map((finding) => finding.deviceId));
  return [...new Set(requested)]
    .filter((id): id is string => typeof id === "string" && !covered.has(id))
    .map((id) => {
      const failed = events.some((e) => e.type === "node.failed" && e.payload.device_id === id);
      const omitted =
        Array.isArray(plan) &&
        plan.every((step) => typeof step?.device_id === "string" && step.device_id !== id);
      return { id, label: failed ? "检查失败" : omitted ? "未检查" : "暂无检查结论" };
    });
}

export function deviceSummary(id: string, summary: string, findings: { deviceId: string }[]) {
  const prefix = summary.split(/[：:]/, 1)[0];
  return prefix !== id && findings.some((f) => f.deviceId === prefix)
    ? "摘要中的设备编号不一致，请复核原始记录。"
    : summary;
}
