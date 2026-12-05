// Turns the build-time Supabase settings into the one origin the CSP (index.html connect-src) must allow.
// Unset (both empty) means accounts are off in this build: no origin, no network host.
// Throws on a half-set pair, a URL that is not a project URL, or a key that is not a publishable key
// (a secret key must never reach the browser bundle).
const URL_RE = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/;

export function accountOrigin(url, key) {
  const u = (url ?? '').trim();
  const k = (key ?? '').trim();
  if (!u && !k) return '';
  if (!u || !k) throw new Error('Set both VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY, or neither.');
  const m = URL_RE.exec(u);
  if (!m) throw new Error('VITE_SUPABASE_URL must look like https://<20 characters>.supabase.co');
  if (k.startsWith('sb_secret_')) throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable key.');
  if (!k.startsWith('sb_publishable_')) throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY must start with sb_publishable_');
  return `https://${m[1]}.supabase.co`;
}
