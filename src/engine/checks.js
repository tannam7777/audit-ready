/**
 * Audit-readiness checks for a change record.
 *
 * Every check is a pure function of the snapshot and returns
 *   { status: 'pass' | 'fail' | 'warn' | 'na', detail: string }
 * so the same rules drive the issue panel, the space dashboard and the Rovo agent.
 *
 * `controls` maps each check to the change-management controls an auditor will ask
 * about. They are pointers for the reviewer, not a claim of certification.
 */

const MIN_PLAN_CHARS = 20;

const pass = (detail) => ({ status: 'pass', detail });
const fail = (detail) => ({ status: 'fail', detail });
const warn = (detail) => ({ status: 'warn', detail });
const na = (detail) => ({ status: 'na', detail });

const isEmergency = (s) => /emergency/i.test(s.text.changeType);
const isStandard = (s) => /standard/i.test(s.text.changeType);
const approvedRounds = (s) => s.approvals.filter((a) => a.decision === 'approved');

function planCheck(s, key, label) {
  const text = s.text[key];
  if (!text) {
    return s.fieldPresent[key]
      ? fail(`No ${label.toLowerCase()} recorded.`)
      : fail(`No ${label.toLowerCase()} recorded. This space has no "${label}" field, so add a "${label}:" section to the description.`);
  }
  if (text.length < MIN_PLAN_CHARS) return warn(`${label} is only ${text.length} characters; an auditor will expect real steps.`);
  const where = s.planSource?.[key] === 'description' ? 'in the description' : 'in its own field';
  return pass(`${label} recorded ${where} (${text.length} characters).`);
}

/** Risk and impact: a rating in its own field, or a "Risk: Medium" line in the description. */
function ratingCheck(s, key, label) {
  const value = s.text[key];
  if (value) return pass(`${label} recorded as "${value.slice(0, 80)}".`);
  return s.fieldPresent[key]
    ? fail(`${label} has not been set.`)
    : fail(`${label} has not been set. This work type has no "${label}" field, so add a "${label}:" line to the description.`);
}

