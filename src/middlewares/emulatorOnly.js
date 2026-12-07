module.exports = function emulatorOnly(req, res, next) {
  if (process.env.FIRESTORE_MODE !== 'cloud') return next();
  return res.status(503).json({
    success: false,
    message: 'Luồng cũ này chưa được bật trên Cloud Firestore.',
  });
};
