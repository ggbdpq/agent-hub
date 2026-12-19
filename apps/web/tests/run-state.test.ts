import assert from "node:assert/strict";
import { test } from "node:test";
import {
  pendingApproval,
  isNextEvent,
  missingDevices,
  deviceSummary,
} from "../src/features/runs/run-state.ts";

const required = {
  runId: "r",
  seq: 1,
  attempt: 1,
  ts: "",
  type: "approval.required",
  payload: { approvalId: "a", question: "复核？", devices: ["INV-005"] },
} as const;
const resolved = {
  ...required,
  seq: 2,
  type: "approval.resolved",
  payload: { approvalId: "a", approved: false },
} as const;

test("审批只认同一单的决定，拒绝、超时与节点重放都不再显示待办", () => {
  assert.equal(
    pendingApproval([required, { ...resolved, payload: { approvalId: "b", approved: true } }])
      ?.approvalId,
    "a",
  );
  assert.equal(pendingApproval([required, resolved, required]), null);
  assert.equal(
    pendingApproval([required, { ...resolved, payload: { approval_id: "a", approved: false } }]),
    null,
  );
  assert.equal(pendingApproval([{ ...required, payload: {} }]), null);
});

test("重放按本页已消费序号续传，丢弃重帧，跨单或跳号不推进", () => {
  assert.ok(isNextEvent("r", 0, required));
  assert.equal(isNextEvent("r", 1, required), false);
  assert.throws(() => isNextEvent("r", 0, resolved));
  assert.throws(() => isNextEvent("other", 0, required));
});

test("巡检报告只按计划、失败事件和实际结论标记设备", () => {
  const plan = {
    ...required,
    type: "plan.created",
    payload: { steps: [{ device_id: "b" }, { device_id: "c" }] },
  } as const;
  const failed = { ...required, type: "node.failed", payload: { device_id: "b" } } as const;
  assert.deepEqual(missingDevices(["a", "b", "c", "d"], [{ deviceId: "d" }], [plan, failed]), [
    { id: "a", label: "未检查" },
    { id: "b", label: "检查失败" },
    { id: "c", label: "暂无检查结论" },
  ]);
});

test("脚本摘要指向另一台受检设备时提示复核，保留正常摘要", () => {
  const devices = [{ deviceId: "A" }, { deviceId: "B" }];
  assert.match(deviceSummary("A", "B：检查结果", devices), /不一致/);
  assert.equal(deviceSummary("A", "判读异常：高温", devices), "判读异常：高温");
});
