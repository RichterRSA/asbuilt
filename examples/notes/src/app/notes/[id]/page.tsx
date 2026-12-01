import { db } from "../../../lib/db";

export default async function NotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const note = await db.note.findUnique({ where: { id: Number(id) } });

  async function save(form: FormData) {
    "use server";
    await db.note.update({ where: { id: Number(id) }, data: { body: String(form.get("body")) } });
  }

  return <form action={save}><textarea name="body" defaultValue={note?.body} /></form>;
}
