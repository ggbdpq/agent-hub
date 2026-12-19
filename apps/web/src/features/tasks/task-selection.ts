import type { TaskSnapshot } from "@shared/index";

export const TASK_ID_KEY = "agent-hub:care-plan-task-id";

// 只有创建可以切换任务。请求可能跨路由返回，按发起顺序认领当前标签页的选择。
let creation = 0;

export async function selectTask(pending: Promise<TaskSnapshot>, taskId?: string) {
  if (taskId !== undefined) {
    const snapshot = await pending;
    return snapshot.taskId === taskId && localStorage.getItem(TASK_ID_KEY) === taskId
      ? snapshot
      : null;
  }
  const ticket = ++creation;
  const snapshot = await pending;
  if (ticket !== creation) return null;
  localStorage.setItem(TASK_ID_KEY, snapshot.taskId);
  return snapshot;
}
