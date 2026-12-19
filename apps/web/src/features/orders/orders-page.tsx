import { useCallback, useEffect, useRef, useState } from "react";
import { matchesCashier, reconcileOrders } from "./payment";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { listOrders, openCashier, payNotify, sandboxSign } from "@/services/orders";
import type { Order } from "@shared/index";
import { toast } from "sonner";

/**
 * 订单与支付沙箱页
 *
 * 流程：下单（created）→ 收银台（paying）→ 支付成功 → 模拟平台异步回调（验签+幂等）→ paid。
 * 支付回调签名由沙箱推导（真实场景为微信/支付宝服务器带平台签名回调商户）。
 */

const STATUS_META: Record<
  Order["status"],
  { label: string; tone: "secondary" | "default" | "outline" | "destructive" }
> = {
  created: { label: "待支付", tone: "secondary" },
  paying: { label: "支付中", tone: "default" },
  paid: { label: "已支付", tone: "outline" },
  closed: { label: "已关闭", tone: "destructive" },
};

const CHANNEL_LABEL = { wechat: "微信支付", alipay: "支付宝" } as const;

interface CashierState {
  orderId: string;
  phase: "ready" | "sending" | "unknown" | "duplicate";
}

export function OrdersPage() {
  const returnRow = useRef<HTMLElement | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [cashier, setCashier] = useState<CashierState | null>(null);

  const [refreshFailed, setRefreshFailed] = useState(false);
  const order = orders.find((o) => o.orderId === cashier?.orderId);

  const refresh = useCallback(async () => {
    try {
      const fresh = await listOrders();
      setOrders((previous) => reconcileOrders(previous, fresh));
      setRefreshFailed(false);
      return fresh;
    } catch {
      setRefreshFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const openPayDialog = async (order: Order) => {
    try {
      const paying = await openCashier(order.orderId);
      if (!matchesCashier(order, paying)) {
        throw new Error("收银台订单或金额不匹配，请重新查询");
      }
      setOrders((list) =>
        list.map((o) => (o.orderId === paying.orderId && o.status !== "paid" ? paying : o)),
      );
      if (paying.status === "closed") throw new Error("该订单已关闭");
      setCashier({ orderId: paying.orderId, phase: "ready" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const confirmPay = async () => {
    if (!cashier || !order || order.status !== "paying" || cashier.phase !== "ready") return;
    const pending: CashierState = { orderId: order.orderId, phase: "sending" };
    setCashier(pending);
    try {
      const sign = await sandboxSign(order.orderId, order.channel);
      const result = await payNotify(order.orderId, order.channel, sign);
      setOrders((list) =>
        list.map((o) => (o.orderId === result.orderId ? { ...o, status: result.status } : o)),
      );
      setCashier((current) =>
        current === pending
          ? { ...pending, phase: result.duplicate ? "duplicate" : "ready" }
          : current,
      );
      await refresh();
    } catch {
      setCashier((current) => (current === pending ? { ...pending, phase: "unknown" } : current));
    }
  };

  const verify = async () => {
    const fresh = await refresh();
    if (cashier && fresh?.some((o) => o.orderId === cashier.orderId && o.status === "paying")) {
      setCashier((current) => (current === cashier ? { ...cashier, phase: "ready" } : current));
    }
  };

  return (
    <div className="mx-auto h-full w-full max-w-2xl space-y-4 overflow-y-auto p-5">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">订单支付（沙箱）</CardTitle>
          <p className="text-sm text-muted-foreground">
            从对话里的推荐卡片下单；本页完成"收银台 → 异步回调 → 幂等入账"全流程模拟。
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {refreshFailed && (
            <div role="alert" className="text-sm">
              订单列表刷新失败，已确认的支付结果保留。
              <Button size="sm" variant="outline" onClick={refresh}>
                重新查询订单
              </Button>
            </div>
          )}
          {!refreshFailed && orders.length === 0 && (
            <p className="text-sm text-muted-foreground">
              还没有订单——去「花语顾问」拿一份推荐，点卡片上的「下单」。
            </p>
          )}
          {orders.map((order) => (
            <div
              key={order.orderId}
              tabIndex={-1}
              className="flex flex-wrap items-center gap-3 rounded-lg border p-3"
            >
              <div className="min-w-0 basis-full sm:flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm font-medium [overflow-wrap:anywhere]">{order.flowerName}</span>
                  <Badge variant={STATUS_META[order.status].tone}>
                    {STATUS_META[order.status].label}
                  </Badge>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{CHANNEL_LABEL[order.channel]}</span>
                  <span>·</span>
                  <span className="font-mono">单号 {order.orderNo}</span>
                  {order.paidAt && (
                    <>
                      <span>·</span>
                      <span>{order.paidAt}</span>
                    </>
                  )}
                </div>
              </div>
              <span className="text-sm font-semibold">¥{(order.amountFen / 100).toFixed(2)}</span>
              {(order.status === "created" || order.status === "paying") && (
                <Button
                  size="sm"
                  onClick={(event) => {
                    returnRow.current = event.currentTarget.parentElement;
                    void openPayDialog(order);
                  }}
                >
                  {order.status === "paying" ? "继续支付" : "去支付"}
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {/* 模拟收银台 */}
      <Dialog open={!!order} onOpenChange={(open) => !open && setCashier(null)}>
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const row = returnRow.current;
            (row?.querySelector("button") ?? row)?.focus();
          }}
        >
          {cashier && order && (
            <>
              <DialogHeader>
                <DialogTitle>{CHANNEL_LABEL[order.channel]} · 沙箱收银台</DialogTitle>
                <DialogDescription>单号 {order.orderNo} · 仅模拟支付</DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="rounded-lg border p-4 text-center">
                  <p className="text-xs text-muted-foreground">支付金额</p>
                  <p className="text-2xl font-semibold">¥{(order.amountFen / 100).toFixed(2)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{order.flowerName}</p>
                </div>
                {order.status === "closed" ? (
                  <p>该订单已关闭</p>
                ) : order.status !== "paid" && cashier.phase === "unknown" ? (
                  <div role="alert" className="space-y-2 text-sm">
                    <p>
                      {refreshFailed
                        ? "查询失败，请重新查询。"
                        : "支付结果待核实，请先查询原订单。"}
                    </p>
                    <Button onClick={verify}>查询支付结果</Button>
                  </div>
                ) : order.status !== "paid" ? (
                  <Button
                    className="w-full"
                    disabled={cashier.phase === "sending"}
                    onClick={() => void confirmPay()}
                  >
                    {cashier.phase === "sending" ? "支付中…" : "模拟支付成功"}
                  </Button>
                ) : (
                  <div className="space-y-2 text-center text-sm">
                    <p className="font-medium text-emerald-600">
                      {cashier.phase === "duplicate"
                        ? "该订单已支付（本次为重复回调，已幂等处理）"
                        : "支付成功"}
                    </p>
                    <Button variant="outline" className="w-full" onClick={() => setCashier(null)}>
                      完成
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
