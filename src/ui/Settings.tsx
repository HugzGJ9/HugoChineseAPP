import { useEffect, useState } from 'react';
import { useApp, useAppPick } from '../lib/store';
import { accountConfigured } from '../lib/account';
import { pref, setPref } from '../lib/db';
import { chineseVoices, setVoice, speak, speechAvailable } from '../lib/speech';
import { Cell, formatAgo, Icon, Row, Section, Segmented, TopBar } from './common';
import { HANZI_SIZES, hanziSize, setHanziSize, type HanziSize } from './hanziSize';
import { FileImportButton } from './Today';
import { SourceSettings } from './Setup';
import { SettingsAdvanced } from './SettingsAdvanced';
import { AccountPage, RoleBadge } from './account/AccountPage';
import { AdminUsers } from './account/AdminUsers';
import './screens.css';

// Settings follows the iOS Settings app: inset grouped lists, grey section headers, footers for the fine print.
// `#/settings` is the short page; `#/settings/advanced` holds the rest (SettingsAdvanced).
export function Settings({ sub }: { sub?: string }) {
  if (sub === 'advanced') return <SettingsAdvanced />;
  if (sub === 'account') return <AccountPage />;
  if (sub === 'users') return <AdminUsers />;
  return <SettingsMain />;
}

function SettingsMain() {
  const { meta, notes, wb } = useAppPick('meta', 'notes', 'wb');
  return (
    <div className="main">
      <TopBar title="Settings" />
      <div className="groups">
        <AccountSection />

        <Section title="Lists" footer="Tap to see the credits.">
          <Row href="#/settings/advanced?about" icon="words" iconBg="var(--badge-orange)" label="HSK 3.0" detail="Exam syllabus vocabulary, CLEC, 15 Nov 2025 · 11,000 words" />
        </Section>

        {wb && (
        <Section title="Your workbook" id="words-src">
          {meta ? (
            <Row
              label={`${notes.length} notes`}
              detail={`From ${meta.source.name}, imported ${formatAgo(meta.importedAt)}${meta.device ? ` on ${meta.device}` : ''}`}
            />
          ) : (
            <Row label="No words yet" />
          )}
          <Cell>
            <SourceSettings />
          </Cell>
          <Cell className="cell-actions">
            <FileImportButton label="Import a file instead" />
          </Cell>
        </Section>
        )}

        <AudioSettings />

        <DisplaySettings />

        <Section>
          <Row href="#/settings/advanced" icon="settings" iconBg="var(--badge-gray)" label="Advanced" />
        </Section>
      </div>
    </div>
  );
}

/** First section: sign in (guest) or the signed-in account. Hidden when this build has no account backend. */
function AccountSection() {
  const a = useApp((s) => s.account);
  if (!accountConfigured() || a.state === 'off') return null;
  if (a.state === 'guest')
    return (
      <Section title="Account">
        <Row href="#/signin" icon="user" iconBg="var(--badge-blue)" label="Sign in" detail="Save your progress on every device" />
      </Section>
    );
  return (
    <Section title="Account">
      <Row
        href="#/settings/account"
        icon="user"
        iconBg="var(--badge-blue)"
        label={a.email ?? 'Account'}
        detail={a.state === 'out' ? 'Signed out. Tap to sign in again.' : undefined}
        trailing={a.state === 'in' ? <RoleBadge role={a.role} /> : undefined}
      />
    </Section>
  );
}

/** Hanzi size of the Sheets list, with a live sample in the app's hanzi font. */
function DisplaySettings() {
  const [size, setSize] = useState<HanziSize>(hanziSize);
  const px = HANZI_SIZES.find((s) => s.value === size)?.px ?? 32;
  return (
    <Section title="Display" footer="Size of the hanzi in the Sheets list on this device.">
      <div className="cell cell-col">
        <div className="cell-line">
          <span className="cell-label" id="hzsize-l">
            Hanzi size
          </span>
          <span className="hz-sample" lang="zh-CN" style={{ fontSize: `${px}px` }} aria-hidden="true">
            汉字
          </span>
        </div>
        <Segmented
          label="Hanzi size"
          className="hz-size-seg"
          value={size}
          onChange={(v) => (setSize(v), setHanziSize(v))}
          options={HANZI_SIZES.map((s) => ({ value: s.value, label: s.label, title: `${s.px} px` }))}
        />
      </div>
    </Section>
  );
}

function AudioSettings() {
  const [voices, setVoices] = useState(() => chineseVoices());
  const [voice, setV] = useState(() => pref('voice', ''));
  const [rate, setRate] = useState(() => pref('rate', 0.85));
  useEffect(() => {
    const t = setTimeout(() => setVoices(chineseVoices()), 500);
    return () => clearTimeout(t);
  }, []);
  if (!speechAvailable()) return null;
  const pct = ((rate - 0.5) / 0.7) * 100;
  return (
    <Section
      title="Audio"
      footer={
        voices.length
          ? undefined
          : 'No Chinese voice found. On Windows: Settings › Time & language › Speech › Add voices › Chinese (Simplified, China). On iPhone: Settings › Accessibility › Spoken Content › Voices › Chinese.'
      }
    >
      {voices.length > 0 && (
        <label className="cell">
          <span className="cell-body">
            <span className="cell-label">Voice</span>
          </span>
          <span className="cell-select">
            <select value={voice} aria-label="Voice" onChange={(e) => (setV(e.target.value), setVoice(e.target.value))}>
              <option value="">Automatic</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} {v.localService ? '(offline)' : '(online)'}
                </option>
              ))}
            </select>
            <Icon name="updown" />
          </span>
        </label>
      )}
      <div className="cell cell-col">
        <div className="cell-line">
          <span className="cell-label" id="rate-l">
            Speed
          </span>
          <span className="cell-value">{rate.toFixed(2)}×</span>
        </div>
        <div className="cell-slider">
          <span className="tiny faint" aria-hidden="true">
            Slow
          </span>
          <input
            type="range"
            aria-labelledby="rate-l"
            min={0.5}
            max={1.2}
            step={0.05}
            value={rate}
            style={{ ['--p' as string]: `${pct}%` }}
            onChange={(e) => (setRate(Number(e.target.value)), setPref('rate', Number(e.target.value)))}
          />
          <span className="tiny faint" aria-hidden="true">
            Fast
          </span>
        </div>
      </div>
      <Row tone="action" glyph="sound" label="Test voice" chevron={false} onClick={() => speak('你好，我们开始学习吧。')} />
    </Section>
  );
}
