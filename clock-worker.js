// Timer inside a dedicated Worker (see clock.js): it keeps its rate while the page is hidden.
let timer = null;
onmessage = ({data: ms}) => {
  clearInterval(timer);
  timer = ms > 0 ? setInterval(() => postMessage(0), ms) : null;
};
