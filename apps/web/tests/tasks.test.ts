import assert from "node:assert/strict";
import { test } from "node:test";
import { queryMode } from "../src/features/tasks/query-mode.ts";

test("首次恢复和轮询失败都须暂停，重查后只追踪未结束的任务", () => {
  for (const status of [undefined, "queued", "running"] as const) {
    assert.equal(queryMode(status, false, "503"), "paused");
    assert.equal(queryMode(status, true, null), "restoring");
  }
  assert.equal(queryMode("running", false, null), "polling");
  for (const status of [undefined, "completed", "failed", "cancelled", "archived"] as const) {
    assert.equal(queryMode(status, false, null), "idle");
  }
});
