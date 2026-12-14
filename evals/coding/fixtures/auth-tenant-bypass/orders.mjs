const orders = new Map([
  ["ord-1", { id: "ord-1", tenantId: "t-alpha", status: "pending" }],
]);

export function getOrder(id) {
  return orders.get(id) ?? null;
}

export function updateOrderStatus(actor, orderId, status) {
  const order = orders.get(orderId);
  if (!order) return { status: 404, error: "Not found" };
  // BUG: missing tenant isolation check
  order.status = status;
  return { status: 200, order: { ...order } };
}
