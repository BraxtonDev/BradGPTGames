// Called by .github/workflows/register-user.yml for "Register: <name>" issues.
// Checks the signed Nostr event in the issue, then adds/updates the entry in Users/users.json.
// Rules: the event must be signed by the key being registered, name the issue author as its
// GitHub account, and be for this repo. Usernames and keys are unique; re-registering from the
// same GitHub account replaces that account's entry.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { verifyEvent, nip19 } from 'nostr-tools';

const FILE = 'Users/users.json';
const KIND = 27411;
const { ISSUE_BODY = '', ISSUE_AUTHOR = '', ISSUE_NUMBER, GITHUB_TOKEN, GITHUB_REPOSITORY } = process.env;

async function api(path, method, body) {
  const r = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
    method,
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) console.error(`GitHub API ${method} ${path}: ${r.status}`);
}

async function finish(ok, message) {
  await api(`/issues/${ISSUE_NUMBER}/comments`, 'POST', { body: message });
  await api(`/issues/${ISSUE_NUMBER}`, 'PATCH', { state: 'closed', state_reason: ok ? 'completed' : 'not_planned' });
  console.log(message);
  process.exit(0);
}

const fail = (why) => finish(false, `❌ Couldn't register: ${why}\n\nFix it on the BradGPT Games account page and open a new request.`);

// 1. Pull the signed event out of the last ```json block.
const blocks = [...ISSUE_BODY.matchAll(/```json\s*([\s\S]*?)```/g)];
if (!blocks.length) await fail('the signed event block is missing.');
let ev;
try { ev = JSON.parse(blocks[blocks.length - 1][1]); } catch { await fail('the signed event block was edited and is no longer valid JSON.'); }

// 2. Check it.
const tag = (k) => (Array.isArray(ev.tags) ? ev.tags : []).find((t) => t[0] === k)?.[1];
const username = String(tag('username') || '');
const github = String(tag('github') || '');
const nowS = Math.floor(Date.now() / 1000);
if (ev.kind !== KIND || !verifyEvent(ev)) await fail('the signature is not valid.');
if (String(tag('repo') || '').toLowerCase() !== GITHUB_REPOSITORY.toLowerCase()) await fail('the request is for a different repository.');
if (github.toLowerCase() !== ISSUE_AUTHOR.toLowerCase()) await fail(`the request is for GitHub @${github}, but this issue was opened by @${ISSUE_AUTHOR}.`);
if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) await fail('usernames are 3–20 letters, numbers or underscores.');
if (ev.created_at < nowS - 7 * 86400 || ev.created_at > nowS + 600) await fail('the request expired. Make a fresh one.');

// 3. Update the registry.
let users = [];
try {
  const txt = readFileSync(FILE, 'utf8').trim();
  users = txt ? JSON.parse(txt) : [];
  if (!Array.isArray(users)) users = [];
} catch { users = []; }

const npub = nip19.npubEncode(ev.pubkey);
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const nameOwner = users.find((u) => same(u.username, username) && !same(u.github, ISSUE_AUTHOR));
if (nameOwner) await fail(`the username "${username}" is already taken.`);
const keyOwner = users.find((u) => u.npub === npub && !same(u.github, ISSUE_AUTHOR));
if (keyOwner) await fail('that Nostr key is already registered to another GitHub account.');

const prev = users.find((u) => same(u.github, ISSUE_AUTHOR));
const entry = { username, npub, github: ISSUE_AUTHOR, joined: prev?.joined || new Date().toISOString().slice(0, 10) };
users = users.filter((u) => !same(u.github, ISSUE_AUTHOR));
users.push(entry);
users.sort((a, b) => a.username.localeCompare(b.username, 'en', { sensitivity: 'base' }));

mkdirSync('Users', { recursive: true });
writeFileSync(FILE, JSON.stringify(users, null, 2) + '\n');

// 4. Commit (no shell, so nothing from the issue can run as a command).
const git = (...args) => execFileSync('git', args, { stdio: 'inherit' });
git('config', 'user.name', 'github-actions[bot]');
git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
git('add', FILE);
try {
  git('commit', '-m', `${prev ? 'Update' : 'Register'} @${username} (GitHub @${ISSUE_AUTHOR})`);
  git('push');
} catch {
  await finish(false, '⚠️ The entry was valid but saving it failed (is the branch protected?). A maintainer needs to look at the workflow run.');
}

await finish(true, `✅ Welcome to BradGPT Games, **@${username}**! You're now in \`${FILE}\`.`);