export const CHECKS = [
  {
    id: 'justification',
    title: 'Business justification',
    controls: ['SOC 2 CC8.1', 'ISO 27001 A.8.32'],
    run: (s) => {
      const text = s.text.changeReason || s.description;
      return text ? pass('Reason for the change is documented.') : fail('No description or change reason explains why this change is needed.');
    },
  },
  {
    id: 'risk',
    title: 'Risk assessed',
    controls: ['SOC 2 CC3.4', 'ISO 27001 A.8.32'],
    run: (s) => ratingCheck(s, 'risk', 'Risk'),
  },
  {
    id: 'impact',
    title: 'Impact assessed',
    controls: ['SOC 2 CC3.4', 'ITIL Change Enablement'],
    run: (s) => ratingCheck(s, 'impact', 'Impact'),
  },
  {
    id: 'implementation-plan',
    title: 'Implementation plan',
    controls: ['SOC 2 CC8.1'],
    run: (s) => planCheck(s, 'implementationPlan', 'Implementation plan'),
  },
  {
    id: 'backout-plan',
    title: 'Backout plan',
    controls: ['SOC 2 CC8.1', 'ISO 27001 A.8.32'],
    run: (s) => planCheck(s, 'backoutPlan', 'Backout plan'),
  },
  {
    id: 'testing',
    title: 'Testing evidence',
    controls: ['SOC 2 CC8.1', 'ISO 27001 A.8.29'],
    run: (s) => {
      const testLinks = s.links.filter((l) => /test|qa|verification/i.test(`${l.type} ${l.summary}`));
      if (s.text.testPlan && (testLinks.length || s.attachmentCount)) {
        return pass('Test plan recorded with supporting evidence attached or linked.');
      }
      if (s.text.testPlan) return warn('Test plan recorded, but no test result is attached or linked.');
      if (testLinks.length) return pass(`Linked to test work: ${testLinks.map((l) => l.key).join(', ')}.`);
      if (s.attachmentCount) return warn(`${s.attachmentCount} attachment(s) present but no test plan describes what was verified.`);
      return fail('No test plan, linked test work or attached test result.');
    },
  },
  {
    id: 'approval',
    title: 'Approval recorded',
    controls: ['SOC 2 CC8.1', 'ISO 27001 A.8.32', 'SOX ITGC'],
    run: (s) => {
      const approved = approvedRounds(s);
      if (approved.length) {
        const names = approved.flatMap((a) => a.approvers.filter((p) => p.decision === 'approved').map((p) => p.displayName));
        return pass(`Approved by ${[...new Set(names)].join(', ') || 'an approver'}.`);
      }
      if (s.approvals.some((a) => a.decision === 'declined')) return fail('The change was declined and has no later approval.');
      if (isStandard(s)) return na('Standard (pre-approved) change; no per-change approval required.');
      if (s.approvals.length) return fail('Approval was requested but is still pending.');
      return fail('No approval has been requested or recorded.');
    },
  },
  {
    id: 'segregation',
    title: 'Segregation of duties',
    controls: ['SOC 2 CC5.1', 'SOX ITGC', 'ISO 27001 A.5.3'],
    run: (s) => {
      const approvers = approvedRounds(s).flatMap((a) => a.approvers.filter((p) => p.decision === 'approved'));
      if (!approvers.length) return na('Cannot be assessed until the change is approved.');
      const conflicts = approvers.filter(
        (p) => p.accountId && (p.accountId === s.reporter?.accountId || p.accountId === s.assignee?.accountId)
      );
      if (conflicts.length) {
        return fail(`${conflicts[0].displayName} approved a change they also raised or implemented.`);
      }
      return pass('Approver is independent of the requester and the implementer.');
    },
  },
  {
    id: 'schedule',
    title: 'Planned change window',
    controls: ['ITIL Change Enablement'],
    run: (s) => {
      if (!s.fieldPresent.plannedStart && !s.fieldPresent.plannedEnd) {
        return warn('This space has no planned start/end fields. Add them, or switch this check off in the Audit Ready policy.');
      }
      if (!s.plannedStart || !s.plannedEnd) return fail('Planned start and end are not both set.');
      if (new Date(s.plannedEnd) <= new Date(s.plannedStart)) return fail('Planned end is not after planned start.');
      return pass('Planned start and end are set.');
    },
  },
  {
    id: 'approved-before-start',
    title: 'Approved before implementation',
    controls: ['SOC 2 CC8.1', 'SOX ITGC'],
    run: (s) => {
      if (!s.startedAt) return na('Implementation has not started yet.');
      const times = approvedRounds(s).map((a) => a.completedAt).filter(Boolean).map((t) => new Date(t));
      if (!times.length) {
        return isEmergency(s)
          ? warn('Emergency change started without approval; record a retrospective approval.')
          : fail('Implementation started without a recorded approval.');
      }
      const earliest = new Date(Math.min(...times));
      if (earliest <= new Date(s.startedAt)) return pass('Approval was granted before work started.');
      return isEmergency(s)
        ? warn('Emergency change was approved after work started (retrospective approval).')
        : fail('Approval was granted after implementation had already started.');
    },
  },
  {
    id: 'traceability',
    title: 'Traceability',
    controls: ['SOC 2 CC8.1', 'ISO 27001 A.8.32'],
    run: (s) => {
      const count = s.links.length + s.remoteLinks.length;
      return count
        ? pass(`${count} linked item(s) connect this change to its work and documentation.`)
        : fail('Not linked to any work item, incident, pull request or document.');
    },
  },
  {
    id: 'closure',
    title: 'Closure record',
    controls: ['ITIL Change Enablement', 'ISO 27001 A.5.27'],
    run: (s) => {
      if (s.statusCategory !== 'done') return na('Change is not closed yet.');
      if (!s.resolution) return fail('Closed without a resolution.');
      if (!s.commentCount) return warn(`Resolved as "${s.resolution}" but no comment records the outcome.`);
      return pass(`Resolved as "${s.resolution}" with the outcome recorded.`);
    },
  },
];

/**
 * Run every enabled check and summarise.
 * @param {object} snapshot result of buildSnapshot
 * @param {{disabled?: string[]}} policy checks the space admin has switched off
 */
export function evaluate(snapshot, policy = {}) {
  const disabled = new Set(policy.disabled || []);
  const results = CHECKS.filter((c) => !disabled.has(c.id)).map((c) => ({
    id: c.id,
    title: c.title,
    controls: c.controls,
    ...c.run(snapshot),
  }));

  const applicable = results.filter((r) => r.status !== 'na');
  const passed = applicable.filter((r) => r.status === 'pass').length;
  const failed = applicable.filter((r) => r.status === 'fail');
  const warned = applicable.filter((r) => r.status === 'warn');
  const score = applicable.length ? Math.round((passed / applicable.length) * 100) : 0;

  let verdict = 'ready';
  if (failed.length) verdict = 'not-ready';
  else if (warned.length) verdict = 'needs-attention';

  return {
    key: snapshot.key,
    summary: snapshot.summary,
    status: snapshot.status,
    verdict,
    score,
    counts: { passed, failed: failed.length, warned: warned.length, notApplicable: results.length - applicable.length },
    gaps: [...failed, ...warned].map((r) => ({ id: r.id, title: r.title, status: r.status, detail: r.detail })),
    results,
  };
}
