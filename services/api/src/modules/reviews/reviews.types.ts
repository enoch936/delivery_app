export type ReviewSubjectType = "customer" | "merchant" | "courier";
export type ReviewAuthorRole = "customer" | "merchant" | "courier";

export type CreateReviewInput = Readonly<{
  orderId: string;
  subjectType: ReviewSubjectType;
  rating: number;
  comment: string | null;
}>;

export type LegacyCreateReviewInput = Readonly<{
  orderId: string;
  merchantRating: number;
  courierRating: number | null;
  comment: string | null;
}>;

export type ReviewTarget = {
  subjectType: ReviewSubjectType;
  subjectId: string | null;
  name: string | null;
  avatarUrl: string | null;
  role: ReviewSubjectType;
  ratingAverage: number;
  ratingCount: number;
  canReview: boolean;
  reviewId: string | null;
};

export type OrderReviewParticipant = {
  id: string;
  role: ReviewAuthorRole;
  name: string | null;
  avatarUrl: string | null;
};
