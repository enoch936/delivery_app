export const dynamic = "force-dynamic";

function fingerprints(): string[] {
  return (process.env.ANDROID_APP_LINK_SHA256 ?? "")
    .split(",")
    .map((value) => value.replace(/[^0-9a-f]/gi, "").toUpperCase())
    .filter((value) => /^[0-9A-F]{64}$/.test(value))
    .map((value) => value.match(/.{2}/g)?.join(":") ?? value);
}

export function GET() {
  const sha256CertFingerprints = fingerprints();
  return Response.json(
    sha256CertFingerprints.length === 0 ? [] : [{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "com.deliveryapp.customer_mobile",
        sha256_cert_fingerprints: sha256CertFingerprints
      }
    }],
    { headers: { "cache-control": "public, max-age=300" } }
  );
}
