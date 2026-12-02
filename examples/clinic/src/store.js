// An in-memory store; a real deployment would put a database behind the same calls.
const rows = { patients: [], notes: [], appointments: [] };
let next = 1;

const add = (table, row) => {
  const saved = { id: String(next++), ...row };
  rows[table].push(saved);
  return saved;
};

module.exports = {
  patients: {
    list: async ({ search }) => rows.patients.filter((p) => !search || p.name.includes(search)),
    create: async (patient) => add('patients', patient),
    find: async (id) => rows.patients.find((p) => p.id === id),
  },
  notes: {
    forPatient: async (patientId) => rows.notes.filter((n) => n.patientId === patientId),
    add: async (patientId, authorId, text) => add('notes', { patientId, authorId, text }),
  },
  appointments: {
    between: async (from, to) => rows.appointments.filter((a) => a.at >= from && a.at <= to),
    book: async (appointment) => add('appointments', appointment),
    cancel: async (id) => {
      rows.appointments = rows.appointments.filter((a) => a.id !== id);
    },
  },
};
