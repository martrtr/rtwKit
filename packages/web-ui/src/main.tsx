import { readThemePreference } from './theme-preference';
import { installCssSnippets } from './css-snippets';
import { createRoot } from 'react-dom/client';
import { RootBridge, BridgeError, applyTheme, getLocale, setActiveLocaleScope, subscribeLocale } from '@rintawa/bridge';
import { Button, NotificationProvider, Status } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';
import '@rintawa/ui/style.css';
import 'dockview-react/dist/styles/dockview.css';
import './style.css';
import { App } from './App';

applyTheme(readThemePreference());
installCssSnippets();
document.documentElement.lang = getLocale(null);
const root = createRoot(document.getElementById('root')!);
let bridge: RootBridge | null = null;
subscribeLocale(() => { if (!bridge) document.documentElement.lang = getLocale(null); });
let connecting = false;
let connected = false;
let connectionMessage = "Connection unavailable. Check that Rintawa is running and reconnect.";
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

function render() {
  if (bridge) {
    root.render(<NotificationProvider translate={t}><App bridge={bridge} disconnected={!connected} reconnecting={connecting} onReconnect={reconnect} /></NotificationProvider>);
  } else {
    setActiveLocaleScope(null);
    root.render(<ConnectionScreen connecting={connecting} message={connectionMessage} reconnect={reconnect}/>);
  }
}
function ConnectionScreen({connecting,message,reconnect}: {connecting:boolean;message:string;reconnect:()=>void}) {
  useLocale();
  return <main className="connection-error"><h1>Rintawa</h1><Status error={!connecting}>{connecting?t('Connecting…'):t(message)}</Status><Button disabled={connecting} onClick={reconnect}>{t('Reconnect')}</Button></main>;
}

function hasSession() {
  try { return !!sessionStorage.getItem('rintawa.session'); } catch { return false; }
}

async function connect(attempt = 0) {
  connecting = true;
  render();
  try {
    const next = await RootBridge.connect();
    bridge = next;
    connected = true;
    connecting = false;
    next.onDisconnect(() => {
      // Logout revokes the token and explicitly navigates away. Do not
      // reconnect an absent/revoked credential or replay any domain action.
      if (bridge !== next || !hasSession()) return;
      connected = false;
      connecting = true;
      render();
      reconnectTimer = setTimeout(() => void connect(0), 300);
    });
    render();
  } catch (error) {
    if (error instanceof BridgeError && error.code === 'authentication-required') {
      bridge = null; connected = false; connecting = false;
      connectionMessage = 'Private access is enabled. Open the private launch URL from Rintawa.';
      render(); return;
    }
    connectionMessage = error instanceof BridgeError && error.code === 'session-unavailable'
      ? 'All browser sessions are in use. Close another Rintawa tab and reconnect.'
      : 'Connection unavailable. Check that Rintawa is running and reconnect.';
    // Replacing the Web Runtime can take several seconds to rebind the listener.
    const retries = import.meta.env.VITE_RTWKIT_WATCH === '1' ? 9 : bridge ? 5 : 2;
    if (hasSession() && attempt < retries) {
      reconnectTimer = setTimeout(() => void connect(attempt + 1), 750 * (attempt + 1));
      return;
    }
    connecting = false;
    render();
  }
}

function reconnect() {
  if (connecting) return;
  clearTimeout(reconnectTimer);
  void connect();
}

void connect();
// Opening a private launch URL in an already open root tab may be a
// same-document fragment navigation. Admit it through the same handshake.
window.addEventListener('hashchange', () => {
  if (!connected && !connecting && location.hash) reconnect();
});
