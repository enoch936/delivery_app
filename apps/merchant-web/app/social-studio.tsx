"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

type SocialProfile = { entityType: string; id: string; displayName: string; handle: string | null; bio: string | null; visibility: string; followerCount: number; postCount: number };
type SocialPost = { id: string; authorName: string; authorType: string; body: string | null; createdAt: string; likeCount: number; commentCount: number; shareCount: number; media: Array<{ id: string; contentType: string; url: string }>; product: { id: string; name: string | null; priceMinor: number; currency: string; merchantName: string | null } | null; promotion: { name: string | null; code: string | null } | null };
type Product = { id: string; displayName: string; basePriceMinor: number; currency: string; isAvailable: boolean };
type Promotion = { id: string; displayName: string; code: string; isActive: boolean };
type FollowRequest = { userId: string; displayName: string | null; handle: string | null; createdAt: string };
type Conversation = { id: string; status: string; latestMessage: string | null; counterpartName: string | null; counterpartType: string; lastMessageAt: string | null };
type Message = { id: string; senderUserId: string; senderName: string | null; body: string; createdAt: string };

type StudioTab = "publish" | "posts" | "requests" | "inbox";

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

export function SocialStudio({ merchantId, merchantName, notify }: { merchantId: string; merchantName: string; notify: (message: string) => void }) {
  const [tab, setTab] = useState<StudioTab>("publish");
  const [profile, setProfile] = useState<SocialProfile | null>(null);
  const [posts, setPosts] = useState<SocialPost[]>([]);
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
  const [productId, setProductId] = useState("");
  const [promotionId, setPromotionId] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [reply, setReply] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);

  const root = `/v1/social/merchants/${merchantId}`;

  const load = useCallback(async () => {
    setError(null);
    const results = await Promise.allSettled([
      api<SocialProfile>(`${root}/studio/profile`),
      api<{ items: SocialPost[] }>(`${root}/studio/posts?limit=30`),
      api<{ products: Product[] }>("/v1/merchant/menu"),
      api<{ items: Promotion[] }>("/v1/merchant/promotions"),
      api<{ items: FollowRequest[] }>(`${root}/follow-requests?limit=50`),
      api<{ items: Conversation[] }>(`${root}/conversations?limit=50`)
    ]);
    const failures = results.filter((result) => result.status === "rejected");
    const profileResult = results[0];
    const postResult = results[1];
    const menuResult = results[2];
    const promotionResult = results[3];
    const requestResult = results[4];
    const conversationResult = results[5];
    if (profileResult?.status === "fulfilled") {
      setProfile(profileResult.value); setHandle(profileResult.value.handle ?? ""); setBio(profileResult.value.bio ?? ""); setVisibility(profileResult.value.visibility);
    }
    if (postResult?.status === "fulfilled") setPosts(postResult.value.items ?? []);
    if (menuResult?.status === "fulfilled") setProducts(menuResult.value.products ?? []);
    if (promotionResult?.status === "fulfilled") setPromotions(promotionResult.value.items ?? []);
    if (requestResult?.status === "fulfilled") setRequests(requestResult.value.items ?? []);
    if (conversationResult?.status === "fulfilled") setConversations(conversationResult.value.items ?? []);
    if (failures.length === results.length) {
      const firstFailure = failures[0];
      setError(firstFailure?.status === "rejected" && firstFailure.reason instanceof Error ? firstFailure.reason.message : "The social workspace could not load.");
    }
    setLoading(false);
  }, [root]);

  useEffect(() => { void load(); }, [load]);

  const activeProducts = useMemo(() => products.filter((product) => product.isAvailable), [products]);
  const activePromotions = useMemo(() => promotions.filter((promotion) => promotion.isActive), [promotions]);

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault(); setBusy(true);
    try {
      const updated = await api<SocialProfile>(`${root}/profile`, { method: "POST", body: JSON.stringify({ handle: handle.trim() || null, bio: bio.trim(), visibility }) });
      setProfile(updated); notify("Social profile saved.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save the social profile."); }
    finally { setBusy(false); }
  }

  async function uploadFile(file: File, index: number): Promise<string> {
    const allowed = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm"]);
    const maximum = file.type.startsWith("video/") ? 25 * 1024 * 1024 : 8 * 1024 * 1024;
    if (!allowed.has(file.type) || file.size < 1 || file.size > maximum) throw new Error(`${file.name}: use JPEG, PNG, WebP, MP4, or WebM within the upload size limit.`);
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
    try { await api(`${root}/posts/${postId}`, { method: "DELETE" }); notify("Post removed from the storefront feed."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not remove the post."); }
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
        <div className="stat-card"><span>Followers</span><strong>{profile?.followerCount ?? 0}</strong></div>
        <div className="stat-card"><span>Published posts</span><strong>{profile?.postCount ?? 0}</strong></div>
        <div className="stat-card"><span>Requests</span><strong>{requests.length}</strong></div>
        <div className="stat-card"><span>Messages</span><strong>{conversations.length}</strong></div>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </section>

    <section className="panel stack">
      <div className="toolbar-inline">
        {(["publish", "posts", "requests", "inbox"] as const).map((value) => <button key={value} className={tab === value ? "selected" : "ghost"} onClick={() => setTab(value)}>{({ publish: "Publish", posts: "Posts", requests: "Follow requests", inbox: "Inbox" })[value]}{value === "requests" && requests.length ? ` · ${requests.length}` : ""}</button>)}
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
            <label>Link a product<select value={productId} onChange={(event) => { setProductId(event.target.value); if (event.target.value) setPromotionId(""); }}><option value="">No product</option>{activeProducts.map((product) => <option key={product.id} value={product.id}>{product.displayName}</option>)}</select></label>
            <label>Link a campaign<select value={promotionId} onChange={(event) => { setPromotionId(event.target.value); if (event.target.value) setProductId(""); }}><option value="">No campaign</option>{activePromotions.map((promotion) => <option key={promotion.id} value={promotion.id}>{promotion.displayName} · {promotion.code}</option>)}</select></label>
          </div>
          <label>Post visibility<select value={postVisibility} onChange={(event) => setPostVisibility(event.target.value)}><option value="public">Public</option><option value="followers">Followers</option><option value="private">Managers only</option></select></label>
          <label>Photos or video<input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" multiple onChange={(event) => setFiles(Array.from(event.target.files ?? []))} /></label>
          {files.length ? <p className="fine-print">{files.map((file) => `${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)`).join(" · ")}</p> : null}
          {progress ? <p className="fine-print">{progress}</p> : null}
          <button disabled={busy}>{busy ? "Publishing…" : "Publish update"}</button>
        </form>
      </div> : null}

      {tab === "posts" ? <div className="stack">
        <div className="panel-head"><div><p className="eyebrow">CONTENT</p><h3>Business updates</h3></div></div>
        {!posts.length ? <p className="muted">Your business has not published a social update yet.</p> : posts.map((post) => <article className="flag-row" key={post.id}>
          <div className="stack" style={{ gap: ".35rem", flex: 1 }}>
            <strong>{post.body || post.product?.name || post.promotion?.name || "Media post"}</strong>
            <p>{post.createdAt ? new Date(post.createdAt).toLocaleString() : ""} · {post.likeCount} likes · {post.commentCount} comments · {post.shareCount} shares</p>
            {post.product ? <small>Product: {post.product.name ?? "Catalog item"}</small> : null}
            {post.promotion ? <small>Campaign: {post.promotion.name ?? "Promotion"} · {post.promotion.code}</small> : null}
            {post.media.length ? <small>{post.media.length} attached image/video item{post.media.length === 1 ? "" : "s"}</small> : null}
          </div>
          <button className="ghost danger" onClick={() => void removePost(post.id)}>Remove</button>
        </article>)}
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
    </section>
  </div>;
}
