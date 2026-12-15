export class McpToolDispatcher {
  constructor() {
    this.created = [];
  }

  invoke(args) {
    // BUG: does not validate required fields or deduplicate repeated idempotencyKey
    const rec = { id: this.created.length + 1, title: args.title, key: args.idempotencyKey };
    this.created.push(rec);
    return { isError: false, record: rec };
  }
}
