import { db } from "../../../../lib/db";
import { removeNote } from "../../../../lib/notes";

export const DELETE = async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  await removeNote(db, Number((await params).id));
  return new Response(null, { status: 204 });
};

async function patchNote(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { body } = await request.json();
  return Response.json(await db.note.update({ where: { id: Number((await params).id) }, data: { body } }));
}

export { patchNote as PATCH };
