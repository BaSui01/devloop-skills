export function runBackfill(rows) {
  let cursor = 0;
  for (const row of rows) {
    if (row.id <= cursor) continue;
    cursor = row.id;
    if (row.locked) continue; // BUG: skips locked rows permanently once cursor advances
    if (!row.orgId) row.orgId = `org-${row.tenant}`;
  }
  return rows;
}
