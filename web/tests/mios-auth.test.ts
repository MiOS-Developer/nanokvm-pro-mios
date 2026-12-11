// The MiOS login and change-password pages: a source-level guard, since the pages are React with
// antd and the node runner has no DOM. It pins what must never regress: the Sipeed logo is gone,
// the login flow (fields, validation, the auth API, the token cookie, the redirect, the reset tips)
// is wired as before, and the frame reads only the public theme (no login-gated or AI route).
// Run: node --test tests/mios-auth.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const login = src('pages/auth/login/index.tsx');
const password = src('pages/auth/password/index.tsx');
const frame = src('pages/auth/mios-auth.tsx');

test('auth pages: no Sipeed logo anywhere on them', () => {
  for (const [name, code] of [
    ['login', login],
    ['password', password],
    ['frame', frame]
  ]) {
    assert.ok(!/sipeed\.ico|alt="Sipeed"|<img\b/i.test(code), `${name} still renders an image/logo`);
  }
  assert.match(frame, />\s*MiOS\s*</, 'the MiOS wordmark');
});

test('login page: the login flow is intact', () => {
  assert.match(login, /<MiosAuthFrame\b/);
  assert.match(login, /onFinish=\{login\}/, 'the form submits through login()');
  assert.match(login, /name="username"/);
  assert.match(login, /name="password"/);
  assert.match(login, /t\('auth\.noEmptyUsername'\)/);
  assert.match(login, /\.login\(username, password\)/, 'the auth API');
  assert.match(login, /setToken\(rsp\.data\.token\)/, 'the session cookie');
  assert.match(login, /navigate\(redirect \|\| '\/', \{ replace: true \}\)/, 'the redirect');
  assert.match(login, /existToken\(\)/, 'an existing session skips the page');
  assert.match(login, /htmlType="submit"/);
  assert.match(login, /\{msg\}/, 'the error message is shown');
  assert.match(login, /<Tips \/>/, 'Forgot Password stays');
});

test('password page: the change flow is intact under the frame', () => {
  assert.match(password, /<MiosAuthFrame\b/);
  assert.match(password, /onFinish=\{changePassword\}/);
  assert.match(password, /removeToken\(\)/);
});

test('auth frame: only the public theme, never a login-gated or AI route', () => {
  assert.match(frame, /useMiosTheme\(MIOS_THEME_PUBLIC_URL\)/);
  assert.ok(!/\/api\/mios\/ai|ai-client|fetch\(/.test(frame), 'the frame calls nothing else');
  const theme = src('pages/desktop/mios/use-mios-theme.ts');
  assert.match(theme, /MIOS_THEME_PUBLIC_URL = '\/api\/mios\/theme\/public'/);
  // a failed theme still resolves (to the compiled defaults), so the page never waits on it
  assert.match(theme, /\.catch\(\(\) => null\)/);
});
