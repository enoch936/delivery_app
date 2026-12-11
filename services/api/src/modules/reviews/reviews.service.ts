import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { DatabaseService } from "../../database/database.service.js";
import type {
  CreateReviewInput,
  LegacyCreateReviewInput,
  ReviewAuthorRole,
  ReviewSubjectType
} from "./reviews.types.js";

type QueryFn = (text: string, values?: readonly unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;

type OrderRow = {
  id: string;
  order_number: string;
  user_id: string;
  merchant_id: string;
  courier_user_id: string | null;
  status: string;
  merchant_name: string;
  merchant_logo_url: string | null;
};

type SubjectTarget = {
  subjectType: ReviewSubjectType;
  subjectUserId: string | null;
  subjectMerchantId: string | null;
};

const ALLOWED_SUBJECTS: Record<ReviewAuthorRole, ReviewSubjectType[]> = {
  customer: ["merchant", "courier"],
  merchant: ["customer", "courier"],
  courier: ["customer", "merchant"]
};

@Injectable()
export class ReviewsService {
  constructor(private readonly database: DatabaseService) {}

  async create(userId: string, input: CreateReviewInput | LegacyCreateReviewInput) {
    if ("subjectType" in input) {
      return this.database.withTransaction((client) => this.createWithin(client.query.bind(client) as unknown as QueryFn, userId, input));
    }
    return this.createLegacy(userId, input);
  }

  private async createLegacy(userId: string, input: LegacyCreateReviewInput) {
    return this.database.withTransaction(async (client) => {
      const query = client.query.bind(client) as unknown as QueryFn;
      const order = await this.loadOrder(query, input.orderId);
      const role = await this.resolveAuthorRole(query, order, userId);
      if (role !== "customer") throw new ForbiddenException("Only the customer can submit a combined order review.");
      this.assertDelivered(order);
      const merchantResult = await this.insertReview(query, {
        orderId: order.id,
        authorUserId: userId,
        authorRole: role,
        target: { subjectType: "merchant", subjectUserId: null, subjectMerchantId: order.merchant_id },
        rating: input.merchantRating,
        comment: input.comment
      });
      let createdAt: string | null = merchantResult?.createdAt ?? null;

      const courierUserId = await this.resolveCourierUserId(query, order);
      if (input.courierRating !== null && courierUserId) {
        const courierResult = await this.insertReview(query, {
          orderId: order.id,
          authorUserId: userId,
          authorRole: role,
          target: { subjectType: "courier", subjectUserId: courierUserId, subjectMerchantId: null },
          rating: input.courierRating,
          comment: input.comment
        });
        createdAt = createdAt ?? courierResult?.createdAt ?? null;
      }
      return { id: merchantResult?.id ?? null, createdAt, subjectType: "merchant" as const };
    });
  }

  private async createWithin(query: QueryFn, userId: string, input: CreateReviewInput) {
    const order = await this.loadOrder(query, input.orderId);
    this.assertDelivered(order);
    const role = await this.resolveAuthorRole(query, order, userId);
    if (!ALLOWED_SUBJECTS[role].includes(input.subjectType)) {
      throw new ForbiddenException(`A ${role} cannot review the ${input.subjectType} for this order.`);
    }
    const target = await this.resolveTarget(query, order, input.subjectType);
    if (input.subjectType !== "merchant" && !target.subjectUserId) {
      throw new ConflictException("There is no courier assigned to this order to review.");
    }
    const inserted = await this.insertReview(query, {
      orderId: order.id,
      authorUserId: userId,
      authorRole: role,
      target,
      rating: input.rating,
      comment: input.comment
    });
    return { id: inserted?.id ?? null, createdAt: inserted?.createdAt ?? null, subjectType: input.subjectType };
  }

  private async insertReview(
    query: QueryFn,
    input: Readonly<{
      orderId: string;
      authorUserId: string;
      authorRole: ReviewAuthorRole;
      target: SubjectTarget;
      rating: number;
      comment: string | null;
    }>
  ) {
    const result = await query(
      `INSERT INTO party_reviews
         (order_id, author_user_id, author_role, subject_type, subject_user_id, subject_merchant_id, rating, comment)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT DO NOTHING
       RETURNING id, created_at`,
      [
        input.orderId,
        input.authorUserId,
        input.authorRole,
        input.target.subjectType,
        input.target.subjectUserId,
        input.target.subjectMerchantId,
        input.rating,
        input.comment
      ]
    );
    const row = result.rows[0] as { id: string; created_at: Date } | undefined;
    if (!row) throw new ConflictException("You have already reviewed this party for the order.");
    await this.refreshSubjectAggregate(query, input.target);
    return { id: row.id, createdAt: row.created_at.toISOString() };
  }

  async orderContext(userId: string, orderId: string) {
    const query: QueryFn = (text, values) => this.database.query(text, values);
    const order = await this.loadOrder(query, orderId);
    const role = await this.resolveAuthorRole(query, order, userId);
    const courierUserId = await this.resolveCourierUserId(query, order);
    const existing = await query(
      `SELECT id, subject_type, subject_user_id, subject_merchant_id, rating, comment, created_at
         FROM party_reviews WHERE order_id = $1 AND author_role = $2`,
      [order.id, role]
    );
    const bySubject = new Map<string, { id: string; rating: number; comment: string | null; createdAt: string }>();
    for (const row of existing.rows) {
      bySubject.set(this.targetKey(row.subject_type, row.subject_user_id, row.subject_merchant_id), {
        id: row.id as string,
        rating: row.rating as number,
        comment: row.comment as string | null,
        createdAt: (row.created_at as Date).toISOString()
      });
    }
    const subjectTypes = ALLOWED_SUBJECTS[role];
    const targets = [] as Array<{
      subjectType: ReviewSubjectType;
      subjectId: string | null;
      name: string | null;
      avatarUrl: string | null;
      role: ReviewSubjectType;
      ratingAverage: number;
      ratingCount: number;
      canReview: boolean;
      reviewId: string | null;
      rating: number | null;
      comment: string | null;
      reviewedAt: string | null;
    }>;
    for (const subjectType of subjectTypes) {
      const target = await this.resolveTarget(query, order, subjectType);
      if (subjectType !== "merchant" && !target.subjectUserId) continue;
      const profile = await this.subjectProfile(query, target);
      const review = bySubject.get(this.targetKey(subjectType, target.subjectUserId, target.subjectMerchantId)) ?? null;
      targets.push({
        subjectType,
        subjectId: subjectType === "merchant" ? target.subjectMerchantId : target.subjectUserId,
        name: profile.name,
        avatarUrl: profile.avatarUrl,
        role: subjectType,
        ratingAverage: profile.ratingAverage,
        ratingCount: profile.ratingCount,
        canReview: order.status === "DELIVERED" && review === null,
        reviewId: review?.id ?? null,
        rating: review?.rating ?? null,
        comment: review?.comment ?? null,
        reviewedAt: review?.createdAt ?? null
      });
    }
    const participants = await this.orderParticipants(query, order, courierUserId);
    const reviews = await this.orderReviews(query, order.id);
    return {
      orderId: order.id,
      orderNumber: order.order_number,
      status: order.status,
      authorRole: role,
      canReview: targets.some((target) => target.canReview),
      targets,
      participants,
      reviews
    };
  }

  async pending(userId: string) {
    const query: QueryFn = (text, values) => this.database.query(text, values);
    const orders = await query(
      `SELECT DISTINCT o.id, o.order_number, o.merchant_id, o.user_id, o.courier_user_id, o.status,
              COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name, m.logo_url AS merchant_logo_url
         FROM orders o
         JOIN merchants m ON m.id = o.merchant_id
         LEFT JOIN merchant_members mm ON mm.merchant_id = o.merchant_id AND mm.user_id = $1 AND mm.is_active = true
         LEFT JOIN delivery_assignments da ON da.order_id = o.id AND da.courier_user_id = $1 AND da.status = 'delivered'
        WHERE o.status = 'DELIVERED' AND (o.user_id = $1 OR mm.user_id IS NOT NULL OR da.id IS NOT NULL)
        ORDER BY o.id DESC LIMIT 25`,
      [userId]
    );
    const items = [] as Array<{
      orderId: string;
      orderNumber: string;
      merchantName: string;
      status: string;
      authorRole: ReviewAuthorRole;
      targets: Array<{ subjectType: ReviewSubjectType; name: string | null; avatarUrl: string | null }>;
    }>;
    for (const row of orders.rows as OrderRow[]) {
      const order = row;
      try {
        const context = await this.orderContext(userId, order.id);
        const pendingTargets = context.targets.filter((target) => target.canReview);
        if (pendingTargets.length === 0) continue;
        items.push({
          orderId: order.id,
          orderNumber: order.order_number,
          merchantName: order.merchant_name,
          status: order.status,
          authorRole: context.authorRole,
          targets: pendingTargets.map((target) => ({ subjectType: target.subjectType, name: target.name, avatarUrl: target.avatarUrl }))
        });
      } catch {
        continue;
      }
    }
    return { items };
  }

  async mine(userId: string) {
    const query: QueryFn = (text, values) => this.database.query(text, values);
    const result = await query(
      `SELECT pr.*, o.order_number,
              COALESCE(su.display_name, m.display_name) AS subject_name,
              COALESCE(su.avatar_url, m.logo_url) AS subject_avatar_url
         FROM party_reviews pr
         JOIN orders o ON o.id = pr.order_id
         LEFT JOIN users su ON su.id = pr.subject_user_id
         LEFT JOIN merchants m ON m.id = pr.subject_merchant_id
        WHERE pr.author_user_id = $1 ORDER BY pr.created_at DESC`,
      [userId]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string,
        orderId: row.order_id as string,
        orderNumber: row.order_number as string,
        authorRole: row.author_role as ReviewAuthorRole,
        subjectType: row.subject_type as ReviewSubjectType,
        subjectName: row.subject_name as string | null,
        subjectAvatarUrl: row.subject_avatar_url as string | null,
        rating: row.rating as number,
        comment: row.comment as string | null,
        createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async forOrder(userId: string, orderId: string) {
    return this.orderContext(userId, orderId);
  }

  async forMerchant(merchantId: string, limit: number, offset: number) {
    return this.aggregateFor({
      where: "pr.subject_type = 'merchant' AND pr.subject_merchant_id = $1",
      params: [merchantId],
      limit,
      offset
    });
  }

  async forUser(userId: string, limit: number, offset: number) {
    return this.aggregateFor({
      where: "pr.subject_user_id = $1 AND pr.subject_type IN ('customer','courier')",
      params: [userId],
      limit,
      offset
    });
  }

  private async aggregateFor(input: Readonly<{ where: string; params: unknown[]; limit: number; offset: number }>) {
    const summary = await this.database.query<{ average: string; count: number; distribution: Record<string, unknown> | null }>(
      `SELECT COALESCE(round(sum(pr.rating * pr.cnt)::numeric / NULLIF(sum(pr.cnt), 0), 2), 0)::text AS average,
              COALESCE(sum(pr.cnt), 0)::int AS count,
              jsonb_object_agg(pr.rating, pr.cnt) AS distribution
         FROM (
           SELECT pr.rating, count(*)::int AS cnt
             FROM party_reviews pr
            WHERE ${input.where} AND pr.is_hidden = false
            GROUP BY pr.rating
         ) pr`,
      input.params
    );
    const items = await this.database.query(
      `SELECT pr.id, pr.order_id, pr.author_role, pr.subject_type, pr.rating, pr.comment, pr.created_at,
              au.display_name AS author_name, au.avatar_url AS author_avatar_url,
              COALESCE(su.display_name, m.display_name) AS subject_name,
              COALESCE(su.avatar_url, m.logo_url) AS subject_avatar_url, o.order_number
         FROM party_reviews pr
         JOIN orders o ON o.id = pr.order_id
         JOIN users au ON au.id = pr.author_user_id
         LEFT JOIN users su ON su.id = pr.subject_user_id
         LEFT JOIN merchants m ON m.id = pr.subject_merchant_id
        WHERE ${input.where} AND pr.is_hidden = false
        ORDER BY pr.created_at DESC LIMIT $${input.params.length + 1} OFFSET $${input.params.length + 2}`,
      [...input.params, input.limit, input.offset]
    );
    const distribution: Record<string, number> = {};
    const raw = summary.rows[0]?.distribution;
    if (raw && typeof raw === "object") {
      for (const [key, value] of Object.entries(raw)) distribution[key] = Number(value);
    }
    return {
      average: Number(summary.rows[0]?.average ?? 0),
      count: summary.rows[0]?.count ?? 0,
      distribution,
      items: items.rows.map((row) => ({
        id: row.id as string,
        orderId: row.order_id as string,
        orderNumber: row.order_number as string,
        authorRole: row.author_role as ReviewAuthorRole,
        subjectType: row.subject_type as ReviewSubjectType,
        authorName: row.author_name as string | null,
        authorAvatarUrl: row.author_avatar_url as string | null,
        subjectName: row.subject_name as string | null,
        subjectAvatarUrl: row.subject_avatar_url as string | null,
        rating: row.rating as number,
        comment: row.comment as string | null,
        createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async remove(userId: string, reviewId: string) {
    return this.database.withTransaction(async (client) => {
      const query = client.query.bind(client) as unknown as QueryFn;
      const result = await query(
        "DELETE FROM party_reviews WHERE id = $1 AND author_user_id = $2 RETURNING subject_type, subject_user_id, subject_merchant_id",
        [reviewId, userId]
      );
      const row = result.rows[0];
      if (!row) throw new ForbiddenException("Review not found.");
      await this.refreshSubjectAggregate(query, {
        subjectType: row.subject_type as ReviewSubjectType,
        subjectUserId: row.subject_user_id as string | null,
        subjectMerchantId: row.subject_merchant_id as string | null
      });
      return { deleted: true };
    });
  }

  private async orderReviews(query: QueryFn, orderId: string) {
    const result = await query(
      `SELECT pr.id, pr.author_role, pr.subject_type, pr.rating, pr.comment, pr.created_at,
              au.display_name AS author_name, au.avatar_url AS author_avatar_url,
              COALESCE(su.display_name, m.display_name) AS subject_name,
              COALESCE(su.avatar_url, m.logo_url) AS subject_avatar_url
         FROM party_reviews pr
         JOIN users au ON au.id = pr.author_user_id
         LEFT JOIN users su ON su.id = pr.subject_user_id
         LEFT JOIN merchants m ON m.id = pr.subject_merchant_id
        WHERE pr.order_id = $1 AND pr.is_hidden = false
        ORDER BY pr.created_at DESC`,
      [orderId]
    );
    return result.rows.map((row) => ({
      id: row.id as string,
      authorRole: row.author_role as ReviewAuthorRole,
      subjectType: row.subject_type as ReviewSubjectType,
      authorName: row.author_name as string | null,
      authorAvatarUrl: row.author_avatar_url as string | null,
      subjectName: row.subject_name as string | null,
      subjectAvatarUrl: row.subject_avatar_url as string | null,
      rating: row.rating as number,
      comment: row.comment as string | null,
      createdAt: (row.created_at as Date).toISOString()
    }));
  }

  private async orderParticipants(query: QueryFn, order: OrderRow, courierUserId: string | null) {
    const participants: Array<{ id: string; role: ReviewAuthorRole; name: string | null; avatarUrl: string | null }> = [];
    const customer = await query("SELECT display_name, avatar_url FROM users WHERE id = $1", [order.user_id]);
    participants.push({
      id: order.user_id,
      role: "customer",
      name: (customer.rows[0]?.display_name as string | null) ?? null,
      avatarUrl: (customer.rows[0]?.avatar_url as string | null) ?? null
    });
    const merchant = await query("SELECT display_name, logo_url FROM merchants WHERE id = $1", [order.merchant_id]);
    participants.push({
      id: order.merchant_id,
      role: "merchant",
      name: (merchant.rows[0]?.display_name as string | null) ?? null,
      avatarUrl: (merchant.rows[0]?.logo_url as string | null) ?? null
    });
    if (courierUserId) {
      const courier = await query(
        `SELECT u.display_name, COALESCE(u.avatar_url, cp.avatar_url) AS avatar_url
           FROM users u LEFT JOIN courier_profiles cp ON cp.user_id = u.id WHERE u.id = $1`,
        [courierUserId]
      );
      participants.push({
        id: courierUserId,
        role: "courier",
        name: (courier.rows[0]?.display_name as string | null) ?? null,
        avatarUrl: (courier.rows[0]?.avatar_url as string | null) ?? null
      });
    }
    return participants;
  }

  private async subjectProfile(query: QueryFn, target: SubjectTarget) {
    if (target.subjectType === "merchant") {
      const result = await query("SELECT display_name, logo_url, rating_average, rating_count FROM merchants WHERE id = $1", [
        target.subjectMerchantId
      ]);
      const row = result.rows[0];
      return {
        name: (row?.display_name as string | null) ?? null,
        avatarUrl: (row?.logo_url as string | null) ?? null,
        ratingAverage: Number(row?.rating_average ?? 0),
        ratingCount: Number(row?.rating_count ?? 0)
      };
    }
    if (target.subjectType === "courier") {
      const result = await query(
        `SELECT u.display_name, COALESCE(u.avatar_url, cp.avatar_url) AS avatar_url, cp.rating_average,
                (SELECT count(*)::int FROM party_reviews pr WHERE pr.subject_type = 'courier' AND pr.subject_user_id = u.id AND pr.is_hidden = false) AS rating_count
           FROM users u LEFT JOIN courier_profiles cp ON cp.user_id = u.id WHERE u.id = $1`,
        [target.subjectUserId]
      );
      const row = result.rows[0];
      return {
        name: (row?.display_name as string | null) ?? null,
        avatarUrl: (row?.avatar_url as string | null) ?? null,
        ratingAverage: Number(row?.rating_average ?? 0),
        ratingCount: Number(row?.rating_count ?? 0)
      };
    }
    const result = await query("SELECT display_name, avatar_url, rating_average, rating_count FROM users WHERE id = $1", [
      target.subjectUserId
    ]);
    const row = result.rows[0];
    return {
      name: (row?.display_name as string | null) ?? null,
      avatarUrl: (row?.avatar_url as string | null) ?? null,
      ratingAverage: Number(row?.rating_average ?? 0),
      ratingCount: Number(row?.rating_count ?? 0)
    };
  }

  private async resolveTarget(query: QueryFn, order: OrderRow, subjectType: ReviewSubjectType): Promise<SubjectTarget> {
    if (subjectType === "merchant") {
      return { subjectType, subjectUserId: null, subjectMerchantId: order.merchant_id };
    }
    if (subjectType === "customer") {
      return { subjectType, subjectUserId: order.user_id, subjectMerchantId: null };
    }
    const courierUserId = await this.resolveCourierUserId(query, order);
    return { subjectType, subjectUserId: courierUserId, subjectMerchantId: null };
  }

  private async resolveCourierUserId(query: QueryFn, order: OrderRow): Promise<string | null> {
    const result = await query(
      `SELECT courier_user_id FROM delivery_assignments
        WHERE order_id = $1 AND status IN ('accepted','arrived_pickup','picked_up','delivered')
        ORDER BY created_at DESC LIMIT 1`,
      [order.id]
    );
    return (result.rows[0]?.courier_user_id as string | null) ?? order.courier_user_id ?? null;
  }

  private async resolveAuthorRole(query: QueryFn, order: OrderRow, userId: string): Promise<ReviewAuthorRole> {
    if (order.user_id === userId) return "customer";
    const membership = await query("SELECT 1 FROM merchant_members WHERE merchant_id = $1 AND user_id = $2 AND is_active = true", [
      order.merchant_id,
      userId
    ]);
    if ((membership.rowCount ?? 0) > 0) return "merchant";
    const courierUserId = await this.resolveCourierUserId(query, order);
    if (courierUserId === userId) return "courier";
    throw new ForbiddenException("You are not a participant in this order.");
  }

  private async loadOrder(query: QueryFn, orderId: string): Promise<OrderRow> {
    const result = await query(
      `SELECT o.id, o.order_number, o.user_id, o.merchant_id, o.courier_user_id, o.status,
              COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name, m.logo_url AS merchant_logo_url
         FROM orders o JOIN merchants m ON m.id = o.merchant_id WHERE o.id = $1`,
      [orderId]
    );
    const order = result.rows[0] as OrderRow | undefined;
    if (!order) throw new NotFoundException("Order not found.");
    return order;
  }

  private assertDelivered(order: OrderRow): void {
    if (order.status !== "DELIVERED") throw new ConflictException("Only delivered orders can be reviewed.");
  }

  private async refreshSubjectAggregate(query: QueryFn, target: SubjectTarget): Promise<void> {
    if (target.subjectType === "merchant" && target.subjectMerchantId) {
      await query(
        `UPDATE merchants m SET
           rating_average = COALESCE((SELECT round(avg(pr.rating)::numeric,2) FROM party_reviews pr
             WHERE pr.subject_type = 'merchant' AND pr.subject_merchant_id = $1 AND pr.is_hidden = false), 0),
           rating_count = (SELECT count(*)::int FROM party_reviews pr
             WHERE pr.subject_type = 'merchant' AND pr.subject_merchant_id = $1 AND pr.is_hidden = false)
         WHERE m.id = $1`,
        [target.subjectMerchantId]
      );
      return;
    }
    if (!target.subjectUserId) return;
    if (target.subjectType === "courier") {
      await query(
        `UPDATE courier_profiles cp SET
           rating_average = COALESCE((SELECT round(avg(pr.rating)::numeric,2) FROM party_reviews pr
             WHERE pr.subject_type = 'courier' AND pr.subject_user_id = $1 AND pr.is_hidden = false), 0)
         WHERE cp.user_id = $1`,
        [target.subjectUserId]
      );
      return;
    }
    await query(
      `UPDATE users u SET
         rating_average = COALESCE((SELECT round(avg(pr.rating)::numeric,2) FROM party_reviews pr
           WHERE pr.subject_type = 'customer' AND pr.subject_user_id = $1 AND pr.is_hidden = false), 0),
         rating_count = (SELECT count(*)::int FROM party_reviews pr
           WHERE pr.subject_type = 'customer' AND pr.subject_user_id = $1 AND pr.is_hidden = false)
       WHERE u.id = $1`,
      [target.subjectUserId]
    );
  }

  private targetKey(subjectType: string, subjectUserId: string | null, subjectMerchantId: string | null): string {
    return subjectType === "merchant" ? `merchant:${subjectMerchantId}` : `${subjectType}:${subjectUserId}`;
  }
}
