import { NextResponse } from "next/server";
import { fileExecutedLeases } from "@/lib/filing";
import { withAuth } from "@/lib/session";

export const runtime = "nodejs";
export const maxDuration = 300;

// POST — manual "Sync / File Executed Copy" button on the dashboard
// Body: { force?: string[] } — paths to file even though the name check flagged them.
export const POST = withAuth(async (_s, storage, req) => {
  const body = (await req.json().catch(() => ({}))) as { force?: string[] };
  return NextResponse.json(await fileExecutedLeases(storage, undefined, { force: body.force }));
});
