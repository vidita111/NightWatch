import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { Octokit } from '@octokit/rest';

const execFileAsync = promisify(execFile);

export async function collectGitHubEvidence({ owner, repo, token, mock = false, cwd = process.cwd(), execFileImpl = execFileAsync, platform = process.platform }) {
  if (mock) {
    return {
      repository: `${owner}/${repo}`,
      collectedAt: new Date().toISOString(),
      openIssues: [{ number: 12, title: 'Document deployment process', url: `https://github.com/${owner}/${repo}/issues/12`, updated_at: new Date().toISOString() }],
      failedActions: [{ name: 'CI', runNumber: 43, conclusion: 'failure', url: `https://github.com/${owner}/${repo}/actions/runs/43` }],
      outdatedDependencies: [{ name: 'example-package', current: '1.0.0', wanted: '1.2.0', latest: '2.0.0', type: 'dependencies' }]
    };
  }
  if (!owner || !repo || !token) throw new Error('GITHUB_OWNER, GITHUB_REPO, and GITHUB_TOKEN are required outside mock mode');
  const octokit = new Octokit({ auth: token });
  const [issues, actions] = await Promise.all([
    octokit.paginate(octokit.rest.issues.listForRepo, { owner, repo, state: 'open', per_page: 100 }),
    octokit.paginate(octokit.rest.actions.listWorkflowRunsForRepo, { owner, repo, per_page: 100 })
  ]);
  const outdatedDependencies = await getOutdatedDependencies({ cwd, execFileImpl, platform });
  return {
    repository: `${owner}/${repo}`,
    collectedAt: new Date().toISOString(),
    openIssues: issues.filter(issue => !issue.pull_request).map(({ number, title, html_url, updated_at, labels }) => ({ number, title, url: html_url, updated_at, labels: labels.map(label => label.name) })),
    failedActions: actions.filter(run => run.conclusion === 'failure').map(({ name, run_number, html_url, created_at, head_branch }) => ({ name, runNumber: run_number, url: html_url, createdAt: created_at, branch: head_branch })),
    outdatedDependencies
  };
}

export async function getOutdatedDependencies({ cwd, execFileImpl = execFileAsync, platform = process.platform }) {
  const packageJson = `${cwd}/package.json`;
  if (!existsSync(packageJson)) throw new Error(`MONITORED_REPO_PATH must point to the monitored repository and contain package.json: ${packageJson}`);
  try {
    const command = platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'npm';
    const args = platform === 'win32' ? ['/d', '/s', '/c', 'npm.cmd outdated --json'] : ['outdated', '--json'];
    const { stdout } = await execFileImpl(command, args, { cwd, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    return parseOutdated(stdout);
  } catch (error) {
    if (error.stdout) return parseOutdated(error.stdout);
    throw new Error(`npm outdated failed in monitored repository ${cwd}: ${error.message}`, { cause: error });
  }
}

function parseOutdated(text) {
  try {
    const parsed = JSON.parse(text || '{}');
    return Object.entries(parsed).map(([name, value]) => ({ name, ...value }));
  } catch { return []; }
}
