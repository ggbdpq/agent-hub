import assert from "node:assert/strict";
import { test } from "node:test";

import * as runs from "../src/services/run-anchors.ts";

test("终态入口独立于正在恢复的巡检，迟到的 404 不能移除其他记录", () => {
  for (const key of ["localStorage", "sessionStorage"]) {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: {
        getItem: (k: string) => values.get(k) ?? null,
        setItem: (k: string, v: string) => values.set(k, v),
        removeItem: (k: string) => values.delete(k),
      },
    });
  }
  runs.saveResumeAnchor("active");
  runs.finishRun("previous");
  assert.equal(runs.loadResumeAnchor()?.runId, "active");
  assert.equal(runs.lastFinishedRun(), "previous");
  runs.finishRun("active");
  assert.equal(runs.loadResumeAnchor(), null);
  runs.forgetRun("previous");
  assert.equal(runs.lastFinishedRun(), "active");
  runs.forgetRun("active");
  assert.equal(runs.lastFinishedRun(), null);
});
