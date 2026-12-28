"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, apiBaseUrl, apiBlob } from "../lib/api";
import { subscribeRealtime } from "../lib/realtime";

type SocialProfile = { entityType: string; id: string; displayName: string; handle: string | null; bio: string | null; avatarUrl?: string | null; visibility: string; followerCount: number; postCount: number };
type SocialPost = { id: string; authorName: string; authorType: string; authorEntityId?: string | null; authorHandle?: string | null; body: string | null; visibility: string; createdAt: string; likeCount: number; commentCount: number; shareCount: number; repostCount: number; viewerLiked: boolean; viewerBookmarked: boolean; viewerReposted: boolean; canDelete?: boolean; media: Array<{ id: string; contentType: string; url: string }>; product: { id: string; name: string | null; imageUrl?: string | null; priceMinor: number; currency: string; merchantId?: string; merchantName: string | null } | null; promotion: { name: string | null; code: string | null; imageUrl?: string | null } | null };
type Product = { id: string; displayName: string; basePriceMinor: number; currency: string; isAvailable: boolean; imageUrl?: string | null };
type Promotion = { id: string; displayName: string; code: string; isActive: boolean };
type FollowRequest = { userId: string; displayName: string | null; handle: string | null; createdAt: string };
type Conversation = { id: string; status: string; latestMessage: string | null; counterpartName: string | null; counterpartType: string; lastMessageAt: string | null };
type Message = { id: string; senderUserId: string; senderName: string | null; body: string; createdAt: string };

type StudioTab = "publish" | "feed" | "posts" | "requests" | "inbox" | "audience";

