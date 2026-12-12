import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";

@Injectable()
export class SocialService {
  constructor(private readonly database: DatabaseService, private readonly audit: AuditService) {}

  async upsertProfile(userId: string, input: { handle?: string | null; bio?: string | null; avatarUrl?: string | null; visibility?: "public" | "private" }) {
    const handle = input.handle?.trim().toLowerCase() || null;
    if (handle && !/^[a-z0-9_]{3,30}$/.test(handle)) {
      throw new BadRequestException("Handle must be 3–30 chars: lowercase letters, numbers, underscore.");
    }
    await this.database.query(
      `INSERT INTO social_profiles (user_id, handle, bio, avatar_url, visibility)
       VALUES ($1, $2, $3, $4, COALESCE($5, 'public'))
       ON CONFLICT (user_id) DO UPDATE SET
         handle = COALESCE(EXCLUDED.handle, social_profiles.handle),
         bio = COALESCE(EXCLUDED.bio, social_profiles.bio),
         avatar_url = COALESCE(EXCLUDED.avatar_url, social_profiles.avatar_url),
         visibility = COALESCE(EXCLUDED.visibility, social_profiles.visibility),
         updated_at = now()`,
      [userId, handle, input.bio?.trim() ?? null, input.avatarUrl?.trim() ?? null, input.visibility ?? null]
    );
    return this.getProfile(userId);
  }

  async getProfile(userId: string) {
    const result = await this.database.query(
      `SELECT sp.user_id, sp.handle, sp.bio, sp.avatar_url, sp.visibility, u.display_name
       FROM social_profiles sp
       JOIN users u ON u.id = sp.user_id
       WHERE sp.user_id = $1`,
      [userId]
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      const u = await this.database.query("SELECT id, display_name FROM users WHERE id = $1", [userId]);
      const ur = u.rows[0] as Record<string, unknown> | undefined;
      if (!ur) throw new NotFoundException("User not found.");
      return { userId, handle: null, bio: null, avatarUrl: null, visibility: "public", displayName: ur.display_name ?? null };
    }
    return {
      userId: row.user_id,
      handle: row.handle,
      bio: row.bio,
      avatarUrl: row.avatar_url,
      visibility: row.visibility,
      displayName: row.display_name ?? null
    };
  }

  async follow(followerId: string, followingId: string) {
    if (followerId === followingId) throw new BadRequestException("You cannot follow yourself.");
    await this.database.withTransaction(async (client) => {
      await this.lockPair(client, followerId, followingId);
      const exists = await client.query("SELECT 1 FROM users WHERE id = $1", [followingId]);
      if ((exists.rowCount ?? 0) === 0) throw new NotFoundException("User not found.");
      const blocked = await client.query(
        `SELECT 1 FROM social_blocks
         WHERE (blocker_user_id = $1 AND blocked_user_id = $2)
            OR (blocker_user_id = $2 AND blocked_user_id = $1)
         LIMIT 1`,
        [followerId, followingId]
      );
      if ((blocked.rowCount ?? 0) > 0) throw new ConflictException("You cannot follow an account connected to a block.");
      await client.query(
        "INSERT INTO social_follows (follower_user_id, following_user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [followerId, followingId]
      );
    });
    return { following: true };
  }

  async unfollow(followerId: string, followingId: string) {
    await this.database.query("DELETE FROM social_follows WHERE follower_user_id = $1 AND following_user_id = $2", [followerId, followingId]);
    return { following: false };
  }

  async block(blockerId: string, blockedId: string) {
    if (blockerId === blockedId) throw new BadRequestException("You cannot block yourself.");
    await this.database.withTransaction(async (client) => {
      await this.lockPair(client, blockerId, blockedId);
      const exists = await client.query("SELECT 1 FROM users WHERE id = $1", [blockedId]);
      if ((exists.rowCount ?? 0) === 0) throw new NotFoundException("User not found.");
      await client.query(
        "INSERT INTO social_blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [blockerId, blockedId]
      );
      await client.query(
        `DELETE FROM social_follows
         WHERE (follower_user_id = $1 AND following_user_id = $2)
            OR (follower_user_id = $2 AND following_user_id = $1)`,
        [blockerId, blockedId]
      );
    });
    return { blocked: true };
  }

  async unblock(blockerId: string, blockedId: string) {
    await this.database.query(
      "DELETE FROM social_blocks WHERE blocker_user_id = $1 AND blocked_user_id = $2",
      [blockerId, blockedId]
    );
    return { blocked: false };
  }

