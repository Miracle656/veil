/**
 * Stand-in for Sentry's feedback form for browsers (see metro.slim.js).
 * `@sentry/browser` prepares the form while it loads, so these have to be
 * functions; nothing in the app ever opens it.
 */
const none = () => ({ name: 'Feedback' });

export const buildFeedbackIntegration = () => none;
export const feedbackModalIntegration = none;
export const feedbackScreenshotIntegration = none;
export function getFeedback() {
  return undefined;
}
export function sendFeedback() {
  return Promise.reject(new Error('The feedback form for browsers is not part of the app.'));
}
