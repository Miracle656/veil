import app from '../../../package.json';

/**
 * React Native looks up in the layout where a pressed button is, and ends the press when
 * the finger is somewhere else. What Reanimated moves (a sheet that comes up, a card, the
 * tab bar) has to be in the layout where it is seen. With this setting of Reanimated it is
 * only drawn there. The app says no to it itself, whatever a later version does by default.
 */
it('has every button in the layout where it is seen, so a press is taken the first time', () => {
  expect(app.reanimated.staticFeatureFlags.ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS).toBe(false);
});
