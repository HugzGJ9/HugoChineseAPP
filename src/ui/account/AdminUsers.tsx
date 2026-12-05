// `#/settings/users` (admin only): two-step verification first (aal2), then the list with a Standard | Premium switch.
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../../lib/store';
import { enrollTotp, listUsers, mfaState, setUserRole, verifyTotp } from '../../lib/account';
import type { AdminUserRow } from '../../lib/account/types';
import { Cell, formatDate, Row, Section, Segmented, toast, TopBar } from '../common';
import { errorText } from './errors';
import './account.css';

type Gate = 'checking' | 'enroll' | 'code' | 'open';

export function AdminUsers() {
  const account = useApp((s) => s.account);
  const admin = account.state === 'in' && account.role === 'admin';
  const [gate, setGate] = useState<Gate>('checking');
  const [factor, setFactor] = useState<{ factorId: string; qr: string; secret: string } | null>(null);
  const [factorId, setFactorId] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [rows, setRows] = useState<AdminUserRow[] | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await listUsers());
    } catch (e) {
      setErr(errorText(e));
    }
  }, []);

  useEffect(() => {
    if (!admin) return;
    let live = true;
    mfaState()
      .then(async (m) => {
        if (!live) return;
        if (m.aal === 'aal2') return setGate('open');
        if (m.factorId) {
          setFactorId(m.factorId);
          setGate('code');
        } else {
          setFactor(await enrollTotp());
          if (live) setGate('enroll');
        }
      })
      .catch((e) => live && (setErr(errorText(e)), setGate('code')));
    return () => {
      live = false;
    };
  }, [admin]);

  useEffect(() => {
    if (gate === 'open') void load();
  }, [gate, load]);

  const verify = async () => {
    const id = factor?.factorId ?? factorId;
    if (code.length < 6 || busy || !id) return;
    setBusy(true);
    setErr('');
    try {
      await verifyTotp(id, code);
      setCode('');
      setGate('open');
    } catch (e) {
      setErr(errorText(e));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  // Optimistic: the switch moves now and goes back if the server refuses.
  const change = async (u: AdminUserRow, role: 'standard' | 'premium') => {
    if (u.role === role) return;
    const was = u.role;
    setRows((r) => r && r.map((x) => (x.user_id === u.user_id ? { ...x, role } : x)));
    try {
      await setUserRole(u.user_id, role);
    } catch (e) {
      setRows((r) => r && r.map((x) => (x.user_id === u.user_id ? { ...x, role: was } : x)));
      toast(errorText(e));
    }
  };

  return (
    <div className="main">
      <TopBar title="Users" back="#/settings/account" backLabel="Account" />
      <div className="groups">
        {!admin && (
          <Section>
            <Row label="Admins only" detail="Sign in with an admin account to see this page." />
          </Section>
        )}

        {admin && gate === 'checking' && !err && (
          <Section>
            <Row label="Checking two-step verification…" />
          </Section>
        )}

        {admin && (gate === 'enroll' || gate === 'code') && (
          <Section title="Two-step verification" footer={gate === 'enroll' ? 'Scan the code with an authenticator app, or type the key into it. Then enter the 6 digits it shows.' : 'Enter the 6 digits from your authenticator app.'}>
            <Cell>
              <form
                className="acct-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void verify();
                }}
              >
                {gate === 'enroll' && factor && (
                  <div className="acct-qr">
                    <img src={factor.qr} alt="QR code for your authenticator app" width="168" height="168" />
                    <code className="acct-secret" aria-label="Setup key">
                      {factor.secret}
                    </code>
                  </div>
                )}
                <label className="field">
                  <span>6-digit code</span>
                  <input
                    type="text"
                    className="acct-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    pattern="[0-9]*"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  />
                </label>
                <button type="submit" className="btn primary block acct-btn" disabled={busy || code.length < 6}>
                  {busy ? 'Checking…' : 'Verify'}
                </button>
              </form>
            </Cell>
          </Section>
        )}

        {err && (
          <p className="notice bad" role="alert">
            {err}
          </p>
        )}

        {admin && gate === 'open' && (
          <Section title={rows ? `${rows.length} users` : 'Users'}>
            {!rows && <Row label="Loading…" />}
            {rows?.map((u) => (
              <div key={u.user_id} className="cell cell-col acct-user">
                <div className="cell-line">
                  <span className="cell-label acct-email">{u.email ?? u.user_id.slice(0, 8)}</span>
                </div>
                <span className="cell-detail">
                  {u.provider ?? 'email'} · since {formatDate(Date.parse(u.created_at))} · seen {formatDate(Date.parse(u.last_seen))} · {u.devices} {u.devices === 1 ? 'device' : 'devices'} · {Math.max(1, Math.round(u.bytes / 1024))} KB
                </span>
                {u.role === 'admin' ? (
                  <span className="acct-badge admin">Admin</span>
                ) : (
                  <Segmented
                    label={`Plan for ${u.email ?? 'user'}`}
                    value={u.role as 'standard' | 'premium'}
                    onChange={(v) => void change(u, v)}
                    options={[
                      { value: 'standard', label: 'Standard' },
                      { value: 'premium', label: 'Premium' },
                    ]}
                  />
                )}
              </div>
            ))}
          </Section>
        )}
      </div>
    </div>
  );
}
