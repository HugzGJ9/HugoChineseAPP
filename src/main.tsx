import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { getState, init } from './lib/store';
import { linkOneDrive, onRebase, startSync, syncTarget } from './lib/sync';
import { checkFolder, onFolderMessage, startFolder } from './lib/folder';
import { checkWorkbook, onWorkbookMessage, startWorkbook } from './lib/workbook';
import { completeSignIn, msSignIn, shouldRenewAtStart, takeAuthResponse } from './lib/ms/auth';
import { toast } from './ui/common';
import { startPwa } from './lib/pwa';
import { startWarmOffline } from './lib/strokes';
import { startDevLog } from './lib/devlog';
// Only the config check and the reply catch are on the boot path; the rest of the account code loads when the build has one.
import { accountConfigured } from './lib/account/config';
import { takeAccountReply } from './lib/account/reply';
import './styles.css';

// First: errors during boot are on record too (Settings › Copy diagnostics).
startDevLog();
startPwa();

// Back from Microsoft sign-in: the answer leaves the address bar and the route comes back before the first render.
const auth = takeAuthResponse();
// Back from Apple/Google sign-in to the account (`?acct=1`): the same, for the account (plan 2026-12-05-accounts D9).
const acct = takeAccountReply();

init()
  .then(async () => {
    // The account, in both modes (never throws; supabase-js loads only with a session or a reply). A build without an
    // account backend stays `off` (the store's initial state) and never loads the account code.
    if (accountConfigured()) void import('./lib/account').then((m) => m.startAccount(acct)).catch(() => undefined);
    // The public app (workbook switch off, D9): no PC folder, workbook, sync or Microsoft code at all.
    if (!getState().wb) return void startWarmOffline();
    onFolderMessage(toast);
    onWorkbookMessage(toast);
    // Sync took an older shared list while the workbook here was newer: read the workbook again on top of it (plan D3).
    onRebase(() => (getState().ms.state === 'ok' ? checkWorkbook(true) : checkFolder(true)));
    let signedIn = false;
    if (auth) {
      try {
        await completeSignIn(auth);
        signedIn = getState().ms.state === 'ok';
      } catch (e) {
        toast(`Microsoft sign-in did not finish: ${(e as Error).message}`);
      }
    }
    // Signing in with Microsoft is the whole setup: a device that syncs nowhere yet syncs through OneDrive (plan Q3).
    // Before the readers start, so the workbook is read on top of the shared list.
    if (signedIn && !(await syncTarget())) {
      await linkOneDrive().catch((e: unknown) => toast(`Sync through OneDrive could not start: ${(e as Error).message}`));
    }
    // Microsoft sign-ins of web apps last 24 hours: renew before they lapse (a short redirect, back in a moment).
    if (await shouldRenewAtStart(Date.now()).catch(() => false)) {
      try {
        return void (await msSignIn({ silent: true }));
      } catch {
        // Not renewed: the app runs on, the Reconnect banner shows once the sign-in lapses.
      }
    }
    await startFolder();
    await startWorkbook();
    await startSync();
    startWarmOffline();
  })
  .catch((e) => {
    document.getElementById('root')!.textContent = `This browser could not open the app's storage: ${(e as Error).message}`;
  });

// The serif font's cache (before UI-6) held tens of MB on the iPhone: delete it once, after first paint.
if ('caches' in window) setTimeout(() => void caches.delete('fonts').catch(() => {}), 3000);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
