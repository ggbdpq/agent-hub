import { z } from "zod";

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

function clearResumeAnchor(runId: string): void {
  if (loadResumeAnchor()?.runId === runId) localStorage.removeItem(RESUME_KEY);
}

const FINISHED_KEY = "agent-hub-finished-run";

export function lastFinishedRun() {
  return sessionStorage.getItem(FINISHED_KEY);
}

export function finishRun(runId: string) {
  clearResumeAnchor(runId);
  sessionStorage.setItem(FINISHED_KEY, runId);
}

export function forgetRun(runId: string) {
  clearResumeAnchor(runId);
  if (lastFinishedRun() === runId) sessionStorage.removeItem(FINISHED_KEY);
}
