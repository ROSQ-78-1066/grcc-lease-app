import { NextResponse } from "next/server";
import { findRentRollRow, readLatestRentRoll, rentRollPath } from "@/lib/rentroll";
import { withAuth } from "@/lib/session";

export const runtime = "nodejs";

// GET ?suite=3532 — security deposit currently held for that suite, from the latest rent roll in CONFIG/Rent Roll
export const GET = withAuth(async (_s, storage, req) => {
  const suite = new URL(req.url).searchParams.get("suite") || "";
  const rr = await readLatestRentRoll(storage);
  if (!rr) return NextResponse.json({ found: false, message: `No rent roll in ${rentRollPath()}` });
  const row = suite ? findRentRollRow(rr, suite) : null;
  return NextResponse.json({
    found: !!row,
    fileName: rr.fileName,
    asOf: rr.asOf,
    ...(row ? { tenant: row.tenant, deposit: row.deposit, unitLabel: row.unitLabel, leaseFrom: row.leaseFrom, leaseTo: row.leaseTo } : {}),
  });
});
