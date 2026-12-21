"use client";

import { useEffect, useRef, useState } from "react";
import { api, apiBaseUrl } from "../lib/api";

type SelfProfile = { displayName: string | null; avatarUrl: string | null; phoneE164: string | null };

function avatarSource(url: string | null): string | null {
  const raw = url?.trim();
  if (!raw) return null;
  // Photos are stored as server-relative paths; the console talks to a different origin.
  return raw.startsWith("/") ? new URL(raw, apiBaseUrl().replace(/\/api$/, "")).toString() : raw;
}

/** Downscale in the browser so uploads stay small, fast and within server limits. */
async function prepareAvatarUpload(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose a photo smaller than 8 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 64 || bitmap.height < 64) throw new Error("Choose an image at least 64×64 pixels.");
    const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot process images.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
    if (!blob) throw new Error("Could not prepare that photo.");
    if (blob.size > 2 * 1024 * 1024) throw new Error("The processed photo is too large. Try a smaller image.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { fileName: "profile-photo.jpg", contentType: "image/jpeg", dataBase64: btoa(binary) };
  } finally {
    bitmap.close();
  }
}

export function AccountPhoto({ name }: { name: string | null }) {
  const [profile, setProfile] = useState<SelfProfile | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void api<SelfProfile>("/v1/users/me")
      .then((loaded) => setProfile({ displayName: loaded.displayName, avatarUrl: loaded.avatarUrl, phoneE164: loaded.phoneE164 }))
      .catch(() => undefined);
  }, []);

  const label = profile?.displayName ?? name ?? "";
  const source = avatarSource(profile?.avatarUrl ?? null);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const payload = await prepareAvatarUpload(file);
      setProfile(await api<SelfProfile>("/v1/users/me/avatar", { method: "POST", body: JSON.stringify(payload) }));
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the profile photo.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      setProfile(await api<SelfProfile>("/v1/users/me/avatar", { method: "DELETE" }));
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove the profile photo.");
    } finally {
      setBusy(false);
    }
  };

  return <div style={{ position: "relative" }}>
    <button
      type="button"
      onClick={() => setOpen((value) => !value)}
      disabled={busy}
      aria-label="Profile photo options"
      aria-expanded={open}
      style={{ background: "none", border: 0, padding: 0, cursor: busy ? "progress" : "pointer", display: "grid" }}
    >
      <span className="avatar" style={{
        backgroundImage: source ? `url(${source})` : undefined,
        backgroundSize: "cover",
        backgroundPosition: "center",
        color: source ? "transparent" : undefined
      }}>
        {source ? null : (label || "OP").slice(0, 2).toUpperCase()}
      </span>
    </button>
    <input
      ref={input}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      hidden
      onChange={(event) => void upload(event.target.files?.[0])}
    />
    {open ? <div className="panel" style={{ position: "absolute", right: 0, top: "calc(100% + .5rem)", zIndex: 40, display: "grid", gap: ".3rem", padding: ".45rem", minWidth: 190 }}>
      <button className="ghost" disabled={busy} onClick={() => input.current?.click()}>
        {profile?.avatarUrl ? "Replace photo" : "Add photo"}
      </button>
      {profile?.avatarUrl ? <button className="ghost" disabled={busy} onClick={() => void remove()}>Remove photo</button> : null}
      {error ? <small style={{ color: "#b42318", padding: "0 .3rem", maxWidth: 240 }}>{error}</small> : null}
    </div> : null}
  </div>;
}
