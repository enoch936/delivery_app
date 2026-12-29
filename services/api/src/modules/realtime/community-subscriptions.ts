import type { CommunityRealtimeEvent } from "../communities/communities.service.js";

/**
 * Bounded per-room reorder buffer. Redis pub/sub from multiple API instances can
 * deliver events slightly out of order; clients receive strictly increasing
 * sequence numbers so a reconnect with `sinceSeq` can resume without gaps.
 */
export class CommunityEventOrderedQueue {
  private readonly pending = new Map<number, CommunityRealtimeEvent>();
  private lastSeq: number;
  private readonly maxPending: number;

  constructor(lastSeq = 0, maxPending = 128) {
    this.lastSeq = lastSeq;
    this.maxPending = maxPending;
  }

  get cursor(): number { return this.lastSeq; }

  push(event: CommunityRealtimeEvent): CommunityRealtimeEvent[] {
    if (event.seq <= this.lastSeq || this.pending.has(event.seq)) return [];
    this.pending.set(event.seq, event);
    if (this.pending.size > this.maxPending) {
      const oldest = Math.min(...this.pending.keys());
      if (oldest > this.lastSeq + 1) this.pending.delete(oldest);
    }
    const ready: CommunityRealtimeEvent[] = [];
    while (this.pending.has(this.lastSeq + 1)) {
      const next = this.pending.get(this.lastSeq + 1)!;
      this.pending.delete(this.lastSeq + 1);
      this.lastSeq = next.seq;
      ready.push(next);
    }
    return ready;
  }
}

export function communityRoomKey(communityId: string, channelId: string | null): string {
  return `${communityId}:${channelId ?? "group"}`;
}

export type CommunityTypingPayload = Readonly<{
  communityId: string;
  channelId: string | null;
  actorUserId: string;
}>;

export function parseCommunityTypingPayload(payload: unknown): CommunityTypingPayload | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Record<string, unknown>;
  if (typeof value.communityId !== "string" || typeof value.actorUserId !== "string") return null;
  if (value.channelId !== null && value.channelId !== undefined && typeof value.channelId !== "string") return null;
  return {
    communityId: value.communityId,
    channelId: typeof value.channelId === "string" ? value.channelId : null,
    actorUserId: value.actorUserId
  };
}

export function communityTypingSocketMessage(payload: unknown): { type: "community.typing"; data: CommunityTypingPayload } | null {
  const data = parseCommunityTypingPayload(payload);
  return data ? { type: "community.typing", data } : null;
}
