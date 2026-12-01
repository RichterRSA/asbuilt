import type { PrismaClient } from "@prisma/client";
import { db } from "./db";

export function listNotes(userId: number) {
  return db.note.findMany({ where: { userId } });
}

export function addNote(userId: number, body: string, tags: string[]) {
  return db.$transaction(async (tx) => {
    const note = await tx.note.create({ data: { userId, body } });
    await tx.tag.createMany({ data: tags.map((name) => ({ name })) });
    return note;
  });
}

export async function removeNote(client: PrismaClient, id: number) {
  await client.note.delete({ where: { id } });
}

export function noteCounts() {
  return db.$queryRaw`SELECT u.email, count(n.id) FROM "users" u JOIN notes n ON n."userId" = u.id GROUP BY u.email`;
}
