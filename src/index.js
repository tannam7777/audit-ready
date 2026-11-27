import Resolver from '@forge/resolver';

import { CHECKS } from './engine/checks.js';
import { createDemoChanges } from './demo.js';
import {
  getDashboard,
  getPolicy,
  getReport,
  postEvidenceComment,
  savePolicy,
  userCanSeeIssue,
  userCanSeeSpace,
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
      // Development only: exercise the visibility check the Rovo/MCP path relies on,
      // since that path cannot be reached on a site without Rovo.
      console.log(
        'visibility self-test',
        JSON.stringify({
          viewerSeesThisIssue: await userCanSeeIssue(issueKeyOf(context)),
          viewerSeesThisSpace: await userCanSeeSpace(issueKeyOf(context).split('-')[0]),
          viewerSeesMissingIssue: await userCanSeeIssue('ZZZNOPE-999999'),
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

const KEY_RE = /^[A-Z][A-Z0-9_]{1,9}-\d+$/;
const SPACE_RE = /^[A-Z][A-Z0-9_]{1,9}$/;

/** Is this change ready for audit? Returns the verdict, score and every gap. */
export async function checkChange(payload) {
  const issueKey = String(payload?.issueKey || payload?.context?.jira?.issueKey || '').trim().toUpperCase();
  if (!KEY_RE.test(issueKey)) return { error: 'Provide a work item key such as IT-12.' };
  try {
    // The key comes from the conversation, so confirm the asker may see that work item.
    // The same answer is given for "does not exist" and "not allowed" so keys cannot be probed.
    if (!(await userCanSeeIssue(issueKey))) return NOT_VISIBLE;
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
    if (!(await userCanSeeSpace(projectKey))) return NOT_VISIBLE;
    const d = await getDashboard(projectKey);
    // A space can hold work items with their own security level. Keep only the records
    // this user can open, and count from those, so nothing hidden leaks through totals.
    const allowed = await Promise.all(d.reports.map((r) => userCanSeeIssue(r.key)));
    const reports = d.reports.filter((_, i) => allowed[i]);
    const gapCounts = {};
    for (const r of reports) for (const g of r.gaps) gapCounts[g.title] = (gapCounts[g.title] || 0) + 1;
    const count = (verdict) => reports.filter((r) => r.verdict === verdict).length;
    return {
      projectKey,
      total: reports.length,
      ready: count('ready'),
      needsAttention: count('needs-attention'),
      notReady: count('not-ready'),
      topGaps: Object.entries(gapCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([title, n]) => ({ title, count: n })),
      changes: reports
        .filter((r) => r.verdict !== 'ready')
        .map((r) => ({ key: r.key, summary: r.summary, score: r.score, verdict: r.verdict, gaps: r.gaps.map((g) => g.title) })),
    };
  } catch (error) {
    return { error: String(error?.message || error) };
  }
}
