import { deflateSync } from "node:zlib";
import { randomInt } from "node:crypto";

const base = process.argv[2] ?? "https://delivery-app-api-v2i0.onrender.com";
const mode = process.argv[3] ?? "upload";

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x += 1) {
      const offset = row + 1 + x * 4;
      raw[offset] = (x * 2) % 256;
      raw[offset + 1] = (y * 2) % 256;
      raw[offset + 2] = 200;
      raw[offset + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

async function call(path, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) }
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text.slice(0, 200);
  }
  return { status: response.status, body };
}

async function signIn() {
  const phoneE164 = `+2519${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
  const challenge = await call("/api/v1/auth/otp/request", { method: "POST", body: JSON.stringify({ phoneE164 }) });
  if (challenge.status !== 202) throw new Error(`otp request failed: ${challenge.status} ${JSON.stringify(challenge.body)}`);
  const verify = await call("/api/v1/auth/otp/verify", {
    method: "POST",
    body: JSON.stringify({ phoneE164, challengeId: challenge.body.challengeId, code: process.env.OTP_CODE ?? "123456" })
  });
  if (verify.status !== 201) throw new Error(`otp verify failed: ${verify.status} ${JSON.stringify(verify.body)}`);
  return verify.body;
}

if (mode === "verify") {
  const userId = process.argv[4];
  if (!userId) throw new Error("userId required");
  const response = await fetch(`${base}/api/v1/users/${userId}/avatar`);
  const bytes = Buffer.from(await response.arrayBuffer());
  console.log(JSON.stringify({
    status: response.status,
    contentType: response.headers.get("content-type"),
    bytes: bytes.length,
    isPng: bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  }));
  process.exit(response.status === 200 ? 0 : 1);
}

const session = await signIn();
const token = session.accessToken;
const userId = session.user.id;
const image = png(128);
const upload = await call("/api/v1/users/me/avatar", {
  method: "POST",
  headers: { authorization: `Bearer ${token}` },
  body: JSON.stringify({ fileName: "check.png", contentType: "image/png", dataBase64: image.toString("base64") })
});
console.log("upload", upload.status, upload.body?.avatarUrl ?? JSON.stringify(upload.body));
if (upload.status >= 300) process.exit(1);

const fetched = await fetch(`${base}${upload.body.avatarUrl}`);
const bytes = Buffer.from(await fetched.arrayBuffer());
console.log(JSON.stringify({
  profile: { userId, avatarUrl: upload.body.avatarUrl },
  fetched: fetched.status,
  contentType: fetched.headers.get("content-type"),
  bytes: bytes.length,
  identical: bytes.equals(image)
}));

const removed = await fetch(`${base}/api/v1/users/me/avatar`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } }).then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }));
console.log("remove", removed.status, removed.body?.avatarUrl ?? null);
