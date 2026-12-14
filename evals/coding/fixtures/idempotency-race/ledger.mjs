export class Ledger {
  constructor() {
    this.balance = 0;
    this.chargedOps = new Map();
  }

  charge(opId, amount) {
    if (!opId || typeof amount !== "number" || amount <= 0) {
      throw new Error("Invalid charge input");
    }
    // BUG: ignores opId deduplication, charging twice on replay
    this.balance += amount;
    return { opId, amount, balance: this.balance, replayed: false };
  }
}
