import { EventEmitter } from "node:events";

export type SocialRealtimeEvent =
  | { type: "post.created"; postId: string; actorUserId: string }
  | { type: "post.updated"; postId: string; actorUserId: string }
  | { type: "post.deleted"; postId: string; actorUserId: string }
  | { type: "post.stats"; postId: string; actorUserId: string; likeCount?: number; commentCount?: number; shareCount?: number; repostCount?: number; viewerLiked?: boolean; viewerBookmarked?: boolean; viewerReposted?: boolean }
  | { type: "comment.created"; postId: string; actorUserId: string; comment: Record<string, unknown> }
  | { type: "comment.updated"; postId: string; actorUserId: string; commentId: string; body: string; editedAt: string }
  | { type: "comment.deleted"; postId: string; actorUserId: string; commentId: string }
  | { type: "comment.reaction"; postId: string; actorUserId: string; commentId: string; reactionCount: number }
  | { type: "follow.changed"; actorUserId: string; accountType: "user" | "merchant" | "business"; accountId: string; following: boolean; status: "pending" | "accepted" | "declined" | null; followerCount: number; followingCount: number }
  | { type: "community.join.changed"; communityId: string; actorUserId: string; memberUserId: string; status: "pending" | "active" | "declined" | "left" }
  | { type: "profile.avatar.updated"; actorUserId: string; userId: string; avatarUrl: string | null; updatedAt: string }
  | { type: "merchant.profile.updated"; actorUserId: string; merchantId: string; logoUrl?: string | null; coverImageUrl?: string | null; displayName?: string; updatedAt: string };

export class SocialEvents {
  readonly origin = Math.random().toString(36).slice(2);
  readonly emitter = new EventEmitter();
  constructor() { this.emitter.setMaxListeners(1000); }
  emitLocal(event: SocialRealtimeEvent): void { this.emitter.emit("event", event); }
  on(listener: (event: SocialRealtimeEvent) => void): () => void {
    this.emitter.on("event", listener);
    return () => this.emitter.off("event", listener);
  }
}
