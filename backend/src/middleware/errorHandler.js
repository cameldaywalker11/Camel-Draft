/*
 * errorHandler.js
 * notFound: any address we do not have.
 * errorHandler: errors we threw on purpose (AppError) show their message;
 * every other error is logged here and the player only sees a general message.
 */
function notFound(req, res) {
  res.status(404).json({ message: 'Not found.' });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err.expose) return res.status(err.status || 400).json({ message: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'The request was not valid.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ message: 'The request is too large.' });
  console.error(err);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
}

module.exports = { notFound, errorHandler };
