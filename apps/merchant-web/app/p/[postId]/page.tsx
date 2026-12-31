import type { Metadata } from "next";
import { notFound } from "next/navigation";

type PublicMedia = {
  id: string;
  contentType?: string | null;
  mediaType?: string | null;
  url?: string | null;
  cardUrl?: string | null;
  fullUrl?: string | null;
  thumbnailUrl?: string | null;
  width?: number | null;
  height?: number | null;
};

type PublicPostPreview = {
  id: string;
  body?: string | null;
  createdAt?: string | null;
  authorName?: string | null;
  authorHandle?: string | null;
  authorAvatarUrl?: string | null;
  authorType?: string | null;
  authorEntityId?: string | null;
  media?: PublicMedia[] | null;
};

type PublicPost = PublicPostPreview & {
  likeCount?: number | null;
  commentCount?: number | null;
  shareCount?: number | null;
  repostCount?: number | null;
  product?: { id: string; name?: string | null; imageUrl?: string | null; priceMinor?: number | null; currency?: string | null; merchantId?: string | null; merchantName?: string | null } | null;
  promotion?: { id: string; name?: string | null; code?: string | null; imageUrl?: string | null; merchantName?: string | null } | null;
  community?: { id: string; name?: string | null } | null;
  repostOf?: PublicPostPreview | null;
};

const POST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.deliveryapp.customer_mobile";
const APP_SCHEME = (process.env.NEXT_PUBLIC_APP_SCHEME ?? "deliveryapp").trim() || "deliveryapp";

export const dynamic = "force-dynamic";

function serverApiBaseUrl(): string {
  return (process.env.API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:3000/api").replace(/\/$/, "");
}

function safeHttpUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function resolveApiAsset(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  try {
    const base = new URL(serverApiBaseUrl());
    if (trimmed.startsWith("/")) {
      const prefix = base.pathname.replace(/\/$/, "");
      return safeHttpUrl(new URL(`${prefix}${trimmed}`, base.origin).toString());
    }
    return safeHttpUrl(trimmed);
  } catch {
    return null;
  }
}

function resolveMedia(media: PublicMedia): PublicMedia {
  return {
    ...media,
    url: resolveApiAsset(media.fullUrl ?? media.url ?? media.cardUrl),
    cardUrl: resolveApiAsset(media.fullUrl ?? media.cardUrl ?? media.url),
    thumbnailUrl: resolveApiAsset(media.thumbnailUrl ?? media.fullUrl ?? media.cardUrl ?? media.url),
  };
}

function safeStoreUrl(value: string | undefined): string | null {
  const url = safeHttpUrl(value);
  return url && url.startsWith("https://") ? url : null;
}

function storeLink(kind: "play" | "apple"): string | null {
  if (kind === "play") return safeStoreUrl(process.env.NEXT_PUBLIC_PLAY_STORE_URL) ?? PLAY_STORE_URL;
  return safeStoreUrl(process.env.NEXT_PUBLIC_APP_STORE_URL);
}

function authorInitial(name: string | null | undefined): string {
  return name?.trim().charAt(0).toUpperCase() || "P";
}

function formatCount(value: number | null | undefined): string {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(Number(value ?? 0));
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" }).format(date);
}

function postDescription(post: PublicPost): string {
  const body = post.body?.trim();
  if (body) return body.length > 180 ? `${body.slice(0, 177)}...` : body;
  if (post.product?.name) return `Check out ${post.product.name} on Parchxa.`;
  if (post.promotion?.name) return `Check out ${post.promotion.name} on Parchxa.`;
  return `View ${post.authorName ?? "this creator"}'s post on Parchxa.`;
}

function postImage(post: PublicPost): string | null {
  for (const media of [...(post.media ?? []), ...(post.repostOf?.media ?? [])]) {
    if (media.mediaType === "image" || media.contentType?.startsWith("image/")) {
      const resolved = resolveMedia(media);
      const image = resolved.fullUrl ?? resolved.cardUrl ?? resolved.url;
      if (image) return image;
    }
  }
  return resolveApiAsset(post.product?.imageUrl ?? post.promotion?.imageUrl);
}

async function loadPublicPost(postId: string): Promise<PublicPost | null> {
  if (!POST_ID_PATTERN.test(postId)) return null;
  try {
    const response = await fetch(`${serverApiBaseUrl()}/v1/social/public/posts/${encodeURIComponent(postId)}`, {
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    return (await response.json()) as PublicPost;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ postId: string }> }): Promise<Metadata> {
  const { postId } = await params;
  const post = await loadPublicPost(postId);
  if (!post) {
    return { title: "Post unavailable | Parchxa", robots: { index: false, follow: false } };
  }
  const author = post.authorName?.trim() || "Parchxa creator";
  const description = postDescription(post);
  const image = postImage(post);
  const title = `${author} on Parchxa`;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "article",
      siteName: "Parchxa",
      images: image ? [{ url: image }] : undefined,
    },
    twitter: {
      card: image ? "summary_large_image" : "summary",
      title,
      description,
      images: image ? [image] : undefined,
    },
  };
}

