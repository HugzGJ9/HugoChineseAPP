// `#/settings/account`: who is signed in, sync state, export, sign out, delete. Guests are sent to the sign-in screen.
import { useEffect, useRef, useState } from 'react';
import { useApp, type AccountInfo } from '../../lib/store';
import { accountSyncNow, deleteAccount, exportAccountData, signOut, unsavedAccountChanges } from '../../lib/account';
import { Cell, formatAgo, Row, Section, toast, TopBar } from '../common';
import { Sheet } from '../panel';
import { PrivacySheet } from './PrivacySheet';
import { errorText, hashQuery } from './errors';
import './account.css';

const METHOD = { apple: 'Apple', google: 'Google', email: 'email code' } as const;

export function RoleBadge({ role }: { role?: AccountInfo['role'] }) {
  const r = role ?? 'standard';
  return <span className={`acct-badge ${r}`}>{r === 'admin' ? 'Admin' : r === 'premium' ? 'Premium' : 'Standard'}</span>;
}

function syncLine(a: AccountInfo): string {
  if (a.state === 'out') return 'Signed out. Your progress is kept on this device.';
  if (a.sync === 'running') return 'Saving to your account…';
  if (a.sync === 'blocked') return a.message ?? 'Not saving on this device.';
  if (a.sync === 'error') return 'Could not save yet. Will try again.';
  return a.last ? `Saved to your account · ${formatAgo(a.last)}` : 'Saved to your account';
}

export function AccountPage() {
  const account = useApp((s) => s.account);
  const [privacy, setPrivacy] = useState(false);
  // Sign-out confirmation: how many changes would be lost (0 = closed).
  const [confirmOut, setConfirmOut] = useState(0);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const asked = useRef(false);

  // Back from the sign-in check for "Delete account": open the confirmation again.
  useEffect(() => {
    if (asked.current || !location.hash.includes('/settings/account') || hashQuery().get('delete') !== '1') return;
    asked.current = true;
    location.replace('#/settings/account');
    setConfirmDel(true);
  }, []);

  useEffect(() => {
    if (account.state === 'guest') location.replace('#/signin');
  }, [account.state]);

  const doSignOut = async (force: boolean) => {
    setBusy(true);
    setErr('');
    try {
      const r = await signOut(force ? { force: true } : undefined);
      if (r === 'unsaved') setConfirmOut(Math.max(1, await unsavedAccountChanges()));
      else {
        setConfirmOut(0);
        toast('Signed out');
        location.hash = '#/settings';
      }
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const doExport = async () => {
    setBusy(true);
    setErr('');
    try {
      await exportAccountData();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await deleteAccount();
      if (r === 'reauth') {
        setConfirmDel(false);
        location.hash = '#/signin?reauth=1';
      } else {
        setConfirmDel(false);
        toast('Account deleted');
        location.hash = '#/sheets';
      }
    } catch (e) {
      setErr(errorText(e));
      setConfirmDel(false);
    } finally {
      setBusy(false);
    }
  };

  const signedIn = account.state === 'in';
  return (
    <div className="main">
      <TopBar title="Account" back="#/settings" backLabel="Settings" />
      <div className="groups">
        <Section footer="Progress on HSK words and study settings, stored in the EU (Frankfurt). Your own word lists never leave your devices.">
          <Row label={account.email ?? 'Signed in'} detail={account.provider ? `Signed in with ${METHOD[account.provider]}` : undefined} trailing={<RoleBadge role={account.role} />} />
          <Row label="Sync" detail={syncLine(account)} />
          {account.updateNeeded && (
            <Cell>
              <p className="notice" role="status">
                A newer version of the app is needed to keep saving. Reload to update.
              </p>
            </Cell>
          )}
          {signedIn && (
            <Row tone="action" glyph="sync" label="Sync now" chevron={false} disabled={busy} onClick={() => void accountSyncNow().catch((e) => setErr(errorText(e)))} />
          )}
        </Section>

        {account.role === 'admin' && (
          <Section>
            <Row href="#/settings/users" icon="users" iconBg="var(--badge-indigo)" label="Users" />
          </Section>
        )}

        <Section>
          <Row glyph="shield" label="What we store" onClick={() => setPrivacy(true)} />
          <Row glyph="download" label="Export my data" disabled={busy || !signedIn} onClick={() => void doExport()} />
          {signedIn ? (
            <Row glyph="log-out" label="Sign out" disabled={busy} onClick={() => void doSignOut(false)} />
          ) : (
            <Row glyph="user" label="Sign in" href="#/signin" />
          )}
        </Section>

        {err && (
          <p className="notice bad" role="alert">
            {err}
          </p>
        )}

        <Section footer="Deletes your account and everything stored in it. Progress on this device stays.">
          <Row tone="destructive" center label="Delete account" disabled={busy || !signedIn} onClick={() => setConfirmDel(true)} />
        </Section>
      </div>

      {privacy && <PrivacySheet onClose={() => setPrivacy(false)} />}
      {confirmOut > 0 && (
        <Sheet variant="menu" title="Sign out?" label="Sign out" onClose={() => setConfirmOut(0)}>
          <div className="acct-confirm">
            <p>{confirmOut === 1 ? "1 change isn't" : `${confirmOut} changes aren't`} in your account yet. Sign out and lose them?</p>
            <button type="button" className="btn block" onClick={() => setConfirmOut(0)}>
              Stay signed in
            </button>
            <button type="button" className="btn block danger" disabled={busy} onClick={() => void doSignOut(true)}>
              Sign out and lose them
            </button>
          </div>
        </Sheet>
      )}
      {confirmDel && <DeleteSheet busy={busy} onCancel={() => setConfirmDel(false)} onDelete={() => void doDelete()} />}
    </div>
  );
}

function DeleteSheet({ busy, onCancel, onDelete }: { busy: boolean; onCancel: () => void; onDelete: () => void }) {
  const [text, setText] = useState('');
  const ok = text.trim().toUpperCase() === 'DELETE';
  return (
    <Sheet variant="menu" title="Delete account?" label="Delete account" onClose={onCancel}>
      <form
        className="acct-confirm"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok && !busy) onDelete();
        }}
      >
        <p>This removes your account and everything stored in it. It can't be undone. Type DELETE to confirm.</p>
        <input type="text" aria-label="Type DELETE to confirm" autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn block danger" disabled={!ok || busy}>
          {busy ? 'Deleting…' : 'Delete account'}
        </button>
        <button type="button" className="btn block" onClick={onCancel}>
          Cancel
        </button>
      </form>
    </Sheet>
  );
}
