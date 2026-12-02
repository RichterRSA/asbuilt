const express = require('express');
const routes = require('./routes');
const { requireStaff } = require('~/middleware/auth');

const app = express();
app.use(express.json());

app.get('/healthz', function health(req, res) {
  res.json({ ok: true });
});

app.use('/api/patients', requireStaff, routes.patients);
app.use('/api/appointments', requireStaff, routes.appointments);

module.exports = app;
