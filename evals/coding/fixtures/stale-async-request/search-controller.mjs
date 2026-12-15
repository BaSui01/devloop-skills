export class SearchController {
  constructor(fetcher) {
    this.fetcher = fetcher;
    this.state = { query: "", items: [] };
  }

  async search(query) {
    const items = await this.fetcher(query);
    // BUG: slow earlier request overwrites state after newer request already resolved
    this.state = { query, items };
    return this.state;
  }
}
