import { signal, Storage } from "nsh";
import { connect, profile, stop } from "./host.ts";
import { python } from "./inspection.ts";
import * as api from "./service.ts";
import { canSend, intent, paySign } from "./state.ts";
import {
  Order,
  type Evidence,
  type FlowerCardPayload,
  type FlowerItem,
  type TaskSnapshot,
} from "../../packages/shared/src/contracts.ts";

export const engine = signal<api.Engine>("ts");
export const connected = signal(false);
export const busy = signal(false);
export const draft = signal("");
export const message = signal("");
export const source = signal<Evidence | null>(null);
export type Turn = {
  question: string;
  thought: string;
  text: string;
  cards: FlowerCardPayload[];
  refs: Evidence[];
  error?: string;
};
export const turns = signal<Turn[]>([]);
let thread = crypto.randomUUID();
let generation = 0;
let instance = "";
let stream: AbortController | undefined;
const preference = profile + ":engine";
const drafts: Record<api.Engine, string> = { ts: "", go: "" };
export const switching = signal(false);
export const title = () => (engine() === "ts" ? "TypeScript" : "Go");
export async function boot() {
  switching.set(true);
  try {
    if ((await Storage.getItem(preference)) === "go") engine.set("go");
    await refresh();
  } catch (e) {
    message.set("读取引擎偏好失败 · " + String(e));
  } finally {
    switching.set(false);
  }
}
export async function switchEngine() {
  if (busy() || switching()) return;
  switching.set(true);
  const previous = engine(),
    next = previous === "ts" ? "go" : "ts";
  try {
    const target = await connect(next);
    await Storage.setItem(preference, next);
    drafts[previous] = draft();
    clearChat();
    instance = target.instance;
    engine.set(next);
    draft.set(drafts[next]);
    connected.set(true);
    message.set("已切换到 " + title() + "，已开始新对话");
    stop(previous);
  } catch (e) {
    stop(next);
    message.set("切换失败，保留 " + title() + "。" + String(e));
  } finally {
    switching.set(false);
  }
}
export function clearChat() {
  if (busy()) return;
  generation++;
  thread = crypto.randomUUID();
  turns.set([]);
  draft.set("");
  message.set("");
  source.set(null);
}
export async function refresh() {
  const old = generation;
  try {
    const to = await connect(engine());
    if (old !== generation) return;
    connected.set(true);
    if (instance && instance !== to.instance) {
      stream?.abort();
      generation++;
      turns.set([]);
      source.set(null);
      thread = crypto.randomUUID();
      message.set("服务已重启，已开始新对话。请确认草稿后再发送。");
      instance = to.instance;
      return;
    }
    instance = to.instance;
    return to;
  } catch (e) {
    if (old === generation) {
      connected.set(false);
      message.set(String(e));
    }
  }
}
export async function send(composing: boolean) {
  if (!canSend(draft(), composing, busy() || switching())) return;
  const text = draft().trim();
  const controller = (stream = new AbortController());
  const request = ++generation;
  const valid = () => request === generation && !controller.signal.aborted;
  busy.set(true);
  message.set("");
  const turn: Turn = { question: text, text: "", thought: "", cards: [], refs: [] };
  const history = turns();
  try {
    const to = await refresh();
    if (!to || !valid()) return;
    source.set(null);
    draft.set("");
    turns.set([...history, turn]);
    await api.chat(to, { message: text, threadId: thread }, controller.signal, (e) => {
      if (!valid()) return;
      switch (e.type) {
        case "thought":
          turn.thought += e.text;
          break;
        case "token":
          turn.text += e.text;
          break;
        case "card":
          turn.cards.push(e.payload);
          break;
        case "evidence":
          if (
            !turn.cards.some((c) => c.evidenceRefs.some((ref) => ref.evidenceId === e.evidence.id))
          )
            throw Error("依据与本轮卡片不符");
          turn.refs.push(e.evidence);
          break;
        case "error":
          turn.error = e.message;
          break;
        case "done":
          break;
      }
      turns.set([...history, { ...turn }]);
    });
  } catch (e) {
    if (valid()) {
      turn.error = String(e);
      turns.set([...history, turn]);
      connected.set(false);
    }
  } finally {
    if (controller === stream) {
      stream = undefined;
      busy.set(false);
    }
  }
}
export function stopChat() {
  stream?.abort();
  message.set("已停止生成");
}
export async function inspect(item: Evidence) {
  const n = generation;
  const to = await refresh();
  if (!to || n !== generation) return;
  try {
    const hit = await api.evidence(to, item.id);
    if (n === generation && hit.id === item.id) source.set(hit);
  } catch (e) {
    if (n === generation) message.set(String(e));
  }
}

