import { pathToFileURL } from 'node:url';

// A status report, not authority to arm or merge a pull request.
export async function checkAutoMergeStatus({ repository, token, fetchImpl = fetch }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? '') || !token) {
    return { state: 'unverified', detail: 'Repository or Actions read access is unavailable.' };
  }
  let response;
  try {
    response = await fetchImpl(`https://api.github.com/repos/${repository}/actions/workflows/automerge-pr.yml/runs?per_page=1`, {
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return { state: 'unverified', detail: 'GitHub Actions could not be reached.' };
  }
  if (!response.ok) return { state: 'unverified', detail: `GitHub Actions returned HTTP ${response.status}.` };
  let data;
  try { data = await response.json(); } catch { return { state: 'unverified', detail: 'GitHub Actions returned invalid data.' }; }
  if (!Array.isArray(data?.workflow_runs) || data.workflow_runs.length === 0) {
    return { state: 'unverified', detail: 'No auto-merge workflow run was returned.' };
  }
  const run = data.workflow_runs[0];
  if (!Number.isSafeInteger(run?.id) || run.id <= 0) {
    return { state: 'unverified', detail: 'The latest auto-merge run has no valid ID.' };
  }
  const link = `https://github.com/${repository}/actions/runs/${run.id}`;
  if (run.status !== 'completed') return { state: 'incomplete', detail: 'Latest auto-merge run is not complete.', link };
  if (run.conclusion === 'success') return { state: 'completed', detail: 'Latest run succeeded; eligibility and merge status were not checked.', link };
  if (run.conclusion === 'skipped') return { state: 'unverified', detail: 'Latest auto-merge run was skipped; automation health is not established.', link };
  if (['failure', 'startup_failure', 'timed_out', 'action_required', 'cancelled'].includes(run.conclusion)) {
    return { state: 'attention', detail: `Latest auto-merge run ended with ${run.conclusion}.`, link };
  }
  return { state: 'unverified', detail: 'Latest auto-merge run has an unclassified conclusion.', link };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkAutoMergeStatus({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN });
  console.log(`Auto-merge: ${result.state} — ${result.detail}${result.link ? ` ${result.link}` : ''}`);
}
