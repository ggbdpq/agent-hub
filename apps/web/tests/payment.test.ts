import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesCashier, reconcileOrders } from "../src/features/orders/payment.ts";

const a = {
  orderId: "a",
  orderNo: "DD001",
  channel: "wechat",
  status: "paid",
  amountFen: 6911,
  flowerName: "玫瑰",
} as const;

test("收银台只接受订单 ID、单号和整数分金额都匹配的回包", () => {
  const paying = { ...a, status: "paying" } as const;
  assert.ok(matchesCashier(a, paying));
  assert.ok(!matchesCashier(a, { ...paying, orderId: "b" }));
  assert.ok(!matchesCashier(a, { ...paying, orderNo: "DD002" }));
  assert.ok(!matchesCashier(a, { ...paying, amountFen: 6912 }));
});

test("支付回执只保护匹配的订单，刷新可以补充入账时间", () => {
  const b = { ...a, orderId: "b", orderNo: "DD002", amountFen: 3599, status: "paying" } as const;
  const stale = reconcileOrders([a], [b, { ...a, status: "paying" }]);
  assert.deepEqual(stale, [b, a]);
  const fresh = { ...a, paidAt: "2026-12-19" };
  assert.deepEqual(reconcileOrders(stale, [b, fresh]), [b, fresh]);
});
