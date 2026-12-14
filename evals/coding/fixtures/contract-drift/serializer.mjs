export function serializeInvoice(invoice) {
  // BUG: renamed totalCents -> totalAmountCents and dropped legacy key
  return {
    id: invoice.id,
    currency: invoice.currency ?? "USD",
    totalAmountCents: invoice.amountCents,
  };
}
