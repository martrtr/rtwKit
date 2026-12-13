import { activeCssSnippets, applyCssSnippets, disableCssSnippets, subscribeCssSnippets, cssRecoveryKey } from './css-snippets';

const ready = 'rtwkit:home-theme-ready';
const disable = 'rtwkit:home-theme-disable';

// Home is an opaque iframe. The port belongs to the mounted Home document.
export function bindHomeTheme(frame: HTMLIFrameElement): () => void {
  const nonce = new URLSearchParams(new URL(frame.src).hash.slice(1)).get('rtwBridge');
  let port: MessagePort | undefined;
  const send = () => port?.postMessage(activeCssSnippets());
  const receive = (event: MessageEvent) => {
    if (port || !nonce || event.source !== frame.contentWindow || event.origin !== 'null' ||
        event.data?.type !== ready || event.data.nonce !== nonce || event.ports.length !== 1) return;
    port = event.ports[0];
    port.onmessage = ({ data }) => { if (data === disable) disableCssSnippets(); };
    send();
  };
  window.addEventListener('message', receive);
  const unsubscribe = subscribeCssSnippets(send);
  return () => { window.removeEventListener('message', receive); unsubscribe(); port?.close(); };
}

export function receiveHomeTheme(): void {
  const nonce = new URLSearchParams(location.hash.slice(1)).get('rtwBridge');
  if (window.parent === window || !nonce) return;
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data }) => { if (Array.isArray(data) && data.every(sheet => typeof sheet === 'string')) applyCssSnippets(data); };
  window.addEventListener('keydown', event => {
    if (!cssRecoveryKey(event)) return;
    event.preventDefault();
    if (!event.repeat) port1.postMessage(disable);
  }, true);
  window.parent.postMessage({ type: ready, nonce }, location.origin, [port2]);
}
