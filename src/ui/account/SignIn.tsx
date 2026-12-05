// Route `#/signin` (focus shell, no tab bar): Apple / Google / email code. Shown once on a first launch (App.tsx, D14),
// and any time from Settings › Account. `?reauth=1` is the delete-account check: it signs in again and then returns to
// `#/settings/account?delete=1`. Never imports supabase-js; everything goes through src/lib/account.
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../../lib/store';
import { appleEnabled, pendingSignIn, sendEmailCode, signInWith, verifyEmailCode } from '../../lib/account';
import { emailEnabled } from '../../lib/account/config';
import { Icon } from '../common';
import { useNoPan } from '../keyboard';
import { PrivacySheet } from './PrivacySheet';
import { errorText, hashQuery, PROMPTED_KEY } from './errors';
import './account.css';

const RESEND_S = 60;
const PENDING_HINT_MS = 20000;
const REAUTH_TO = '#/settings/account?delete=1';

export function SignIn() {
  const account = useApp((s) => s.account);
  // Read once: after a reauth sign-in the hash moves on to REAUTH_TO, and this screen must not read that as a plain sign-in.
  const [reauth] = useState(() => hashQuery().get('reauth') === '1');
  const [step, setStep] = useState<'start' | 'email' | 'code'>('start');
  const [email, setEmail] = useState(reauth ? account.email ?? '' : '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [wait, setWait] = useState(0);
  const [privacy, setPrivacy] = useState(false);
  const [late, setLate] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  useNoPan(step === 'code' ? codeRef : emailRef, step !== 'start');

  // First-launch prompt shown: never again on its own (D14).
  useEffect(() => {
    try {
      localStorage.setItem(PROMPTED_KEY, 'true');
    } catch {
      /* best effort */
    }
  }, []);

  // Signed in (here or after the round trip): go on. Account not built in: nothing to do here.
  useEffect(() => {
    // Only while this screen is the route (a reauth sign-in has already left for REAUTH_TO).
    if (!/^#\/signin(\?|$)/.test(location.hash)) return;
    if (account.state === 'off') location.replace('#/sheets');
    else if (account.state === 'in' && !reauth) location.replace('#/sheets');
  }, [account.state, reauth]);

  // Apple / Google left the page and may not have come back: after 20 s offer the email way.
  useEffect(() => {
    const p = pendingSignIn();
    if (!p) return;
    const left = PENDING_HINT_MS - (Date.now() - p.at);
    if (left <= 0) return setLate(true);
    const t = setTimeout(() => setLate(true), left);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const leave = () => location.replace(reauth ? '#/settings/account' : '#/sheets');

  const oauth = async (p: 'apple' | 'google') => {
    setErr('');
    setBusy(true);
    try {
      await signInWith(p, reauth ? { returnTo: REAUTH_TO } : undefined);
    } catch (e) {
      setErr(errorText(e));
      setBusy(false);
    }
  };

  const send = async () => {
    const addr = email.trim();
    if (!addr || busy) return;
    setErr('');
    setBusy(true);
    try {
      await sendEmailCode(addr);
      setEmail(addr);
      setStep('code');
      setCode('');
      setWait(RESEND_S);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (code.length < 6 || busy) return;
    setErr('');
    setBusy(true);
    try {
      await verifyEmailCode(email, code);
      if (reauth) location.replace(REAUTH_TO);
      // Otherwise the state turns 'in' and the effect above leaves.
    } catch (e) {
      setErr(errorText(e));
      setCode('');
      codeRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="main acct-signin">
      <div className="acct-card">
        <img className="acct-logo" src="icons/icon-192.png" alt="" width="64" height="64" />
        <h1 className="acct-h">Hugo 中文</h1>
        <p className="acct-lead">{reauth ? 'Sign in again to confirm.' : 'Save your progress on every device'}</p>

        {step === 'start' && (
          <div className="acct-stack">
            {appleEnabled() && (
              <button type="button" className="btn primary block acct-btn" disabled={busy} onClick={() => oauth('apple')}>
                Continue with Apple
              </button>
            )}
            <button type="button" className={`btn block acct-btn${appleEnabled() ? '' : ' primary'}`} disabled={busy} onClick={() => oauth('google')}>
              Continue with Google
            </button>
            {emailEnabled() && (
              <button type="button" className="btn block acct-btn" disabled={busy} onClick={() => (setErr(''), setStep('email'))}>
                <Icon name="mail" /> Continue with email
              </button>
            )}
            {late && emailEnabled() && (
              <p className="notice" role="status">
                Didn't come back? Use Continue with email.
              </p>
            )}
          </div>
        )}

        {step === 'email' && (
          <form
            className="acct-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <label className="field">
              <span>Email</span>
              <input ref={emailRef} type="email" autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <button type="submit" className="btn primary block acct-btn" disabled={busy || !email.trim()}>
              {busy ? 'Sending…' : 'Send code'}
            </button>
            <button type="button" className="btn plain block" onClick={() => (setErr(''), setStep('start'))}>
              Other ways to sign in
            </button>
          </form>
        )}

        {step === 'code' && (
          <form
            className="acct-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void verify();
            }}
          >
            <p className="acct-sub" role="status">
              Code sent to {email}
            </p>
            <label className="field">
              <span>6-digit code</span>
              <input
                ref={codeRef}
                type="text"
                className="acct-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="[0-9]*"
                placeholder="123456"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
            </label>
            <button type="submit" className="btn primary block acct-btn" disabled={busy || code.length < 6}>
              {busy ? 'Checking…' : 'Sign in'}
            </button>
            <div className="acct-links">
              <button type="button" className="btn plain" disabled={busy || wait > 0} onClick={() => void send()}>
                {wait > 0 ? `Resend in ${wait} s` : 'Resend code'}
              </button>
              <button type="button" className="btn plain" onClick={() => (setErr(''), setStep('email'))}>
                Use another email
              </button>
            </div>
          </form>
        )}

        {err && (
          <p className="notice bad acct-err" role="alert">
            {err}
          </p>
        )}

        <div className="acct-foot">
          <button type="button" className="btn plain" onClick={leave}>
            {reauth ? 'Cancel' : 'Not now — stay on this device'}
          </button>
          <p className="acct-fine">
            Stored in the EU ·{' '}
            <button type="button" className="acct-link" onClick={() => setPrivacy(true)}>
              What we store
            </button>
          </p>
        </div>
      </div>
      {privacy && <PrivacySheet onClose={() => setPrivacy(false)} />}
    </main>
  );
}
