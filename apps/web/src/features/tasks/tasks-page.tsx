import { useEffect, useState } from "react";
import { queryMode } from "./query-mode";
import { selectTask, TASK_ID_KEY } from "./task-selection";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { toPageStatus, createTask, confirmTask, getTask, cancelTask } from "@/services/tasks";
import { ApiError } from "@/lib/api-client";
import { Boneyard } from "@/features/boneyard/boneyard";
import type { TaskSnapshot } from "@shared/index";
import { CheckCircle2, Loader2, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";

/**
 * 养护方案任务页（异步 AI 任务状态机演示）
 *
 * 轮询 3s 一档（POLL_INTERVAL），taskId 存 localStorage：
 * 刷新/重进按远端详情恢复（远端是事实源，本地只存 UI 态——audioId 恢复模式）。
 */

const POLL_INTERVAL_MS = 3_000;

const PAGE_STATUS_META = {
  waiting: { label: "排队中", tone: "secondary" as const },
  processing: { label: "生成中", tone: "default" as const },
  success: { label: "已完成", tone: "outline" as const },
  error: { label: "失败", tone: "destructive" as const },
  cancelled: { label: "已取消", tone: "outline" as const },
};

export function TasksPage() {
  const [task, setTask] = useState<TaskSnapshot | null>(null);
  const [savedId] = useState(() => localStorage.getItem(TASK_ID_KEY));
  const [restoring, setRestoring] = useState(Boolean(savedId));
  const [pollError, setPollError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mode = queryMode(task?.status, restoring, pollError);
  const polling = mode === "polling";

  // 每次只安排下一次查询，任务变化或卸载时丢弃旧响应。
  useEffect(() => {
    const taskId = task?.taskId ?? savedId;
    if (!taskId || (!restoring && !polling)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(
      async () => {
        try {
          const snapshot = await getTask(taskId, signal);
          if (!signal.aborted) setTask(snapshot);
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof ApiError && error.status === 404) {
            if (localStorage.getItem(TASK_ID_KEY) === taskId) localStorage.removeItem(TASK_ID_KEY);
            setTask(null);
            toast.error("找不到原任务，可重新创建。");
            return;
          }
          setPollError(error instanceof Error ? error.message : "网络异常");
        } finally {
          if (!signal.aborted) setRestoring(false);
        }
      },
      restoring ? 0 : POLL_INTERVAL_MS,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [task, savedId, polling, restoring]);

  const updateTask = async (pending: Promise<TaskSnapshot>, taskId?: string) => {
    const snapshot = await selectTask(pending, taskId);
    if (snapshot) {
      setPollError(null);
      setTask(snapshot);
    }
    return snapshot;
  };

  const handleCreate = async () => {
    try {
      setBusy(true);
      await updateTask(createTask());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!task) return;
    try {
      await updateTask(cancelTask(task.taskId), task.taskId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const handleConfirm = async () => {
    if (!task) return;
    try {
      setBusy(true);
      const result = await updateTask(confirmTask(task.taskId), task.taskId);
      if (result?.status === "archived") toast.success("已保存到我的养护方案");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const pageStatus = task ? toPageStatus(task.status) : null;
  const meta = pageStatus ? PAGE_STATUS_META[pageStatus] : null;

  return (
    <div className="mx-auto h-full w-full max-w-2xl space-y-4 overflow-y-auto p-5">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">养护方案生成</CardTitle>
          <p className="text-sm text-muted-foreground">
            异步 AI 长任务演示：创建后服务端逐步推进进度，前端 3
            秒轮询；任务可取消、完成后确认归档。
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-2">
            <Button onClick={() => void handleCreate()} disabled={busy || mode !== "idle"}>
              {polling ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              创建生成任务
            </Button>
            {polling && (
              <Button variant="outline" onClick={() => void handleCancel()}>
                取消任务
              </Button>
            )}
            {task?.status === "completed" && (
              <Button disabled={busy} onClick={() => void handleConfirm()}>
                确认保存
              </Button>
            )}
          </div>

          {pollError && (
            <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm">
              <p>
                查询已暂停（{pollError}）。{task ? "下方为上次确认的进度。" : "已保留原任务。"}
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  setPollError(null);
                  setRestoring(true);
                }}
              >
                重新查询原任务
              </Button>
            </div>
          )}

          {restoring && !task && (
            <Boneyard name="care-plan-card" loading>
              <div className="rounded-lg border p-4" style={{ minHeight: 240 }}>
                <p className="text-sm text-muted-foreground">正在恢复任务状态…</p>
              </div>
            </Boneyard>
          )}

          {task && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs text-muted-foreground">单号 {task.taskNo}</span>
                {meta && <Badge variant={meta.tone}>{meta.label}</Badge>}
              </div>
              {["queued", "running"].includes(task.status) && <Progress value={task.progress} />}
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                {polling && task.status === "running" && (
                  <Loader2 className="size-3.5 animate-spin" />
                )}
                {task.status === "completed" && (
                  <CheckCircle2 className="size-4 text-emerald-600" />
                )}
                {task.status === "failed" && <XCircle className="size-4 text-destructive" />}
                进度 {task.progress}%
              </div>
              {task.failReason && (
                <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {task.failReason}
                </p>
              )}
              {task.result && (
                <div className="space-y-3 border-t pt-3">
                  <p className="text-sm font-medium">{task.result.title}</p>
                  {task.result.sections.map((section) => (
                    <div key={section.heading}>
                      <p className="text-sm font-medium">{section.heading}</p>
                      <p className="text-sm text-muted-foreground">{section.body}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
