import Resolver from '@forge/resolver';

import { CHECKS } from './engine/checks.js';
import { createDemoChanges } from './demo.js';
import {
  getDashboard,
  getPolicy,
  getReport,
  locateIssue,
  locateProject,
  postEvidenceComment,
  savePolicy,
  userCanBrowse,
} from './jira.js';

/* ---------- UI resolvers (issue panel + space page) ---------- */

const resolver = new Resolver();

// The issue/space the UI is allowed to ask about comes from the trusted context,
// never from the payload, so a user cannot read a record they did not open.
const issueKeyOf = (context) => context?.extension?.issue?.key;
const projectKeyOf = (context) => context?.extension?.project?.key;

const safely = (fn) => async (req) => {
  try {
    return { ok: true, data: await fn(req) };
  } catch (error) {
    console.error(error);
    return { ok: false, error: String(error?.message || error) };
  }
};

resolver.define(
  'getReport',
  safely(async ({ context }) => {
    if (process.env.AUDIT_READY_DEBUG === 'true') {
      // Development only: exercise the permission check the Rovo/MCP path relies on,
      // since that path cannot be reached on a site without Rovo.
      const located = await locateIssue(issueKeyOf(context));
      console.log(
        'permission self-test',
        JSON.stringify({
          located: Boolean(located),
          viewerCanBrowseIssue: located && (await userCanBrowse(context.accountId, { issueId: located.issueId })),
          viewerCanBrowseSpace: located && (await userCanBrowse(context.accountId, { projectId: located.projectId })),
          unknownUserCanBrowse: located && (await userCanBrowse('000000:00000000-0000-0000-0000-000000000000', { issueId: located.issueId })),
        })
      );
    }
    return getReport(issueKeyOf(context));
  })
);
resolver.define('postEvidence', safely(({ context }) => postEvidenceComment(issueKeyOf(context))));
resolver.define('getDashboard', safely(({ context }) => getDashboard(projectKeyOf(context))));
resolver.define('createDemo', safely(({ context }) => createDemoChanges(projectKeyOf(context), context.accountId)));
resolver.define(
  'getSettings',
  safely(async ({ context }) => ({
    checks: CHECKS.map(({ id, title, controls }) => ({ id, title, controls })),
    policy: await getPolicy(projectKeyOf(context)),
  }))
);
resolver.define(
  'saveSettings',
  safely(({ payload, context }) => {
    const known = new Set(CHECKS.map((c) => c.id));
    return savePolicy(projectKeyOf(context), (payload?.disabled || []).filter((id) => known.has(id)));
  })
);

export const handler = resolver.getDefinitions();

/* ---------- Rovo agent actions (also exposed as MCP tools) ---------- */

const NOT_VISIBLE = { error: 'That record does not exist or you do not have permission to see it.' };
// The asking user is supplied by the platform in the action context, never by the conversation.
const accountIdOf = (payload) => payload?.context?.accountId || null;

const KEY_RE = /^[A-Z][A-Z0-9_]{1,9}-\d+$/;
const SPACE_RE = /^[A-Z][A-Z0-9_]{1,9}$/;

/** Is this change ready for audit? Returns the verdict, score and every gap. */
export async function checkChange(payload) {
  const issueKey = String(payload?.issueKey || payload?.context?.jira?.issueKey || '').trim().toUpperCase();
  if (!KEY_RE.test(issueKey)) return { error: 'Provide a work item key such as IT-12.' };
  try {
    // The key comes from the conversation, so confirm the asker may see that work item.
    // The same answer is given for "does not exist" and "not allowed" so keys cannot be probed.
    const located = await locateIssue(issueKey);
    if (!located || !(await userCanBrowse(accountIdOf(payload), { issueId: located.issueId }))) return NOT_VISIBLE;
    const { results, ...report } = await getReport(issueKey);
    return { ...report, passed: results.filter((r) => r.status === 'pass').map((r) => r.title) };
  } catch (error) {
    return { error: String(error?.message || error) };
  }
}

/** Which recent changes in a space are not audit-ready, and what are the common gaps? */
export async function listUnreadyChanges(payload) {
  const projectKey = String(payload?.projectKey || payload?.context?.jira?.projectKey || '').trim().toUpperCase();
  if (!SPACE_RE.test(projectKey)) return { error: 'Provide a space key such as IT.' };
  try {
    const located = await locateProject(projectKey);
    if (!located || !(await userCanBrowse(accountIdOf(payload), { projectId: located.projectId }))) return NOT_VISIBLE;
    const d = await getDashboard(projectKey);
    return {
      projectKey,
      total: d.total,
      ready: d.ready,
      needsAttention: d.needsAttention,
      notReady: d.notReady,
      topGaps: d.topGaps,
      changes: d.reports
        .filter((r) => r.verdict !== 'ready')
        .map((r) => ({ key: r.key, summary: r.summary, score: r.score, verdict: r.verdict, gaps: r.gaps.map((g) => g.title) })),
    };
  } catch (error) {
    return { error: String(error?.message || error) };
  }
}
