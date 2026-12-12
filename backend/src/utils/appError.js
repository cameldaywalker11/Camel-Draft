/*
 * appError.js
 * An error with a message that is safe to show the player and an HTTP status.
 *   throw new AppError('Wrong phone number or PIN.', 401);
 * server.js shows the message for these and hides details of every other error.
 */
class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}
module.exports = AppError;
