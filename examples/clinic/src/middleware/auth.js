function requireStaff(req, res, next) {
  if (!req.user?.staff) return res.sendStatus(401);
  next();
}

module.exports = { requireStaff };
