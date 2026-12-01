import { noteCounts } from "../../../lib/notes";

export async function GET() {
  return Response.json(await noteCounts());
}
