import assert from "node:assert/strict";
import { test } from "node:test";
import { selectTask } from "../src/features/tasks/task-selection.ts";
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

test("先发后到的创建、取消、保存不能切走新任务，反向到达也只认新创建", async () => {
  let stored = "A";
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value; },
    },
  });
  const a = { taskId: "A", taskNo: "YH1", status: "cancelled", progress: 0, kind: "care_plan" } as const;
  const b = { ...a, taskId: "B", taskNo: "YH2", status: "queued" } as const;
  const cancel = Promise.withResolvers<typeof a>();
  const old = selectTask(cancel.promise, "A");
  const create = Promise.withResolvers<typeof a>();
  const previous = selectTask(create.promise);
  assert.equal(await selectTask(Promise.resolve(b)), b);
  cancel.resolve(a);
  create.resolve(a);
  assert.equal(await old, null);
  assert.equal(await previous, null);
  assert.equal(await selectTask(Promise.resolve({ ...a, status: "archived" }), "A"), null);
  assert.equal(stored, "B");
  const first = selectTask(Promise.resolve(a));
  const second = selectTask(Promise.resolve(b));
  assert.equal(await first, null);
  assert.equal(await second, b);
  assert.equal(await selectTask(Promise.resolve(b), "B"), b);
});
