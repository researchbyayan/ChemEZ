// The main window uses an opaque dark surface (#0c120f), so the backdrop behind the
// wordmark is always dark. Avoid spawning osascript/sips subprocesses or polling timers.
function watchBackdrop(window, send) {
  let closed = false;
  const emitDark = () => {
    if (closed || !window || window.isDestroyed()) return;
    send('dark');
  };
  window.webContents.on('did-finish-load', emitDark);
  window.on('closed', () => { closed = true; });
}
module.exports = { watchBackdrop };