function MediaGrid({ media }: { media: PublicMedia[] }) {
  if (media.length === 0) return null;
  return (
    <div className="store-social-media social-public-media">
      {media.map((item) => {
        const resolved = resolveMedia(item);
        const src = resolved.fullUrl ?? resolved.cardUrl ?? resolved.url;
        const kind = item.mediaType ?? (item.contentType?.startsWith("video/") ? "video" : item.contentType?.startsWith("audio/") ? "audio" : "image");
        if (!src) return null;
        if (kind === "video") {
          return (
            <video key={item.id} controls playsInline preload="metadata" poster={resolved.thumbnailUrl ?? undefined}>
              <source src={src} type={item.contentType ?? "video/mp4"} />
            </video>
          );
        }
        if (kind === "audio") {
          return <audio key={item.id} controls preload="metadata" src={src} />;
        }
        if (kind === "file") {
          return <a key={item.id} href={src} target="_blank" rel="noreferrer">Open attachment</a>;
        }
        return (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={item.id} src={src} alt="Post media" loading="lazy" />
        );
      })}
    </div>
  );
}

function RepostPreview({ original }: { original: PublicPostPreview }) {
  const avatar = resolveApiAsset(original.authorAvatarUrl);
  return (
    <div className="social-public-original">
      <div className="store-social-author">
        {avatar ? <img src={avatar} alt="" /> : <span>{authorInitial(original.authorName)}</span>}
        <div>
          <strong>{original.authorName ?? "Parchxa creator"}</strong>
          <small>{original.authorHandle ? `@${original.authorHandle}` : "Original post"}</small>
        </div>
      </div>
      {original.body ? <p className="store-social-body">{original.body}</p> : null}
      <MediaGrid media={original.media ?? []} />
    </div>
  );
}

export default async function PublicPostPage({ params }: { params: Promise<{ postId: string }> }) {
  const { postId } = await params;
  const post = await loadPublicPost(postId);
  if (!post) notFound();

  const authorName = post.authorName?.trim() || "Parchxa creator";
  const avatar = resolveApiAsset(post.authorAvatarUrl);
  const appLink = `${APP_SCHEME}://post/${encodeURIComponent(post.id)}`;
  const playStoreUrl = storeLink("play");
  const appStoreUrl = storeLink("apple");
  const media = post.media ?? [];
  const hasBody = Boolean(post.body?.trim());
  const hasOriginal = Boolean(post.repostOf);
  const isEmpty = !hasBody && !hasOriginal && media.length === 0 && !post.product && !post.promotion;

  return (
    <main className="storefront social-public-page">
      <div className="store-shell social-public-shell">
        <header className="store-topbar">
          <div className="store-topbar-actions">
            <a className="store-back" href="/">Parchxa</a>
            <span className="store-count">Public post</span>
          </div>
        </header>

        <article className="store-social-post social-public-post">
          <div className="store-social-author">
            {avatar ? <img src={avatar} alt="" /> : <span>{authorInitial(authorName)}</span>}
            <div>
              <strong>{authorName}</strong>
              <small>
                {post.authorHandle ? `@${post.authorHandle} ` : ""}
                {formatDate(post.createdAt)}
                {post.community?.name ? ` · ${post.community.name}` : ""}
              </small>
            </div>
          </div>

          {hasBody ? <p className="store-social-body social-public-body">{post.body}</p> : null}
          <MediaGrid media={media} />
          {post.repostOf ? <RepostPreview original={post.repostOf} /> : null}

          {post.product ? (
            <div className="store-social-product social-public-card">
              {resolveApiAsset(post.product.imageUrl) ? <img src={resolveApiAsset(post.product.imageUrl) ?? undefined} alt="" loading="lazy" /> : <span className="store-social-product-fallback">▧</span>}
              <span>
                <strong>{post.product.name}</strong>
                <small>{post.product.merchantName ?? "Product"}</small>
              </span>
              {typeof post.product.priceMinor === "number" ? (
                <b>{new Intl.NumberFormat("en", { style: "currency", currency: post.product.currency ?? "ETB" }).format(post.product.priceMinor / 100)}</b>
              ) : null}
            </div>
          ) : null}

          {post.promotion ? (
            <div className="store-social-campaign social-public-card">
              {resolveApiAsset(post.promotion.imageUrl) ? <img src={resolveApiAsset(post.promotion.imageUrl) ?? undefined} alt="" loading="lazy" /> : null}
              <span>
                <strong>{post.promotion.name}</strong>
                <small>{post.promotion.merchantName ?? "Promotion"}{post.promotion.code ? ` · Code ${post.promotion.code}` : ""}</small>
              </span>
            </div>
          ) : null}

          {isEmpty ? <p className="store-note">This post has no additional content to show here.</p> : null}

          <div className="store-social-counts social-public-counts">
            <span>{formatCount(post.likeCount)} likes</span>
            <span>{formatCount(post.commentCount)} comments</span>
            <span>{formatCount(post.repostCount)} reposts</span>
            <span>{formatCount(post.shareCount)} shares</span>
          </div>
        </article>

        <section className="store-panel social-public-actions">
          <p className="store-eyebrow">Open in the app</p>
          <h1>See the full conversation on Parchxa</h1>
          <p className="store-note">Like, comment, repost and follow {authorName} from the Parchxa app.</p>
          <div className="social-public-cta">
            <a className="social-public-primary" href={appLink}>Open in app</a>
            {playStoreUrl ? <a className="store-add-button" href={playStoreUrl} target="_blank" rel="noreferrer">Install app</a> : null}
            {appStoreUrl ? <a className="store-add-button" href={appStoreUrl} target="_blank" rel="noreferrer">Install on iPhone</a> : null}
          </div>
        </section>

        <footer className="store-footer">
          <span>Parchxa public post</span>
          <a href="/">Explore more on Parchxa</a>
        </footer>
      </div>
    </main>
  );
}
