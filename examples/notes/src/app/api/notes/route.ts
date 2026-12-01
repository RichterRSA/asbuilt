import { addNote, listNotes } from "../../../lib/notes";

export async function GET() {
  return Response.json(await listNotes(1));
}

export async function POST(request: Request) {
  const { body, tags } = await request.json();
  return Response.json(await addNote(1, body, tags), { status: 201 });
}
