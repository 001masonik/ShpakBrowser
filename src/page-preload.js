// Preload for ordinary web pages. Exposes nothing to the page.
// Its only job: switch off "conditional" passkey requests (the autofill-style passkey
// sign-in). Electron has no autofill UI for them, so Windows shows its
// "Choose a passkey" dialog on every Google page load. Passkeys still work when you
// press a "Sign in with a passkey" button yourself.
const { contextBridge } = require('electron');
const GPC = (process.argv || []).includes('--shpak-gpc');

try {
  contextBridge.executeInMainWorld({
    func: (gpc) => {
      try {
        // Global Privacy Control: tells sites not to sell/share your data
        if (gpc) Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true });
      } catch {}
      try {
        if (window.PublicKeyCredential) {
          Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', {
            value: () => Promise.resolve(false), configurable: true, writable: true
          });
        }
        const creds = navigator.credentials;
        if (creds && creds.get) {
          const orig = creds.get.bind(creds);
          Object.defineProperty(creds, 'get', {
            configurable: true, writable: true,
            value: function get(options) {
              if (options && options.mediation === 'conditional' && options.publicKey) {
                // never resolves, exactly like a browser that is waiting for the user to pick from autofill
                return new Promise((_, reject) => {
                  options.signal?.addEventListener('abort', () => reject(options.signal.reason || new DOMException('Aborted', 'AbortError')));
                });
              }
              return orig(options);
            }
          });
        }
      } catch { /* page locked these objects; nothing to do */ }
    },
    args: [GPC]
  });
} catch { /* very old Electron */ }
