// "What we store": the plain-language privacy note (plan 2026-12-05-accounts, WP3 step 6).
import { Sheet } from '../panel';

const ISSUES = 'https://github.com/hugzgj9/HugoChineseAPP/issues';

export function PrivacySheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title="What we store" label="What we store" onClose={onClose}>
      <div className="acct-privacy">
        <h3>Stored</h3>
        <ul>
          <li>Your email and how you signed in (Apple, Google or email).</li>
          <li>Your progress on HSK words: statuses and reviews.</li>
          <li>Your study settings.</li>
          <li>Device ids and the app version, to keep your devices in step.</li>
        </ul>
        <h3>Where</h3>
        <p>On Supabase, in Frankfurt (EU).</p>
        <h3>Never stored</h3>
        <ul>
          <li>Your own word lists and Excel files.</li>
          <li>Grammar.</li>
        </ul>
        <h3>Your data</h3>
        <p>Settings › Account › Export my data downloads everything we hold. Delete account removes everything we hold.</p>
        <h3>Contact</h3>
        <p>
          Hugo, the app's author. Write on the{' '}
          <a href={ISSUES} target="_blank" rel="noopener noreferrer">
            Issues page
          </a>{' '}
          of the project on GitHub.
        </p>
      </div>
    </Sheet>
  );
}