export const care = signal<TaskSnapshot | null>(null);
export const taskError = signal("");
export const careBusy = signal(false);
export const taskId = signal("");
const anchor = profile + ":care";
let timer: ReturnType<typeof setTimeout> | undefined;
export async function restoreCare() {
  taskId.set((await Storage.getItem(anchor)) || "");
  if (taskId()) await updateCare("get");
}
export async function updateCare(action: "new" | "cancel" | "confirm" | "get") {
  if (careBusy() || (action !== "new" && !taskId())) return;
  clearTimeout(timer);
  careBusy.set(true);
  taskError.set("");
  try {
    const task = await api.task(
      await python(),
      action === "new" ? undefined : taskId(),
      action === "cancel" || action === "confirm" ? action : undefined,
    );
    if (action !== "new" && task.taskId !== taskId()) throw Error("养护任务不匹配");
    care.set(task);
    if (task.taskId !== taskId()) {
      taskId.set(task.taskId);
      await Storage.setItem(anchor, task.taskId);
    }
    if (["queued", "running"].includes(task.status))
      timer = setTimeout(() => void updateCare("get"), 900);
  } catch (e) {
    if (String(e) === "Error: HTTP 404") {
      await Storage.removeItem(anchor);
      taskId.set("");
      care.set(null);
    }
    taskError.set(String(e));
  } finally {
    careBusy.set(false);
  }
}

export const orderList = signal<Order[]>([]);
export const orderInfo = signal("");
export const orderBusy = signal(false);
export const selection = signal<FlowerItem | null>(null);
type Purchase = { flowerName: string; amountFen: number; channel: "wechat" | "alipay" };
export const purchase = signal<{ key: string; body: Purchase } | null>(null);
let purchaseInstance = "";
export async function checkout(
  action: "list" | "buy" | "cashier" | "notify" | "close",
  order?: Order,
  channel: Purchase["channel"] = "wechat",
) {
  if (orderBusy()) return;
  orderBusy.set(true);
  orderInfo.set("");
  try {
    const to = await python();
    if (action === "buy") {
      const item = selection();
      if (!item) return;
      const job = intent<Purchase>(purchase(), {
        flowerName: item.name,
        amountFen: item.priceFen,
        channel,
      });
      if (purchase() && purchaseInstance !== to.instance)
        throw Error("服务已重启，旧订单无法核实。请放弃重试后重新选择商品");
      purchase.set(job);
      purchaseInstance = to.instance;
      Order.parse(await api.json(to, "/api/orders", job.body, job.key));
      selection.set(null);
      purchase.set(null);
    } else if (order && action !== "list") {
      const path = "/api/orders/" + encodeURIComponent(order.orderId) + "/" + action;
      if (action === "notify") {
        const { orderId, channel } = order;
        const result = await api.json(to, path, {
          orderId,
          channel,
          sign: await paySign(orderId, channel),
        });
        if (result.orderId !== orderId || result.status !== "paid") throw Error("回调结果待核实");
        orderInfo.set(result.duplicate ? "重复回调，未重复入账" : "沙箱支付成功");
      } else Order.parse(await api.json(to, path, {}));
    }
    orderList.set(await api.orders(to));
  } catch (e) {
    orderInfo.set(String(e));
  } finally {
    orderBusy.set(false);
  }
}
