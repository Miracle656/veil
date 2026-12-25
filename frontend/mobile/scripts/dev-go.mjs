/**
 * Opens a screen of the development build by its address, for looking at it:
 *   node scripts/dev-go.mjs /ui
 *   node scripts/dev-go.mjs '/ui?show=deck&tool=yield'
 * It speaks to the app through Metro (port 8082, or METRO_PORT). Links from outside
 * cannot do this: see lib/deepLinks.ts.
 */
const port = process.env.METRO_PORT ?? '8082';
const to = process.argv[2];
if (!to?.startsWith('/')) throw new Error('Say where to: /ui');
const pages = await (await fetch(`http://localhost:${port}/json/list`)).json();
const page = pages.find((p) => p.reactNative?.capabilities?.prefersFuseboxFrontend) ?? pages[0];
if (!page) throw new Error('No app is connected to Metro.');
const socket = new WebSocket(page.webSocketDebuggerUrl.replace(/\[::1?\]|0\.0\.0\.0/, 'localhost'));
await new Promise((ok, no) => {
  socket.onopen = ok;
  socket.onerror = () => no(new Error('Metro did not let us in.'));
});
socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `veilGo(${JSON.stringify(to)}), 'opened'` } }));
await new Promise((done) => {
  socket.onmessage = (message) => {
    const answer = JSON.parse(message.data);
    if (answer.id !== 1) return;
    console.log(answer.result?.result?.value ?? answer.result?.exceptionDetails?.text ?? answer);
    done();
  };
  setTimeout(done, 5000);
});
socket.close();
