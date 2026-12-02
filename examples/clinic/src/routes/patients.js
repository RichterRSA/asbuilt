const express = require('express');
const notes = require('./notes');
const store = require('~/store');

const router = express.Router();

router.get('/', async function listPatients(req, res) {
  res.json(await store.patients.list({ search: req.query.q }));
});

router.post('/', async function registerPatient(req, res) {
  res.status(201).json(await store.patients.create(req.body));
});

router.get('/:id', async function showPatient(req, res) {
  const patient = await store.patients.find(req.params.id);
  if (!patient) return res.sendStatus(404);
  res.json(patient);
});

router.use('/:patientId/notes', notes);

module.exports = router;
