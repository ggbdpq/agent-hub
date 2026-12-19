import type { Order } from "@shared/index";

export function matchesCashier(order: Order, paying: Order) {
  return (
    paying.orderId === order.orderId &&
    paying.orderNo === order.orderNo &&
    paying.amountFen === order.amountFen
  );
}

// 通知已确认入账后，较早发出的列表查询不能恢复付款入口。
export function reconcileOrders(previous: Order[], fresh: Order[]): Order[] {
  const paid = new Map(previous.filter((o) => o.status === "paid").map((o) => [o.orderId, o]));
  return fresh.map((o) => (o.status === "paid" ? o : (paid.get(o.orderId) ?? o)));
}
