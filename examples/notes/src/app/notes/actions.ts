"use server";

import { db } from "../../lib/db";

export async function archiveNote(id: number) {
  await db.note.update({ where: { id }, data: { body: "" } });
}

export const pinNote = async (id: number) => {
  await db.note.findUnique({ where: { id } });
};

export type NoteId = number;
