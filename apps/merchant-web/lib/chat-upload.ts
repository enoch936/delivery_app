import { apiBaseUrl, loadSession } from "./api";

const CHAT_MEDIA_CHUNK_BYTES = 512 * 1024;

type ChatUploadResult = {
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  fileName: string;
};

async function readError(response: Response, fallback: string) {
  const text = await response.text().catch(() => "");
  try {
    const json = JSON.parse(text) as { message?: string | string[]; error?: { message?: string } };
    const message = json.message ?? json.error?.message;
    if (Array.isArray(message)) return message.join(", ");
    if (typeof message === "string" && message.trim()) return message;
  } catch {
    // ignore
  }
  return text.trim() || fallback;
}

function authHeaders() {
  const token = loadSession()?.accessToken;
  return token ? { authorization: `Bearer ${token}` } : {};
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function uploadChatMedia(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<ChatUploadResult> {
  const maxBytes = 10 * 1024 * 1024;
  if (file.size <= 0) throw new Error(`"${file.name}" is empty. Choose a non-empty file.`);
  if (file.size > maxBytes) {
    throw new Error(`"${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Chat attachments must be 10 MB or smaller.`);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentType = (file.type || "application/octet-stream").split(";")[0]?.trim() || "application/octet-stream";
  const checksumSha256 = await sha256Hex(bytes);
  const base = apiBaseUrl();

  const start = await fetch(`${base}/v1/conversations/media/uploads`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    body: JSON.stringify({ fileName: file.name, contentType, sizeBytes: file.size, checksumSha256 }),
  });
  if (!start.ok) throw new Error(await readError(start, `Could not start upload for "${file.name}".`));
  const started = (await start.json()) as { uploadId: string; chunkSizeBytes?: number };
  const uploadId = started.uploadId;
  const chunkSize = Math.max(64 * 1024, Math.min(started.chunkSizeBytes ?? CHAT_MEDIA_CHUNK_BYTES, CHAT_MEDIA_CHUNK_BYTES));

  const totalChunks = Math.max(1, Math.ceil(bytes.length / chunkSize));
  for (let index = 0; index < totalChunks; index += 1) {
    const chunk = bytes.subarray(index * chunkSize, Math.min(bytes.length, (index + 1) * chunkSize));
    const response = await fetch(`${base}/v1/conversations/media/uploads/${uploadId}/chunks/${index}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders() },
      body: JSON.stringify({
        dataBase64: toBase64(chunk),
        checksumSha256: await sha256Hex(chunk),
      }),
    });
    if (!response.ok) {
      throw new Error(await readError(response, `Could not upload "${file.name}" (part ${index + 1}/${totalChunks}).`));
    }
    onProgress?.(Math.round(((index + 1) / totalChunks) * 100));
  }

  const complete = await fetch(`${base}/v1/conversations/media/uploads/${uploadId}/complete`, {
    method: "POST",
    headers: authHeaders(),
  });
  if (!complete.ok) throw new Error(await readError(complete, `Could not finish uploading "${file.name}".`));
  const completed = (await complete.json()) as { contentType?: string; sizeBytes?: number; fileName?: string };
  return {
    storageKey: uploadId,
    contentType: completed.contentType || contentType,
    sizeBytes: completed.sizeBytes || file.size,
    fileName: completed.fileName || file.name,
  };
}

export function isImageContentType(contentType: string) {
  return contentType.toLowerCase().startsWith("image/");
}

export function isAudioContentType(contentType: string) {
  return contentType.toLowerCase().startsWith("audio/");
}

export function isVideoContentType(contentType: string) {
  return contentType.toLowerCase().startsWith("video/");
}
