import { signal, Storage } from "nsh";
import { connect, profile, wait } from "./host.ts";
import * as api from "./service.ts";
import { append, intent, pendingApproval, isTerminal, terminal, receipt } from "./state.ts";
import {
  InspectionReport,
  InspectionRequest,
  type Finding,
  type RunEvent,
  type RunRecord,
} from "../../packages/shared/src/contracts.ts";

export const active = signal("");
type InspectionRun = RunRecord & { input: InspectionRequest };
export const recent = signal<Pick<InspectionRun, "runId" | "input" | "createdAt" | "status">[]>([]);
export const record = signal<InspectionRun | null>(null);
export const extra = signal<Finding[]>([]);
export const evidenceError = signal("");
export const events = signal<RunEvent[]>([]);
export const report = signal<InspectionReport | null>(null);
export const issue = signal("");
export const readonly = signal(false);
export const creating = signal(false);
export const received = signal<ReturnType<typeof receipt>>("locked");
export const checking = signal(false);
export const sending = signal(false);
export const online = signal(false);
export const ready = signal(false);
const key = profile + ":inspection";
type Job = { key: string; body: InspectionRequest };
export const retry = signal<Job | null>(null);
let subscription: AbortController | undefined;
let checkNumber = 0;

export async function python() {
  try {
    const to = await connect("api");
    online.set(true);
    return to;
  } catch (e) {
    online.set(false);
    throw e;
  }
}
export async function restore() {
  try {
    const saved = JSON.parse((await Storage.getItem(key)) || "null");
    if (saved?.id && typeof saved.id === "string") {
      active.set(saved.id);
      void watch(saved.id);
    } else if (saved?.key && typeof saved.key === "string") {
      retry.set({ key: saved.key, body: InspectionRequest.parse(saved.body) });
    }
    ready.set(true);
  } catch {
    issue.set("无法读取恢复记录，请核实本机数据后重开");
  }
}
export async function start(input: InspectionRequest) {
  if (!ready() || active() || creating()) return;
  creating.set(true);
  try {
    const job = intent(retry(), InspectionRequest.parse(input));
    retry.set(job);
    await Storage.setItem(key, JSON.stringify(job));
    const r = await api.create(await python(), job);
    await Storage.setItem(key, JSON.stringify({ id: r.runId }));
    retry.set(null);
    active.set(r.runId);
    void watch(r.runId);
  } catch (e) {
    issue.set("创建结果待核实 · " + String(e));
  } finally {
    creating.set(false);
  }
}

export function unsubscribe() {
  subscription?.abort();
  checkNumber++;
  checking.set(false);
  received.set("locked");
}
export async function loadEvidence() {
  const id = record()?.runId,
    owner = subscription;
  if (!id) return;
  evidenceError.set("");
  try {
    const rows = await api.observations(await python(), id);
    if (owner === subscription) extra.set(rows);
  } catch {
    if (owner === subscription) evidenceError.set("采样和规程原文读取失败");
  }
}
export async function watch(id: string, history = false) {
  if (!id || (history && (creating() || active()))) return;
  unsubscribe();
  const stream = (subscription = new AbortController());
  const current = () => !stream.signal.aborted;
  const log: RunEvent[] = [];
  events.set([]);
  record.set(null);
  report.set(null);
  extra.set([]);
  evidenceError.set("");
  readonly.set(history);
  issue.set("");
  while (current()) {
    try {
      const to = await python();
      const r = await api.detail(to, id);
      if (!current()) return;
      if (history && !isTerminal(r.status)) throw Error("记录尚未结束");
      record.set(r);
      issue.set("");
      if (!terminal(log)) {
        if (pendingApproval(log)) void verify();
        await api.subscribe(to, id, log.at(-1)?.seq ?? 0, stream.signal, (e) => {
          if (!current() || !append(log, id, e)) return;
          events.set(log.slice());
          if (e.type === "approval.required" && !sending() && !history && !isTerminal(r.status)) {
            void verify();
            void loadEvidence();
          }
          if (e.type === "approval.resolved" || terminal(log)) received.set("locked");
        });
      }
      if (!current()) return;
      if (!terminal(log)) throw Error("事件流中断");
      const final = isTerminal(r.status) ? r : await api.detail(to, id);
      if (!current()) return;
      if (log.at(-1)?.type !== "run." + final.status) throw Error("终态待核实");
      record.set(final);
      if (!extra().length) void loadEvidence();
      const parsed = InspectionReport.safeParse(final.result);
      if (parsed.success) report.set(parsed.data);
      else if (final.result) issue.set("报告格式异常，请核实事件记录");
      if (!history && active() === id) {
        await Storage.removeItem(key);
        const { runId, input, createdAt, status } = final;
        recent.set([
          { runId, input, createdAt, status },
          ...recent().filter((t) => t.runId !== id),
        ]);
        active.set("");
      }
      return;
    } catch (e) {
      if (!current()) return;
      received.set("locked");
      checkNumber++;
      checking.set(false);
      if (String(e) === "Error: HTTP 404") {
        if (history) recent.set(recent().filter((t) => t.runId !== id));
        if (!history && active() === id) {
          await Storage.removeItem(key);
          active.set("");
        }
        issue.set("原巡检已不存在，未重新创建");
        return;
      }
      issue.set(String(e) + " · 正在核实并续读");
      await wait(1500);
    }
  }
}

export async function verify() {
  const approval = pendingApproval(events());
  const r = record();
  if (!approval || !r || readonly() || isTerminal(r.status) || terminal(events())) return;
  const n = ++checkNumber;
  const id = approval.approvalId;
  const accepted = received() === "accepted";
  checking.set(true);
  if (!accepted) received.set("locked");
  let status = 0;
  try {
    const res = await api.request(await python(), api.approvalPath(r.runId, id), {
      method: "HEAD",
    });
    status = res.status;
  } catch {
    /* 未知时保持锁定，只允许重新核实 */
  }
  if (n === checkNumber) {
    // 同一审批已拿到写入回执，迟到的空响应不能重新打开提交按钮。
    received.set(receipt(events(), id, accepted ? 200 : status, readonly()));
    checking.set(false);
  }
}
export async function decide(id: string, approved: boolean) {
  const r = record();
  if (
    !r ||
    r.runId !== active() ||
    readonly() ||
    sending() ||
    checking() ||
    received() !== "open" ||
    pendingApproval(events())?.approvalId !== id ||
    terminal(events())
  )
    return;
  sending.set(true);
  received.set("locked");
  try {
    const to = await python();
    if (pendingApproval(events())?.approvalId !== id || terminal(events())) return;
    const result = await api.json(to, api.approvalPath(r.runId, id), { approved });
    if (result?.ok !== true || result.approval_id !== id || result.approved !== approved)
      throw Error("回执不匹配");
    if (pendingApproval(events())?.approvalId === id) received.set("accepted");
  } catch {
    if (r.runId === active()) await verify();
  } finally {
    sending.set(false);
  }
}
export async function cancel() {
  const id = active();
  if (!id || readonly() || id !== record()?.runId || terminal(events()) || sending()) return;
  sending.set(true);
  try {
    const to = await python();
    if (id === active() && !terminal(events())) {
      await api.json(to, api.runPath(id) + "/cancel", {});
      issue.set("取消请求已提交，等待终态");
    }
  } catch (e) {
    issue.set(String(e));
  } finally {
    sending.set(false);
  }
}
