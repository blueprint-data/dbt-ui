import { NextResponse } from "next/server";
import { getDb } from "@/lib/server/db";

export const runtime = "nodejs";

const RESULTS_PER_TYPE = 30;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q") ?? "";

  if (!q.trim()) {
    return NextResponse.json({ results: [] });
  }

  const db = await getDb();

  try {
    const term = q.trim().toLowerCase();
    const like = `%${term}%`;
    // Each type has its own limit, so matching columns cannot crowd out models and metrics.
    const search = (docType: "model" | "column") =>
      db.all(
        `SELECT
          doc_type,
          doc_id,
          model_unique_id,
          name,
          description
        FROM search_docs
        WHERE doc_type = ?
          AND (LOWER(name) LIKE ? OR LOWER(description) LIKE ? OR LOWER(tags) LIKE ?)
        ORDER BY LOWER(name) = ? DESC, LOWER(name) LIKE ? DESC, name
        LIMIT ?`,
        [docType, like, like, like, term, like, RESULTS_PER_TYPE]
      ) as Array<{
        doc_type: string;
        doc_id: string;
        model_unique_id: string;
        name: string;
        description?: string;
      }>;

    const results = [...search("model"), ...search("column")];

    return NextResponse.json({ results });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
