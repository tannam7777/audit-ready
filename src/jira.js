/** Jira access for Audit Ready. Everything here runs as the app (scope: read/write:jira-work). */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

import { evaluate } from './engine/checks.js';
import { buildSnapshot } from './engine/snapshot.js';

const MAX_DASHBOARD_ISSUES = 30;

/**
 * A change record is any work item of a change work type, or any work item carrying this
 * label. The label lets spaces without a usable change work type (plain Jira spaces, or
 * service spaces whose change form is not configured) still track changes.
 */
export const CHANGE_LABEL = 'change-record';

async function jiraJson(response, what) {
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`${what} failed (${response.status}): ${body.slice(0, 300)}`);
  }
  return response.json();
}

/**
 * Can this user see what they are asking about?
 *
 * The app reads Jira with its own access, which may be wider than the person asking.
 * The issue panel and space page are only rendered for people Jira already let in, but
 * a Rovo agent or MCP client can be asked about any key, so those paths must check.
 */
/**
 * The check is made by asking Jira for the record as the user. Jira then applies that
 * user's own permissions, including work item security levels. (Jira's bulk permission
 * API is not available to Forge apps, so it cannot be used for this.)
 *
 * Any failure, including an unknown key, counts as "cannot see": the caller must not
 * reveal the record when access cannot be confirmed.
 */
async function visibleToUser(path) {
  try {
    const response = await api.asUser().requestJira(path);
    return response.ok;
  } catch (error) {
    console.error('user visibility check failed', String(error?.message || error).slice(0, 200));
    return false;
  }
}

export const userCanSeeIssue = (issueKey) => visibleToUser(route`/rest/api/3/issue/${issueKey}?fields=summary`);
export const userCanSeeSpace = (projectKey) => visibleToUser(route`/rest/api/3/project/${projectKey}`);

export async function getPolicy(projectKey) {
  if (!projectKey) return { disabled: [] };
  const stored = await kvs.get(`policy:${projectKey}`);
  return { disabled: Array.isArray(stored?.disabled) ? stored.disabled : [] };
}

export async function savePolicy(projectKey, disabled) {
  const policy = { disabled: [...new Set(disabled || [])] };
  await kvs.set(`policy:${projectKey}`, policy);
  return policy;
}

export async function getReport(issueKey, policy) {
  const issue = await jiraJson(
    await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?expand=names,schema,changelog`),
    `Reading ${issueKey}`
  );
  if (process.env.AUDIT_READY_DEBUG === 'true') {
    // Field shapes differ between Jira editions; this helps diagnose a space the checks misread.
    const custom = Object.entries(issue.fields || {})
      .filter(([id, value]) => id.startsWith('customfield_') && value !== null)
      .map(([id, value]) => [id, issue.names?.[id], JSON.stringify(value).slice(0, 300)]);
    console.log('issue fields', issueKey, JSON.stringify(custom));
  }
  // Remote links (Confluence pages, pull requests) are optional evidence; never fail the report over them.
  let remoteLinks = [];
  const linksResponse = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`);
  if (linksResponse.ok) remoteLinks = await linksResponse.json();

  const projectKey = issue.fields?.project?.key;
  const effectivePolicy = policy || (await getPolicy(projectKey));
  return { ...evaluate(buildSnapshot(issue, { remoteLinks }), effectivePolicy), projectKey };
}

async function changeIssueTypes(projectKey) {
  const project = await jiraJson(await api.asApp().requestJira(route`/rest/api/3/project/${projectKey}`), 'Reading the space');
  return (project.issueTypes || []).filter((t) => /change/i.test(t.name));
}

/** Readiness of the most recent change records in a space. */
export async function getDashboard(projectKey) {
  const types = await changeIssueTypes(projectKey);
  const scope = [`labels = "${CHANGE_LABEL}"`];
  if (types.length) scope.push(`issuetype in (${types.map((t) => t.id).join(',')})`);
  const typeClause = ` AND (${scope.join(' OR ')})`;
  const search = await jiraJson(
    await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jql: `project = "${projectKey}"${typeClause} ORDER BY created DESC`,
        maxResults: MAX_DASHBOARD_ISSUES,
        fields: ['summary'],
      }),
    }),
    'Searching for change records'
  );

  const policy = await getPolicy(projectKey);
  const settled = await Promise.allSettled((search.issues || []).map((i) => getReport(i.key, policy)));
  const reports = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);

  const gapCounts = {};
  for (const r of reports) for (const g of r.gaps) gapCounts[g.title] = (gapCounts[g.title] || 0) + 1;

  return {
    projectKey,
    changeTypesFound: types.map((t) => t.name),
    changeLabel: CHANGE_LABEL,
    total: reports.length,
    unreadable: settled.length - reports.length,
    ready: reports.filter((r) => r.verdict === 'ready').length,
    needsAttention: reports.filter((r) => r.verdict === 'needs-attention').length,
    notReady: reports.filter((r) => r.verdict === 'not-ready').length,
    topGaps: Object.entries(gapCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([title, count]) => ({ title, count })),
    reports: reports.map(({ results, ...rest }) => rest),
    policy,
  };
}

/** Post the current evidence summary on the change so the audit trail lives with the record. */
export async function postEvidenceComment(issueKey) {
  const report = await getReport(issueKey);
  const icon = { pass: '✅', fail: '❌', warn: '⚠️', na: '➖' };
  const paragraph = (text, marks) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] });
  const body = {
    type: 'doc',
    version: 1,
    content: [
      paragraph(`Audit Ready evidence summary: ${report.score}% (${report.verdict.replace('-', ' ')})`, [{ type: 'strong' }]),
      {
        type: 'bulletList',
        content: report.results.map((r) => ({
          type: 'listItem',
          content: [paragraph(`${icon[r.status]} ${r.title}: ${r.detail} [${r.controls.join(', ')}]`)],
        })),
      },
      paragraph(`Generated ${new Date().toISOString()} from the live record. Control references are reviewer pointers, not a certification.`),
    ],
  };
  await jiraJson(
    await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // In a service space this keeps the summary an internal note, so it is never shown to
      // the customer who raised the request. Ordinary Jira spaces ignore the property.
      body: JSON.stringify({ body, properties: [{ key: 'sd.public.comment', value: { internal: true } }] }),
    }),
    'Posting the evidence summary'
  );
  return report;
}
