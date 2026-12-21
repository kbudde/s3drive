import type { LatestEventIdProvider } from '@protontech/drive-sdk';

/**
 * Keeps the latest processed event id per tree scope in memory.
 *
 * A restart performs a full cache refresh instead of resuming from an event id.
 * Persisting these ids on the PVC is tracked in the session/cache ticket.
 */
export class MemoryEventIdProvider implements LatestEventIdProvider {
  private readonly ids = new Map<string, string>();

  async getLatestEventId(treeEventScopeId: string): Promise<string | null> {
    return this.ids.get(treeEventScopeId) ?? null;
  }

  async setLatestEventId(treeEventScopeId: string, eventId: string): Promise<void> {
    this.ids.set(treeEventScopeId, eventId);
  }
}
