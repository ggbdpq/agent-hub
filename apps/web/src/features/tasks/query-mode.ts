import type { TaskSnapshot } from "@shared/index";

export function queryMode(
  status: TaskSnapshot["status"] | undefined,
  restoring: boolean,
  error: string | null,
) {
  if (error) return "paused";
  if (restoring) return "restoring";
  return status === "queued" || status === "running" ? "polling" : "idle";
}