function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(start, Math.min(start + 8192, bytes.length))));
  }
  return btoa(parts.join(""));
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const stableBuffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(stableBuffer).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", stableBuffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function SocialStudio({ merchantId, merchantName, coverImageUrl, notify, initialTab = "publish" }: { merchantId: string; merchantName: string; coverImageUrl?: string | null; notify: (message: string) => void; initialTab?: StudioTab }) {
  const [tab, setTab] = useState<StudioTab>(initialTab);
  const [profile, setProfile] = useState<SocialProfile | null>(null);
  const [followingCount, setFollowingCount] = useState(0);
  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [feedPosts, setFeedPosts] = useState<SocialPost[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [requests, setRequests] = useState<FollowRequest[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedConversation, setSelectedConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [body, setBody] = useState("");
  const [handle, setHandle] = useState("");
  const [bio, setBio] = useState("");
  const [visibility, setVisibility] = useState("public");
  const [postVisibility, setPostVisibility] = useState("public");
  const [followersList, setFollowersList] = useState<FollowRequest[]>([]);
  const [followingList, setFollowingList] = useState<Array<{ id?: string; displayName?: string; handle?: string; type?: string; name?: string; avatarUrl?: string | null }>>([]);
  const [audienceMode, setAudienceMode] = useState<"followers" | "following">("followers");
  const [audienceQuery, setAudienceQuery] = useState("");
  const [productId, setProductId] = useState("");
  const [promotionId, setPromotionId] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [reply, setReply] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);

  const root = `/v1/social/merchants/${merchantId}`;

  async function loadAudience() {
    setBusy(true);
    setError(null);
    try {
      const me = await api<{ userId?: string }>(`/v1/social/profile/me`);
      const [followersResult, followingResult] = await Promise.all([
        api<{ items?: FollowRequest[] }>(`${root}/followers?limit=100`),
        me.userId
          ? api<{ items?: Array<{ id?: string; displayName?: string; handle?: string; type?: string; name?: string }> }>(`/v1/social/profiles/${encodeURIComponent(me.userId)}/following?limit=100`)
          : Promise.resolve({ items: [] as Array<{ id?: string; displayName?: string; handle?: string; type?: string; name?: string }> })
      ]);
      setFollowersList(Array.isArray(followersResult.items) ? followersResult.items : []);
      setFollowingList(Array.isArray(followingResult.items) ? (followingResult.items as any) : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load audience.");
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(async () => {
    setError(null);
    const results = await Promise.allSettled([
      api<SocialProfile>(`${root}/studio/profile`),
      api<{ items: SocialPost[] }>(`${root}/studio/posts?limit=30`),
      api<{ products: Product[] }>("/v1/merchant/menu"),
      api<{ items: Promotion[] }>("/v1/merchant/promotions"),
      api<{ items: FollowRequest[] }>(`${root}/follow-requests?limit=50`),
      api<{ items: Conversation[] }>(`${root}/conversations?limit=50`),
      api<{ followingCount?: number }>("/v1/social/profile/me")
    ]);
    const failures = results.filter((result) => result.status === "rejected");
    const profileResult = results[0];
    const postResult = results[1];
    const menuResult = results[2];
    const promotionResult = results[3];
    const requestResult = results[4];
    const conversationResult = results[5];
    const myProfileResult = results[6];
    if (profileResult?.status === "fulfilled") {
      setProfile(profileResult.value); setHandle(profileResult.value.handle ?? ""); setBio(profileResult.value.bio ?? ""); setVisibility(profileResult.value.visibility);
    }
    if (postResult?.status === "fulfilled") setPosts(postResult.value.items ?? []);
    if (menuResult?.status === "fulfilled") setProducts(menuResult.value.products ?? []);
    if (promotionResult?.status === "fulfilled") setPromotions(promotionResult.value.items ?? []);
    if (requestResult?.status === "fulfilled") setRequests(requestResult.value.items ?? []);
    if (conversationResult?.status === "fulfilled") setConversations(conversationResult.value.items ?? []);
    if (myProfileResult?.status === "fulfilled" && typeof myProfileResult.value.followingCount === "number") setFollowingCount(myProfileResult.value.followingCount);
    if (failures.length === results.length) {
      const firstFailure = failures[0];
      setError(firstFailure?.status === "rejected" && firstFailure.reason instanceof Error ? firstFailure.reason.message : "The social workspace could not load.");
    }
    setLoading(false);
  }, [root]);

  const loadFeed = useCallback(async () => {
    try {
      const result = await api<{ items: SocialPost[] }>("/v1/social/feed?limit=30");
      setFeedPosts(result.items ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the social feed.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => subscribeRealtime((event) => {
    if (event.type === "connection.open") {
      void load();
      void loadFeed();
      return;
    }
    if (event.type === "message.new" || event.type === "notification.created" && event.data.category === "message") {
      void load();
      const conversationId = String(event.data.conversationId ?? "");
      if (conversationId && selectedConversation?.id === conversationId) {
        void api<{ items: Message[] }>(`${root}/conversations/${conversationId}/messages?limit=100`)
          .then((result) => setMessages(result.items ?? []))
          .catch(() => undefined);
      }
      return;
    }
    if (event.type !== "social.event") return;
    const change = event.data as {
      type?: string; postId?: string; accountType?: string; accountId?: string;
      followerCount?: number; followingCount?: number;
      likeCount?: number; commentCount?: number; shareCount?: number; repostCount?: number;
    };
    if (change.type === "follow.changed" || change.type === "follow.counts.changed") {
      const isOurMerchant = change.accountType === "merchant" && change.accountId === merchantId;
      if (typeof change.followingCount === "number") setFollowingCount(change.followingCount);
      if (isOurMerchant && typeof change.followerCount === "number") {
        setProfile((current) => current ? { ...current, followerCount: change.followerCount! } : current);
        void load();
      }
      return;
    }
    if (change.type === "post.created" || change.type === "post.deleted" || change.type === "post.updated" || change.type === "merchant.profile.updated" || change.type === "profile.avatar.updated") {
      void load();
      void loadFeed();
      return;
    }
    if (change.type !== "post.stats" || !change.postId) return;
    const apply = (items: SocialPost[]) => items.map((post) => post.id !== change.postId ? post : {
      ...post,
      ...(typeof change.likeCount === "number" ? { likeCount: change.likeCount } : {}),
      ...(typeof change.commentCount === "number" ? { commentCount: change.commentCount } : {}),
      ...(typeof change.shareCount === "number" ? { shareCount: change.shareCount } : {}),
      ...(typeof change.repostCount === "number" ? { repostCount: change.repostCount } : {})
    });
    setPosts(apply);
    setFeedPosts(apply);
  }), [load, loadFeed, merchantId, root, selectedConversation?.id]);

  const activeProducts = useMemo(() => products.filter((product) => product.isAvailable), [products]);
  const activePromotions = useMemo(() => promotions.filter((promotion) => promotion.isActive), [promotions]);
  // Published campaign cards use the merchant cover image, so show that same preview here.
  const campaignImageUrl = mediaAssetUrl(coverImageUrl);

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault(); setBusy(true);
    try {
      const updated = await api<SocialProfile>(`${root}/profile`, { method: "POST", body: JSON.stringify({ handle: handle.trim() || null, bio: bio.trim(), visibility }) });
      setProfile(updated); notify("Social profile saved.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save the social profile."); }
    finally { setBusy(false); }
  }

  async function uploadFile(file: File, index: number): Promise<string> {
    const allowed = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/webm"]);
    const maximum = file.type.startsWith("video/") ? 25 * 1024 * 1024 : file.type.startsWith("audio/") ? 10 * 1024 * 1024 : 8 * 1024 * 1024;
    if (!allowed.has(file.type) || file.size < 1 || file.size > maximum) throw new Error(`${file.name}: use a supported image, video, or audio file within the upload size limit.`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const started = await api<{ uploadId: string }>("/v1/social/media/uploads", { method: "POST", body: JSON.stringify({ fileName: file.name, contentType: file.type, sizeBytes: bytes.length, checksumSha256: await sha256(bytes) }) });
    try {
      const chunkSize = 512 * 1024;
      const chunkCount = Math.ceil(bytes.length / chunkSize);
      for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
        const chunk = bytes.subarray(chunkIndex * chunkSize, Math.min((chunkIndex + 1) * chunkSize, bytes.length));
        setProgress(`Uploading ${index + 1}/${files.length} · ${chunkIndex + 1}/${chunkCount}`);
        await api(`/v1/social/media/uploads/${started.uploadId}/chunks/${chunkIndex}`, { method: "PUT", body: JSON.stringify({ dataBase64: encodeBase64(chunk), checksumSha256: await sha256(chunk) }) });
      }
      await api(`/v1/social/media/uploads/${started.uploadId}/complete`, { method: "POST" });
      return started.uploadId;
    } catch (cause) {
      await api(`/v1/social/media/uploads/${started.uploadId}`, { method: "DELETE" }).catch(() => undefined);
      throw cause;
    }
  }

  async function publish(event: React.FormEvent) {
    event.preventDefault();
    if (!body.trim() && !files.length && !productId && !promotionId) { notify("Add a message, media, product, or campaign."); return; }
    if (body.length > 2000) { notify("Post text must be 2,000 characters or fewer."); return; }
    if (files.length > 5 || files.filter((file) => file.type.startsWith("video/")).length > 1) { notify("Choose up to five media files, with one video maximum."); return; }
    setBusy(true); setProgress(files.length ? "Preparing media…" : "Publishing…");
    try {
      const mediaUploadIds: string[] = [];
      for (const [index, file] of files.entries()) mediaUploadIds.push(await uploadFile(file, index));
      await api(`${root}/posts`, { method: "POST", body: JSON.stringify({
        body: body.trim(), visibility: postVisibility, productId: productId || undefined, promotionId: promotionId || undefined,
        mediaUploadIds: mediaUploadIds.length ? mediaUploadIds : undefined
      }) });
      setBody(""); setFiles([]); setProductId(""); setPromotionId("");
      notify("Your update is live."); setTab("posts"); await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not publish this update."); }
    finally { setBusy(false); setProgress(""); }
  }

  async function decideFollow(userId: string, decision: "accept" | "decline") {
    try {
      await api(`${root}/follow-requests/${userId}/respond`, { method: "POST", body: JSON.stringify({ decision }) });
      notify(decision === "accept" ? "Follower approved." : "Request declined."); await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update this request."); }
  }

  async function removePost(postId: string) {
    try { await api(`${root}/posts/${postId}`, { method: "DELETE" }); notify("Post removed from the storefront feed."); await Promise.all([load(), loadFeed()]); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not remove the post."); }
  }

  async function editPost(post: SocialPost) {
    const body = window.prompt("Edit post text", post.body ?? "");
    if (body === null) return;
    try {
      await api(`/v1/social/posts/${post.id}`, { method: "PATCH", body: JSON.stringify({ body: body.trim() || null }) });
      notify("Post updated."); await Promise.all([load(), loadFeed()]);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not edit the post."); }
  }

  async function togglePostVisibility(post: SocialPost) {
    const visibility = post.visibility === "private" ? "public" : "private";
    try {
      await api(`/v1/social/posts/${post.id}`, { method: "PATCH", body: JSON.stringify({ visibility }) });
      notify(`Post is now ${visibility}.`); await Promise.all([load(), loadFeed()]);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not change post visibility."); }
  }

  async function openConversation(item: Conversation) {
    setSelectedConversation(item); setMessages([]);
    try {
      const result = await api<{ items: Message[] }>(`${root}/conversations/${item.id}/messages?limit=100`);
      setMessages(result.items ?? []);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not load messages."); }
  }

  async function sendReply(event: React.FormEvent) {
    event.preventDefault(); if (!selectedConversation || !reply.trim()) return;
    setBusy(true);
    try {
      await api(`${root}/conversations/${selectedConversation.id}/messages`, { method: "POST", body: JSON.stringify({ body: reply.trim() }) });
      setReply(""); await openConversation(selectedConversation); await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not send the message."); }
    finally { setBusy(false); }
  }

  async function respondConversation(decision: "accept" | "decline") {
    if (!selectedConversation) return;
    try {
      const result = await api<{ status: string }>(`${root}/conversations/${selectedConversation.id}/respond`, { method: "POST", body: JSON.stringify({ decision }) });
      setSelectedConversation({ ...selectedConversation, status: result.status }); await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update the message request."); }
  }

  if (loading && !profile) return <section className="panel empty">Loading social studio…</section>;

  return <div className="stack">
    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">BUSINESS SOCIAL</p><h2>{merchantName}</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
      <div className="stats-grid">
        <button type="button" className="stat-card stat-card-link" onClick={() => { setAudienceMode("followers"); setTab("audience"); void loadAudience(); }}><span>Followers</span><strong>{profile?.followerCount ?? 0}</strong></button>
        <button type="button" className="stat-card stat-card-link" onClick={() => { setAudienceMode("following"); setTab("audience"); void loadAudience(); }}><span>Following</span><strong>{followingCount}</strong></button>
        <div className="stat-card"><span>Published posts</span><strong>{profile?.postCount ?? 0}</strong></div>
        <div className="stat-card"><span>Requests</span><strong>{requests.length}</strong></div>
        <div className="stat-card"><span>Messages</span><strong>{conversations.length}</strong></div>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </section>

    <section className="panel stack">
      <div className="toolbar-inline">
        {(["publish", "feed", "posts", "requests", "inbox", "audience"] as const).map((value) => <button key={value} className={tab === value ? "selected" : "ghost"} onClick={() => { setTab(value); if (value === "feed") void loadFeed(); if (value === "audience") void loadAudience(); }}>{({ publish: "Publish", feed: "Feed", posts: "My posts", requests: "Follow requests", inbox: "Inbox", audience: "Audience" })[value]}{value === "requests" && requests.length ? ` · ${requests.length}` : ""}</button>)}
      </div>

      {tab === "publish" ? <div className="two-column">
        <form className="stack" onSubmit={saveProfile}>
          <div><p className="eyebrow">YOUR PUBLIC PRESENCE</p><h3>Store social profile</h3></div>
          <label>Handle<input value={handle} onChange={(event) => setHandle(event.target.value.toLowerCase())} minLength={3} maxLength={30} pattern="[a-z0-9_]{3,30}" placeholder="bole_bakery" /></label>
          <label>About your business<textarea value={bio} onChange={(event) => setBio(event.target.value)} rows={3} maxLength={500} /></label>
          <label>Profile visibility<select value={visibility} onChange={(event) => setVisibility(event.target.value)}><option value="public">Public</option><option value="private">Private · approve followers</option></select></label>
          <button disabled={busy}>Save profile</button>
        </form>
        <form className="stack" onSubmit={publish}>
          <div><p className="eyebrow">STOREFRONT UPDATE</p><h3>Create a post</h3></div>
          <label>Message<textarea value={body} onChange={(event) => setBody(event.target.value)} rows={4} maxLength={2000} placeholder="Share an update, new product, or special offer." /></label>
          <div className="form-grid">
            <div className="stack"><strong>Link a product</strong><details className="social-picker"><summary>{activeProducts.find((item) => item.id === productId)?.displayName ?? "Choose product"}</summary><div className="social-picker-grid">
              <button type="button" className="social-picker-clear" onClick={() => setProductId("")}>No product</button>
              {activeProducts.map((product) => <button type="button" className={productId === product.id ? "social-picker-item selected" : "social-picker-item"} key={product.id} onClick={() => { setProductId(product.id); setPromotionId(""); }}>
                {mediaAssetUrl(product.imageUrl) ? <img src={mediaAssetUrl(product.imageUrl) ?? undefined} alt="" loading="lazy" /> : <span className="linked-social-placeholder">▧</span>}
                <span><strong>{product.displayName}</strong><small>{(product.basePriceMinor / 100).toFixed(2)} {product.currency}</small></span>
              </button>)}
            </div></details></div>
            <div className="stack"><strong>Link a campaign</strong><details className="social-picker"><summary>{activePromotions.find((item) => item.id === promotionId)?.displayName ?? "Choose campaign"}</summary><div className="social-picker-grid">
              <button type="button" className="social-picker-clear" onClick={() => setPromotionId("")}>No campaign</button>
              {activePromotions.map((promotion) => <button type="button" className={promotionId === promotion.id ? "social-picker-item selected" : "social-picker-item"} key={promotion.id} onClick={() => { setPromotionId(promotion.id); setProductId(""); }}>
                {campaignImageUrl ? <img src={campaignImageUrl} alt="" loading="lazy" /> : <span className="linked-social-placeholder">%</span>}
                <span><strong>{promotion.displayName}</strong><small>{promotion.code}</small></span>
              </button>)}
            </div></details></div>
          </div>
          <label>Post visibility<select value={postVisibility} onChange={(event) => setPostVisibility(event.target.value)}><option value="public">Public</option><option value="followers">Followers</option><option value="private">Managers only</option></select></label>
          <label>Photos, video, or sound<input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,audio/mpeg,audio/mp4,audio/ogg,audio/wav,audio/webm" multiple onChange={(event) => { setFiles((current) => [...current, ...Array.from(event.target.files ?? [])]); event.currentTarget.value = ""; }} /></label>
          {files.length ? <div className="selected-media-grid">{files.map((file, index) => <LocalFilePreview key={`${file.name}-${file.lastModified}-${index}`} file={file} onRemove={() => setFiles((current) => current.filter((_, currentIndex) => currentIndex !== index))} />)}</div> : null}
          {productId ? <LinkedSocialCard title={activeProducts.find((item) => item.id === productId)?.displayName ?? "Linked product"} subtitle="Linked product preview" imageUrl={activeProducts.find((item) => item.id === productId)?.imageUrl} /> : null}
          {promotionId ? <LinkedSocialCard title={activePromotions.find((item) => item.id === promotionId)?.displayName ?? "Linked campaign"} subtitle={`Code ${activePromotions.find((item) => item.id === promotionId)?.code ?? ""}`} imageUrl={coverImageUrl} /> : null}
          {progress ? <p className="fine-print">{progress}</p> : null}
          <button disabled={busy}>{busy ? "Publishing…" : "Publish update"}</button>
        </form>
      </div> : null}

      {tab === "feed" ? <div className="stack">
        <div className="panel-head"><div><p className="eyebrow">YOUR NETWORK</p><h3>Community feed</h3></div><button className="ghost" onClick={() => void loadFeed()}>Refresh</button></div>
        {!feedPosts.length ? <p className="muted">No community posts are available yet.</p> : feedPosts.map((post) => <MerchantSocialPostCard key={post.id} post={post} notify={notify} onChanged={loadFeed} />)}
      </div> : null}

      {tab === "posts" ? <div className="stack">
        <div className="panel-head"><div><p className="eyebrow">CONTENT</p><h3>Business updates</h3></div></div>
        {!posts.length ? <p className="muted">Your business has not published a social update yet.</p> : posts.map((post) => <MerchantSocialPostCard key={post.id} post={post} notify={notify} onChanged={async () => { await Promise.all([load(), loadFeed()]); }} ownerActions={(action, item) => {
          if (action === "edit") void editPost(item);
          if (action === "visibility") void togglePostVisibility(item);
          if (action === "delete") void removePost(item.id);
        }} />)}
      </div> : null}

      {tab === "requests" ? <div className="stack">
        <div className="panel-head"><div><p className="eyebrow">COMMUNITY</p><h3>Private profile requests</h3></div></div>
        {!requests.length ? <p className="muted">No one is waiting for approval.</p> : requests.map((request) => <div className="flag-row" key={request.userId}>
          <div><strong>{request.displayName ?? "delivery_app member"}</strong><p>@{request.handle ?? "member"} · requested {new Date(request.createdAt).toLocaleDateString()}</p></div>
          <div className="toolbar-inline"><button className="ghost" onClick={() => void decideFollow(request.userId, "decline")}>Decline</button><button onClick={() => void decideFollow(request.userId, "accept")}>Approve</button></div>
        </div>)}
      </div> : null}

      {tab === "inbox" ? <div className="two-column">
        <div className="stack">
          <div className="panel-head"><div><p className="eyebrow">CUSTOMER MESSAGES</p><h3>Inbox</h3></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
          {!conversations.length ? <p className="muted">Customer conversations will appear here.</p> : conversations.map((item) => <button className={`ticket-row ${selectedConversation?.id === item.id ? "selected" : ""}`} key={item.id} onClick={() => void openConversation(item)}>
            <span><strong>{item.counterpartName ?? "Customer"}</strong><small>{item.latestMessage ?? "Message request"}</small></span><span className={`status-pill ${item.status}`}>{item.status}</span>
          </button>)}
        </div>
        <div className="stack">
          {selectedConversation ? <>
            <div className="panel-head"><div><p className="eyebrow">DIRECT MESSAGE</p><h3>{selectedConversation.counterpartName ?? "Customer"}</h3></div><span className={`status-pill ${selectedConversation.status}`}>{selectedConversation.status}</span></div>
            {selectedConversation.status === "pending" ? <div className="flag-row"><span>This is a customer message request. Accept it before replying.</span><div className="toolbar-inline"><button className="ghost danger" onClick={() => void respondConversation("decline")}>Decline</button><button onClick={() => void respondConversation("accept")}>Accept</button></div></div> : null}
            <div className="stack" style={{ maxHeight: "25rem", overflowY: "auto" }}>{messages.map((message) => <div className="panel" key={message.id}><strong>{message.senderName ?? "Member"}</strong><p>{message.body}</p><small>{new Date(message.createdAt).toLocaleString()}</small></div>)}</div>
            {selectedConversation.status === "active" ? <form className="stack" onSubmit={sendReply}><label>Reply<textarea value={reply} onChange={(event) => setReply(event.target.value)} rows={2} maxLength={4000} required /></label><button disabled={busy}>Send reply</button></form> : null}
          </> : <div className="panel empty"><h3>Choose a conversation</h3><p>Open a customer message to read and reply.</p></div>}
        </div>
      </div> : null}

      {tab === "audience" ? <div className="stack">
        <div className="panel-head">
          <div><p className="eyebrow">AUDIENCE</p><h3>{audienceMode === "followers" ? "Followers" : "Following"}</h3></div>
          <div className="toolbar-inline">
            <div className="segmented" role="tablist" aria-label="Audience list">
              <button type="button" className={audienceMode === "followers" ? "selected" : "ghost"} onClick={() => setAudienceMode("followers")}>Followers ({profile?.followerCount ?? 0})</button>
              <button type="button" className={audienceMode === "following" ? "selected" : "ghost"} onClick={() => setAudienceMode("following")}>Following ({followingCount})</button>
            </div>
            <input value={audienceQuery} onChange={(event) => setAudienceQuery(event.target.value)} placeholder="Search by name or handle" aria-label="Search audience" />
            <button className="ghost" onClick={() => void loadAudience()}>Refresh</button>
          </div>
        </div>
        {audienceMode === "followers" ? (
          !followersList.length ? <p className="muted">No followers to show yet.</p> : followersList.filter((item) => {
            const q = audienceQuery.trim().toLowerCase();
            if (!q) return true;
            return `${item.displayName ?? ""} ${item.handle ?? ""}`.toLowerCase().includes(q);
          }).map((item) => <div className="flag-row audience-row" key={item.userId}>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <span className="social-author-avatar">{(item.displayName ?? "M").trim().slice(0, 1).toUpperCase()}</span>
              <div><strong>{item.displayName ?? "delivery_app member"}</strong><p>@{item.handle ?? "member"} · Follower</p></div>
            </div>
            <span className="status-pill active">Follower</span>
          </div>)
        ) : (
          !followingList.length ? <p className="muted">You are not following any accounts yet.</p> : followingList.filter((item) => {
            const q = audienceQuery.trim().toLowerCase();
            if (!q) return true;
            return `${item.displayName ?? item.name ?? ""} ${item.handle ?? ""} ${item.type ?? ""}`.toLowerCase().includes(q);
          }).map((item, index) => {
            const id = item.id ?? "";
            const type = (item.type ?? "").toLowerCase();
            const name = item.displayName ?? item.name ?? "Account";
            return <div className="flag-row audience-row" key={`${id || "following"}-${index}`}>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <span className="social-author-avatar">{name.trim().slice(0, 1).toUpperCase()}</span>
                <div><strong>{name}</strong><p>{item.handle ? `@${item.handle}` : type || "account"}{type ? ` · ${type}` : ""}</p></div>
              </div>
              <div className="toolbar-inline">
                {id && (type === "user" || type === "") ? <button className="ghost danger" onClick={async () => {
                  try { await api(`/v1/social/follow/${encodeURIComponent(id)}`, { method: "DELETE" }); notify("Unfollowed."); await load(); await loadAudience(); }
                  catch (cause) { notify(cause instanceof Error ? cause.message : "Could not unfollow."); }
                }}>Unfollow</button> : id && type === "merchant" ? <button className="ghost danger" onClick={async () => {
                  try { await api(`/v1/social/merchants/${encodeURIComponent(id)}/follow`, { method: "DELETE" }); notify("Unfollowed."); await load(); await loadAudience(); }
                  catch (cause) { notify(cause instanceof Error ? cause.message : "Could not unfollow."); }
                }}>Unfollow</button> : <span className="status-pill active">Following</span>}
              </div>
            </div>;
          })
        )}
      </div> : null}
    </section>
  </div>;
}

function mediaAssetUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  return `${apiBaseUrl()}${url.startsWith("/") ? url : `/${url}`}`;
}

function optimizeCloudinaryMediaUrl(url: string, kind: "image" | "video"): string {
  // Cloudinary URLs: /upload/... -> insert transformations for smaller/faster delivery.
  const m = url.match(/^(https?:\/\/res\.cloudinary\.com\/[^/]+\/(?:image|video)\/upload\/)(.+)$/i);
  if (!m || !m[1] || !m[2]) return url;
  const prefix = m[1];
  const rest = m[2];
  if (/^(?:w_|h_|c_|q_|f_|vc_|ac_|br_)/.test(rest)) return url; // already transformed
  const tx = kind === "video"
    ? "f_auto,q_auto:eco,vc_auto,w_960,c_limit,br_900k"
    : "f_auto,q_auto,w_1200,c_limit";
  return prefix + tx + "/" + rest;
}

function SecureSocialMedia({ media }: { media: { id: string; contentType: string; url: string } }) {
  const [src, setSrc] = useState<string | null>(null);
  const [poster, setPoster] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const isVideo = media.contentType.startsWith("video/");
  const isAudio = media.contentType.startsWith("audio/");
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    const sourceUrl = isVideo ? optimizeCloudinaryMediaUrl(media.url, "video") : isAudio ? media.url : optimizeCloudinaryMediaUrl(media.url, "image");
    void apiBlob(sourceUrl).then((blob) => {
      objectUrl = URL.createObjectURL(blob);
      if (active) setSrc(objectUrl);
      else URL.revokeObjectURL(objectUrl);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [media.url, isVideo, isAudio]);
  useEffect(() => {
    if (!isVideo || !src) return;
    let active = true;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.src = src;
    const captureFrame = () => {
      if (!active || !video.videoWidth || !video.videoHeight) return;
      const width = Math.min(640, video.videoWidth);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = Math.round(width * video.videoHeight / video.videoWidth);
      try {
        canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
        setPoster(canvas.toDataURL("image/jpeg", .78));
      } catch { /* Video remains available through its play preview. */ }
    };
    video.addEventListener("loadeddata", captureFrame, { once: true });
    video.load();
    return () => {
      active = false;
      video.removeEventListener("loadeddata", captureFrame);
      video.removeAttribute("src");
      video.load();
    };
  }, [isVideo, src]);
  if (error) return <div className="social-media-placeholder">Media unavailable</div>;
  if (!src) return <div className="social-media-placeholder">Loading media…</div>;
  return <>
    {isVideo ? <div className="social-media-frame" style={{ borderRadius: 12, overflow: "hidden", background: "#111", maxWidth: 720 }}>
      <video src={src} poster={poster ?? undefined} controls autoPlay muted loop playsInline preload="metadata" style={{ width: "100%", display: "block", maxHeight: 420, objectFit: "contain", background: "#111" }} />
    </div> : isAudio ? <div className="social-media-frame" style={{ padding: 12, borderRadius: 12, background: "#f3f1e9", maxWidth: 720 }}><audio src={src} controls preload="metadata" style={{ width: "100%" }} /></div> : <button type="button" className="social-media-frame social-media-preview-button" onClick={() => setOpen(true)} aria-label="Open image preview" style={{ maxWidth: 720 }}>
      <img src={src} alt="Post media preview" loading="lazy" style={{ width: "100%", display: "block", maxHeight: 520, objectFit: "cover" }} />
    </button>}
    {open && !isVideo && !isAudio ? <div className="social-media-lightbox-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div className="social-media-lightbox" role="dialog" aria-modal="true" aria-label="Image preview">
        <button type="button" className="social-media-lightbox-close" onClick={() => setOpen(false)} aria-label="Close media preview">×</button>
        <img src={src} alt="Expanded post media" />
      </div>
    </div> : null}
  </>;
}

function LocalFilePreview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setSrc(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return <div className="selected-media-item">
    {src ? file.type.startsWith("video/") ? <video src={src} muted playsInline preload="metadata" /> : file.type.startsWith("audio/") ? <div style={{display:"grid",placeItems:"center",minHeight:96,background:"#f3f1e9",borderRadius:12,color:"#5f6760",padding:12}}>🎵 Audio</div> : <img src={src} alt={file.name} /> : null}
    {file.type.startsWith("video/") ? <span className="media-play-mark">▶</span> : null}
    <span className="selected-media-name">{file.name}</span>
    <button type="button" className="remove-media" aria-label={`Remove ${file.name}`} onClick={onRemove}>×</button>
  </div>;
}

function LinkedSocialCard({ title, subtitle, imageUrl }: { title: string; subtitle: string; imageUrl?: string | null | undefined }) {
  const src = mediaAssetUrl(imageUrl);
  return <div className="linked-social-card">
    {src ? <img src={src} alt="" loading="lazy" /> : <span className="linked-social-placeholder">▧</span>}
    <span><strong>{title}</strong><small>{subtitle}</small></span>
    <span aria-hidden="true">›</span>
  </div>;
}

function MerchantSocialPostCard({ post, notify, onChanged, ownerActions }: {
  post: SocialPost;
  notify: (message: string) => void;
  onChanged: () => Promise<void>;
  ownerActions?: (action: "edit" | "visibility" | "delete", post: SocialPost) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [showComment, setShowComment] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentMedia, setCommentMedia] = useState<{ uploadId: string; name: string; contentType: string } | null>(null);
  const [commentUploading, setCommentUploading] = useState(false);
  const [commentRecording, setCommentRecording] = useState(false);
  const [commentEmoji, setCommentEmoji] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  async function uploadCommentFile(file: File) {
    const allowed = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/webm"]);
    const max = file.type.startsWith("video/") ? 25 * 1024 * 1024 : file.type.startsWith("audio/") ? 10 * 1024 * 1024 : 8 * 1024 * 1024;
    if (!allowed.has(file.type) || file.size < 1 || file.size > max) throw new Error("Use a supported image, video, or audio file within the size limit.");
    setCommentUploading(true);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const started = await api<{ uploadId: string }>("/v1/social/media/uploads", { method: "POST", body: JSON.stringify({ fileName: file.name, contentType: file.type, sizeBytes: bytes.length, checksumSha256: await sha256(bytes) }) });
    try {
      const chunkSize = 512 * 1024;
      for (let i = 0, offset = 0; offset < bytes.length; i += 1, offset += chunkSize) {
        const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
        await api(`/v1/social/media/uploads/${started.uploadId}/chunks/${i}`, { method: "PUT", body: JSON.stringify({ dataBase64: encodeBase64(chunk), checksumSha256: await sha256(chunk) }) });
      }
      await api(`/v1/social/media/uploads/${started.uploadId}/complete`, { method: "POST" });
      setCommentMedia({ uploadId: started.uploadId, name: file.name, contentType: file.type });
    } catch (cause) {
      await api(`/v1/social/media/uploads/${started.uploadId}`, { method: "DELETE" }).catch(() => undefined);
      throw cause;
    } finally {
      setCommentUploading(false);
    }
  }

  async function toggleVoice() {
    if (commentRecording) {
      recorderRef.current?.stop();
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4" });
    chunksRef.current = [];
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunksRef.current.push(event.data); };
    recorder.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      setCommentRecording(false);
      const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
      const ext = blob.type.includes("mp4") ? "m4a" : "webm";
      await uploadCommentFile(new File([blob], `voice-note.${ext}`, { type: blob.type })).catch((cause) => notify(cause instanceof Error ? cause.message : "Could not upload voice note."));
    };
    recorderRef.current = recorder;
    recorder.start();
    setCommentRecording(true);
  }

  async function action(kind: "like" | "bookmark" | "repost" | "share" | "comment") {
    if (busy) return;
    setBusy(true);
    try {
      if (kind === "like") await api(`/v1/social/posts/${post.id}/like`, { method: post.viewerLiked ? "DELETE" : "POST" });
      if (kind === "bookmark") await api(`/v1/social/posts/${post.id}/bookmark`, { method: post.viewerBookmarked ? "DELETE" : "POST" });
      if (kind === "repost") await api(`/v1/social/posts/${post.id}/repost`, { method: post.viewerReposted ? "DELETE" : "POST", ...(post.viewerReposted ? {} : { body: JSON.stringify({ caption: "" }) }) });
      if (kind === "comment") {
        const body = commentDraft.trim();
        if (!body && !commentMedia) return;
        await api(`/v1/social/posts/${post.id}/comments`, { method: "POST", body: JSON.stringify({ body: body || undefined, mediaUploadIds: commentMedia ? [commentMedia.uploadId] : undefined }) });
        setCommentDraft("");
        setCommentMedia(null);
        setCommentEmoji(false);
        setShowComment(false);
      }
      if (kind === "share") {
        const merchantPost = post.authorType === "merchant" && post.authorEntityId;
        if (merchantPost) {
          await api(`/v1/social/posts/${post.id}/share`, { method: "POST", body: JSON.stringify({ channel: "copy_link" }) });
          await navigator.clipboard.writeText(`${window.location.origin}/store/${encodeURIComponent(post.authorEntityId!)}?post=${encodeURIComponent(post.id)}`);
          notify("Post link copied.");
        } else if (navigator.share) {
          await api(`/v1/social/posts/${post.id}/share`, { method: "POST", body: JSON.stringify({ channel: "external" }) });
          await navigator.share({ title: post.authorName || "Community post", text: post.body || "" });
          notify("Post shared.");
        } else {
          notify("This community post has no public web link yet.");
          return;
        }
      }
      await onChanged();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update the post."); }
    finally { setBusy(false); }
  }
  const emojis = ["😀","😂","🥰","😍","🤩","😎","🙏","👏","👍","❤️","🔥","✨","🎉","💯","🚚","📦","🍲","☕"];
  return <article className={ownerActions ? "merchant-social-card merchant-own-post" : "merchant-social-card"}>
    <div className="merchant-social-post-head">
      <div className="merchant-social-author"><span className="social-author-avatar">{(post.authorName || "M").trim().slice(0, 1).toUpperCase()}</span><span><strong>{post.authorName || "Community member"}</strong><small>{post.authorHandle ? `@${post.authorHandle} · ` : ""}{new Date(post.createdAt).toLocaleString()}</small></span></div>
      {ownerActions ? <details className="social-post-menu"><summary aria-label="Post actions">•••</summary><div className="social-post-menu-items">
        <button onClick={() => ownerActions("edit", post)}>Edit</button>
        <button onClick={() => ownerActions("visibility", post)}>{post.visibility === "private" ? "Make public" : "Make private"}</button>
        <button disabled={busy} onClick={() => void action("share")}>Copy link</button>
        <button className="danger" onClick={() => ownerActions("delete", post)}>Delete</button>
      </div></details> : null}
    </div>
    {post.body ? <p className="merchant-social-body">{post.body}</p> : null}
    {post.media.length ? <div className="social-media-grid">{post.media.slice(0, 5).map((item) => <SecureSocialMedia key={item.id} media={item} />)}</div> : null}
    {post.product ? <LinkedSocialCard title={post.product.name ?? "Product"} subtitle={`${post.product.merchantName ?? "Merchant"} · ${(post.product.priceMinor / 100).toFixed(2)} ${post.product.currency}`} imageUrl={post.product.imageUrl} /> : null}
    {post.promotion ? <LinkedSocialCard title={post.promotion.name ?? "Campaign"} subtitle={post.promotion.code ? `Code ${post.promotion.code}` : "Campaign"} imageUrl={post.promotion.imageUrl} /> : null}
    <div className="merchant-social-counts">{post.likeCount} likes · {post.commentCount} comments · {post.shareCount} shares · {post.repostCount} reposts</div>
    <div className="merchant-social-actions">
      <button disabled={busy} className={post.viewerLiked ? "selected" : "ghost"} onClick={() => void action("like")}>{post.viewerLiked ? "♥ Liked" : "♡ Like"}</button>
      <button disabled={busy} className="ghost" onClick={() => setShowComment((value) => !value)}>Comment</button>
      <button disabled={busy} className={post.viewerReposted ? "selected" : "ghost"} onClick={() => void action("repost")}>{post.viewerReposted ? "Reposted" : "Repost"}</button>
      <button disabled={busy} className="ghost" onClick={() => void action("share")}>Share</button>
      <button disabled={busy} className={post.viewerBookmarked ? "selected" : "ghost"} onClick={() => void action("bookmark")}>{post.viewerBookmarked ? "Saved" : "Save"}</button>
    </div>
    {showComment ? <div className="comment-composer" style={{ marginTop: 10, padding: 14, borderRadius: 16, background: "#fcfcfa", border: "1px solid #d9ddd4", boxShadow: "0 1px 2px rgba(20,24,20,.04)" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        <button type="button" className="ghost" onClick={() => setCommentEmoji((v) => !v)}>{commentEmoji ? "Keyboard" : "Emoji"}</button>
        <label className="ghost" style={{ cursor: commentUploading ? "not-allowed" : "pointer", opacity: commentUploading ? 0.6 : 1 }}>
          Photo
          <input type="file" accept="image/jpeg,image/png,image/webp" style={{ display: "none" }} disabled={commentUploading || busy} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void uploadCommentFile(file).catch((cause) => notify(cause instanceof Error ? cause.message : "Could not upload image.")); }} />
        </label>
        <label className="ghost" style={{ cursor: commentUploading ? "not-allowed" : "pointer", opacity: commentUploading ? 0.6 : 1 }}>
          Video
          <input type="file" accept="video/mp4,video/webm" style={{ display: "none" }} disabled={commentUploading || busy} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void uploadCommentFile(file).catch((cause) => notify(cause instanceof Error ? cause.message : "Could not upload video.")); }} />
        </label>
        <button type="button" className="ghost" disabled={commentUploading || busy} onClick={() => void toggleVoice().catch((cause) => notify(cause instanceof Error ? cause.message : "Microphone is not available."))}>{commentRecording ? "Stop voice" : "Voice"}</button>
      </div>
      {commentEmoji ? <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {emojis.map((emoji) => <button key={emoji} type="button" className="ghost" style={{ minWidth: 40 }} onClick={() => setCommentDraft((value) => `${value}${emoji}`)}>{emoji}</button>)}
      </div> : null}
      {commentUploading || commentMedia ? <div style={{ marginBottom: 10, fontSize: 13, color: "#5f6760", display: "flex", gap: 8, alignItems: "center" }}>
        <span>{commentUploading ? "Uploading attachment..." : `Attachment ready: ${commentMedia?.name}`}</span>
        {!commentUploading && commentMedia ? <button type="button" className="ghost" onClick={() => setCommentMedia(null)}>Remove</button> : null}
      </div> : null}
      <div style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
        <textarea value={commentDraft} onChange={(event) => setCommentDraft(event.target.value)} maxLength={2000} placeholder="Write a comment…" rows={2} style={{ flex: 1, resize: "vertical", borderRadius: 14, border: "1px solid #d7dbd2", padding: "10px 12px", background: "#ffffff" }} />
        <button
          disabled={busy || commentUploading || commentRecording || (!commentDraft.trim() && !commentMedia)}
          onClick={() => void action("comment")}
          style={{ borderRadius: 14, padding: "10px 16px", minWidth: 88, transition: "transform 120ms ease, opacity 120ms ease", transform: busy ? "scale(0.98)" : "scale(1)", opacity: (busy || commentUploading || commentRecording || (!commentDraft.trim() && !commentMedia)) ? 0.6 : 1 }}
        >{busy ? "Sending..." : "Send"}</button>
      </div>
    </div> : null}
  </article>;
}
