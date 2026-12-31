export const dynamic = "force-dynamic";

export function GET() {
  const teamId = process.env.APPLE_TEAM_ID?.trim();
  const details = teamId && /^[A-Z0-9]{10}$/.test(teamId)
    ? [{ appID: `${teamId}.com.deliveryapp.customerMobile`, paths: ["/menu/qr/*", "/p/*"] }]
    : [];
  return Response.json(
    { applinks: { apps: [], details } },
    { headers: { "cache-control": "public, max-age=300" } }
  );
}
