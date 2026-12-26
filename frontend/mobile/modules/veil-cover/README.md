# veil-cover

This module holds a cover that is drawn beforehand and hidden, and shows it itself in `onPause`: in time for the picture Android takes for the list of recent apps, and before the first frame after coming back.

- When no window of the app has the attention, as under the list of recent apps or the notifications, the module shows the cover and says so with the event `under`. It asks for the windows with `WindowInspector` (Android 10), and leaves two apps side by side as they are.
- A sheet is a window of its own. The module holds it invisible for as long as the cover is up, by the same list of windows.
- What is inside is an ordinary React view (`components/start/CoverPicture.tsx`).
- `phoneAsks(true)` while the phone puts a question of ours over the app, a passkey, its lock or a permission: that is not leaving.
- `release()` when the app's own cover (`components/LockView.tsx`) has taken over.
- If nobody releases it, it lets go by itself 1.5 seconds after coming back.

It also colours Android's three buttons: `barButtons(true)` makes them dark, for a light colour of the app below them, and takes away the grey band that Android lays behind them. `components/kit/lowest.ts` says which colour that is.

It is native: it takes effect with the next build.
