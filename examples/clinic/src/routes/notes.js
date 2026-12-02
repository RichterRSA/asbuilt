const { Router } = require('express');
const store = require('~/store');

const router = Router({ mergeParams: true });

router.get('/', async function listNotes(req, res) {
  res.json(await store.notes.forPatient(req.params.patientId));
});

router.post('/', async function addNote(req, res) {
  const note = await store.notes.add(req.params.patientId, req.user.id, req.body.text);
  res.status(201).json(note);
});

module.exports = router;