  async reportPost(reporterId: string, postId: string, reason: string, details?: string) {
    const normalizedReason = reason.trim();
    const normalizedDetails = details?.trim() || null;
    if (!new Set(["spam", "harassment", "hate", "misinformation", "unsafe", "other"]).has(normalizedReason)) {
      throw new BadRequestException("Choose a valid report reason.");
    }
    if (normalizedDetails && normalizedDetails.length > 500) throw new BadRequestException("Report details must be at most 500 characters.");
    return this.database.withTransaction(async (client) => {
      const post = await client.query<{ author_user_id: string; is_hidden: boolean }>(
        "SELECT author_user_id, is_hidden FROM social_posts WHERE id = $1 FOR SHARE",
        [postId]
      );
      const row = post.rows[0];
      if (!row || row.is_hidden) throw new NotFoundException("Post not found.");
      if (row.author_user_id === reporterId) throw new BadRequestException("You cannot report your own post.");
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO social_reports (reporter_user_id, post_id, reported_user_id, reason, details)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (reporter_user_id, post_id) DO NOTHING
         RETURNING id`,
        [reporterId, postId, row.author_user_id, normalizedReason, normalizedDetails]
      );
      return { submitted: (inserted.rowCount ?? 0) > 0, alreadyReported: (inserted.rowCount ?? 0) === 0 };
    });
  }

  async listReports(limit: number, offset: number, status: "open" | "resolved" | "dismissed" = "open") {
    const lim = Math.min(Math.max(limit, 1), 100);
    const off = Math.max(offset, 0);
    const result = await this.database.query<{
      id: string; post_id: string; reported_user_id: string; reporter_user_id: string; reason: string;
      details: string | null; status: string; created_at: Date; post_body: string | null;
    }>(
      `SELECT r.id, r.post_id, r.reported_user_id, r.reporter_user_id, r.reason, r.details, r.status, r.created_at, p.body AS post_body
       FROM social_reports r
       LEFT JOIN social_posts p ON p.id = r.post_id
       WHERE r.status = $1
       ORDER BY r.created_at ASC
       LIMIT $2 OFFSET $3`,
      [status, lim, off]
    );
    return { items: result.rows.map((row) => ({
      id: row.id,
      postId: row.post_id,
      reportedUserId: row.reported_user_id,
      reporterUserId: row.reporter_user_id,
      reason: row.reason,
      details: row.details,
      status: row.status,
      postBody: row.post_body,
      createdAt: row.created_at.toISOString()
    })) };
  }

  async moderateReport(
    moderatorId: string,
    reportId: string,
    decision: "hide_post" | "dismiss",
    note: string | undefined,
    requestId: string | null
  ) {
    const normalizedNote = note?.trim() || null;
    if (normalizedNote && normalizedNote.length > 500) throw new BadRequestException("Moderation notes must be at most 500 characters.");
    await this.database.withTransaction(async (client) => {
      const reportResult = await client.query<{ id: string; post_id: string; status: string }>(
        "SELECT id, post_id, status FROM social_reports WHERE id = $1 FOR UPDATE",
        [reportId]
      );
      const report = reportResult.rows[0];
      if (!report) throw new NotFoundException("Report not found.");
      if (report.status !== "open") throw new ConflictException("This report has already been reviewed.");
      if (decision === "hide_post") {
        const hidden = await client.query(
          "UPDATE social_posts SET is_hidden = true, hidden_reason = $2, updated_at = now() WHERE id = $1",
          [report.post_id, normalizedNote ?? "Removed by moderation"]
        );
        if ((hidden.rowCount ?? 0) === 0) throw new NotFoundException("Reported post not found.");
      }
      await client.query(
        `UPDATE social_reports
         SET status = $2, reviewed_by = $3, review_note = $4, reviewed_at = now(), updated_at = now()
         WHERE id = $1`,
        [report.id, decision === "hide_post" ? "resolved" : "dismissed", moderatorId, normalizedNote]
      );
      await this.audit.record({
        actorUserId: moderatorId,
        action: decision === "hide_post" ? "social.report_post_hidden" : "social.report_dismissed",
        entityType: "social_report",
        entityId: report.id,
        requestId,
        metadata: { postId: report.post_id, decision, note: normalizedNote }
      }, client);
    });
    return { id: reportId, status: decision === "hide_post" ? "resolved" : "dismissed" };
  }

  async createPost(userId: string, body: string) {
    const text = body.trim();
    if (text.length < 1 || text.length > 2000) throw new BadRequestException("Post must be 1–2000 characters.");
    const result = await this.database.query<{ id: string; created_at: Date }>(
      "INSERT INTO social_posts (author_user_id, body) VALUES ($1, $2) RETURNING id, created_at",
      [userId, text]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Post create failed.");
    return { id: row.id, createdAt: row.created_at.toISOString() };
  }

  async feed(userId: string, limit: number, offset: number) {
    const lim = Math.min(Math.max(limit, 1), 50);
    const off = Math.max(offset, 0);
    const result = await this.database.query<{
      id: string; author_user_id: string; body: string; created_at: Date; display_name: string | null; handle: string | null;
    }>(
      `SELECT p.id, p.author_user_id, p.body, p.created_at, u.display_name, sp.handle
       FROM social_posts p
       JOIN users u ON u.id = p.author_user_id
       LEFT JOIN social_profiles sp ON sp.user_id = p.author_user_id
       WHERE p.is_hidden = false
         AND p.visibility = 'public'
         AND COALESCE(sp.visibility, 'public') = 'public'
         AND NOT EXISTS (
           SELECT 1 FROM social_blocks b
           WHERE (b.blocker_user_id = p.author_user_id AND b.blocked_user_id = $3)
              OR (b.blocker_user_id = $3 AND b.blocked_user_id = p.author_user_id)
         )
       ORDER BY p.created_at DESC
       LIMIT $1 OFFSET $2`,
      [lim, off, userId]
    );
    return {
      items: result.rows.map((r) => ({
        id: r.id,
        authorUserId: r.author_user_id,
        authorName: r.display_name,
        authorHandle: r.handle,
        body: r.body,
        createdAt: r.created_at.toISOString()
      }))
    };
  }

  private async lockPair(client: PoolClient, firstUserId: string, secondUserId: string): Promise<void> {
    const pair = [firstUserId, secondUserId].sort().join(":");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`social-pair:${pair}`]);
  }
}
