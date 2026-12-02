const express = require('express');
const store = require('~/store');

const router = express.Router();

router
  .route('/')
  .get(async function listAppointments(req, res) {
    res.json(await store.appointments.between(req.query.from, req.query.to));
  })
  .post(async function bookAppointment(req, res) {
    res.status(201).json(await store.appointments.book(req.body));
  });

// Built ahead of the design: cancelling isn't in it yet.
router.delete('/:id', async function cancelAppointment(req, res) {
  await store.appointments.cancel(req.params.id, req.user.id);
  res.sendStatus(204);
});

module.exports = router;
