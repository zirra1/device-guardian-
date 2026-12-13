// Remembers the report for each recently run command, oldest first.
//
// If a report never reaches the server (network drop, laptop asleep), the
// server re-sends the command a few minutes later. For commands that
// shouldn't run twice, such as ALARM, the agent re-sends the saved report
// instead of running the command again.

export const MAX_ENTRIES = 50;

export class Journal {
  constructor(entries = []) {
    this.entries = Array.isArray(entries) ? entries.filter((e) => e && typeof e.id === "string" && e.report) : [];
  }

  get(commandId) {
    return this.entries.findLast((e) => e.id === commandId)?.report ?? null;
  }

  put(commandId, report) {
    this.entries = this.entries.filter((e) => e.id !== commandId);
    this.entries.push({ id: commandId, report });
    if (this.entries.length > MAX_ENTRIES) this.entries = this.entries.slice(-MAX_ENTRIES);
  }

  toJSON() {
    return this.entries;
  }
}
