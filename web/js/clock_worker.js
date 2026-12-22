/**
 * Timer for the live sequencer. Browsers slow a page's own timers down to one tick per second
 * when its tab is hidden, which would break up playback on the TD-3; worker timers keep running.
 */
let timer = null;
onmessage = (ev) => {
  clearInterval(timer);
  timer = ev.data > 0 ? setInterval(() => postMessage(0), ev.data) : null;
};
