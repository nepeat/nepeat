import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Sheet } from './contact.js';

const repo = process.env['GITHUB_REPOSITORY']!;
const event = JSON.parse(readFileSync(process.env['GITHUB_EVENT_PATH']!, 'utf8'));
const number: number = event.number;
const head: string = event.pull_request.head.sha;
const app = process.env['PICTURES_APP'];
if (!app) throw new Error('PICTURES_APP is not set');
// Each app has its own comment and its own branch.
const namespace = `${app.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-pictures`;
const marker = `<!-- ${namespace} -->`;
const ref = `${namespace}/${number}`;

async function github<T = { sha: string }>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
    method, headers: { authorization: `Bearer ${process.env['GH_TOKEN']}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

async function post() {
  if (!Number.isInteger(number) || event.pull_request.head.repo.full_name !== repo) throw new Error('Expected a pull request from this repository');
  const pr = await github<{ state: string; head: { sha: string } }>(`pulls/${number}`);
  const refs: { ref: string }[] = await github(`git/matching-refs/${ref}`);
  const exists = refs.some((item) => item.ref === `refs/${ref}`);
  if (pr.state === 'closed') {
    if (exists) await github(`git/refs/${ref}`, 'DELETE');
    return;
  }
  if (event.action === 'closed' || pr.head.sha !== head) return;

  const drawn = process.env['DRAW_RESULT'] === 'success';
  const sheets: Sheet[] = drawn ? JSON.parse(readFileSync('pictures/sheets.json', 'utf8')) : [];
  const lines = [marker, `## ${app} pictures · ${head.slice(0, 7)}`];
  if (sheets.length) {
    const tree = [];
    for (const sheet of sheets) {
      const path = basename(sheet.file);
      const content = readFileSync(`pictures/${path}`).toString('base64');
      const { sha } = await github('git/blobs', 'POST', { content, encoding: 'base64' });
      tree.push({ path, mode: '100644', type: 'blob', sha });
    }
    const root = await github('git/trees', 'POST', { tree });
    const { sha } = await github('git/commits', 'POST', { tree: root.sha, message: `${app} pictures for PR ${number}`, parents: [] });
    if (exists) await github(`git/refs/${ref}`, 'PATCH', { sha, force: true });
    else await github('git/refs', 'POST', { ref: `refs/${ref}`, sha });
    for (const { file, caption } of sheets) {
      const url = `https://raw.githubusercontent.com/${repo}/${sha}/${basename(file)}`;
      const image = `[![${caption}](${url})](${url})`;
      lines.push(caption === 'Overview' ? image : `<details><summary>${caption}</summary>\n\n${image}\n\n</details>`);
    }
  } else {
    if (exists) await github(`git/refs/${ref}`, 'DELETE');
    lines.push(drawn ? 'No visible changes in the selected views.' :
      `[Could not draw the selected tours](https://github.com/${repo}/actions/runs/${process.env['GITHUB_RUN_ID']}).`);
  }
  const unchanged = drawn && readFileSync('pictures/unchanged.txt', 'utf8').trim();
  if (unchanged) lines.push(`<details><summary>Unchanged (both themes unless noted)</summary>\n\n${unchanged.replaceAll('\n', '  \n')}\n\n</details>`);
  const path = `issues/${number}/comments`;
  const body = lines.join('\n\n');
  for (let page = 1; ; page++) {
    const comments: { user: { login: string }; body: string; id: number }[] = await github(`${path}?per_page=100&page=${page}`);
    const previous = comments.find((item) => item.user.login === 'github-actions[bot]' && item.body.startsWith(marker));
    if (previous) return github(`issues/comments/${previous.id}`, 'PATCH', { body });
    if (comments.length < 100) return github(path, 'POST', { body });
  }
}

await post();
