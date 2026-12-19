import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcileOrders } from "../src/features/orders/payment.ts";

test("支付回执只保护匹配的订单，刷新可以补充入账时间", () => {
  const a = { orderId: "a", orderNo: "DD001", channel: "wechat", status: "paid", amountFen: 6911, flowerName: "玫瑰" } as const;
  const b = { ...a, orderId: "b", orderNo: "DD002", amountFen: 3599, status: "paying" } as const;
  const stale = reconcileOrders([a], [b, { ...a, status: "paying" }]);
  assert.deepEqual(stale, [b, a]);
  const fresh = { ...a, paidAt: "2026-12-19" };
  assert.deepEqual(reconcileOrders(stale, [b, fresh]), [b, fresh]);
});
