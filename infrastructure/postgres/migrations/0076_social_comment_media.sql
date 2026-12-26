BEGIN;

CREATE TABLE IF NOT EXISTS social_comment_media (
  comment_id uuid NOT NULL REFERENCES social_post_comments(id) ON DELETE CASCADE,
  upload_id uuid NOT NULL UNIQUE REFERENCES social_media_uploads(id),
  sort_order integer NOT NULL DEFAULT 0,
  PRIMARY KEY (comment_id, upload_id)
);

CREATE INDEX IF NOT EXISTS social_comment_media_comment_order_idx
  ON social_comment_media (comment_id, sort_order);

COMMIT;
