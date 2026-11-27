import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHECKS, evaluate } from '../src/engine/checks.js';
import { buildSnapshot, toPlainText } from '../src/engine/snapshot.js';

const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const user = (id, name) => ({ accountId: id, displayName: name });

const NAMES = {
  summary: 'Summary',
  customfield_1: 'Change risk',
  customfield_2: 'Impact',
  customfield_3: 'Change type',
  customfield_4: 'Implementation plan',
  customfield_5: 'Backout plan',
  customfield_6: 'Test plan',
  customfield_7: 'Planned start',
  customfield_8: 'Planned end',
  customfield_9: 'Approvals',
};

/** A fully documented, properly approved, closed change. */
function goodIssue(overrides = {}) {
  return {
    key: 'IT-1',
    names: NAMES,
    fields: {
      summary: 'Upgrade payments database',
      issuetype: { name: '[System] Change' },
      status: { name: 'Completed', statusCategory: { key: 'done' } },
      resolution: { name: 'Done' },
      reporter: user('u-req', 'Rita Requester'),
      assignee: user('u-imp', 'Ivan Implementer'),
      description: adf('Postgres 14 reaches end of life; upgrade to 16 for security patches.'),
      customfield_1: { value: 'Medium' },
      customfield_2: { value: 'Significant / Large' },
      customfield_3: { value: 'Normal' },
      customfield_4: adf('1. Snapshot the primary. 2. Promote the upgraded replica. 3. Repoint the application.'),
      customfield_5: adf('Repoint the application to the old primary and restore from the snapshot.'),
      customfield_6: adf('Run the regression suite against the upgraded replica in staging.'),
      customfield_7: '2026-11-20T01:00:00.000+0000',
      customfield_8: '2026-11-20T03:00:00.000+0000',
      customfield_9: [
        {
          finalDecision: 'approved',
          completedDate: { iso8601: '2026-11-18T10:00:00+0000' },
          approvers: [{ approver: user('u-cab', 'Carla CAB'), approverDecision: 'approved' }],
        },
      ],
      issuelinks: [
        { type: { outward: 'relates to' }, outwardIssue: { key: 'IT-9', fields: { summary: 'Regression test run', issuetype: { name: 'Task' } } } },
      ],
      attachment: [{ filename: 'test-report.pdf' }],
      comment: { total: 2 },
      ...overrides,
    },
    changelog: {
      histories: [
        { created: '2026-11-20T01:05:00.000+0000', items: [{ field: 'status', toString: 'Implementing' }] },
        { created: '2026-11-20T02:40:00.000+0000', items: [{ field: 'status', toString: 'Completed' }] },
      ],
    },
  };
}

const run = (issue, policy) => evaluate(buildSnapshot(issue), policy);
const byId = (report, id) => report.results.find((r) => r.id === id);

test('toPlainText flattens ADF, options and nested arrays', () => {
  assert.equal(toPlainText(adf('hello world')), 'hello world');
  assert.equal(toPlainText({ value: 'High' }), 'High');
  assert.equal(toPlainText(null), '');
  assert.equal(toPlainText([adf('a'), adf('b')]), 'a b');
});

test('a complete change is audit-ready', () => {
  const report = run(goodIssue());
  assert.equal(report.verdict, 'ready');
  assert.equal(report.score, 100);
  assert.deepEqual(report.gaps, []);
  assert.equal(report.results.length, CHECKS.length);
});

test('an empty change fails the documentation checks and is not ready', () => {
  const report = run({ key: 'IT-2', names: {}, fields: { summary: 'do the thing', status: { name: 'Open', statusCategory: { key: 'new' } } } });
  assert.equal(report.verdict, 'not-ready');
  for (const id of ['justification', 'risk', 'impact', 'implementation-plan', 'backout-plan', 'testing', 'approval', 'traceability']) {
    assert.equal(byId(report, id).status, 'fail', id);
  }
  // The space has no planned-window fields, so that is a weakness of the space, not of this record.
  assert.equal(byId(report, 'schedule').status, 'warn');
  // Nothing to judge yet for these.
  for (const id of ['segregation', 'approved-before-start', 'closure']) {
    assert.equal(byId(report, id).status, 'na', id);
  }
  assert.equal(report.score, 0);
});

test('self-approval breaks segregation of duties', () => {
  const issue = goodIssue();
  issue.fields.customfield_9[0].approvers[0].approver = user('u-imp', 'Ivan Implementer');
  const report = run(issue);
  assert.equal(byId(report, 'segregation').status, 'fail');
  assert.match(byId(report, 'segregation').detail, /Ivan Implementer/);
  assert.equal(report.verdict, 'not-ready');
});

test('approval after work started fails for a normal change but only warns for an emergency', () => {
  const late = goodIssue();
  late.fields.customfield_9[0].completedDate.iso8601 = '2026-11-20T02:00:00+0000';
  assert.equal(byId(run(late), 'approved-before-start').status, 'fail');

  late.fields.customfield_3 = { value: 'Emergency' };
  const report = run(late);
  assert.equal(byId(report, 'approved-before-start').status, 'warn');
  assert.equal(report.verdict, 'needs-attention');
});

test('work started with no approval at all', () => {
  const issue = goodIssue({ customfield_9: [] });
  const report = run(issue);
  assert.equal(byId(report, 'approval').status, 'fail');
  assert.equal(byId(report, 'approved-before-start').status, 'fail');
});

test('standard changes do not need a per-change approval', () => {
  const issue = goodIssue({ customfield_9: [], customfield_3: { value: 'Standard' } });
  issue.changelog = { histories: [] };
  const report = run(issue);
  assert.equal(byId(report, 'approval').status, 'na');
});

test('pending and declined approvals are reported distinctly', () => {
  const pending = goodIssue({ customfield_9: [{ finalDecision: 'pending', approvers: [] }] });
  assert.match(byId(run(pending), 'approval').detail, /pending/);
  const declined = goodIssue({ customfield_9: [{ finalDecision: 'declined', approvers: [] }] });
  assert.match(byId(run(declined), 'approval').detail, /declined/);
});

test('a test plan without results is a warning, not a pass', () => {
  const issue = goodIssue({ issuelinks: [], attachment: [] });
  const report = run(issue);
  assert.equal(byId(report, 'testing').status, 'warn');
  assert.equal(byId(report, 'traceability').status, 'fail');
});

test('a one-word plan is flagged', () => {
  const report = run(goodIssue({ customfield_5: adf('revert') }));
  assert.equal(byId(report, 'backout-plan').status, 'warn');
});

test('planned end must be after planned start', () => {
  const report = run(goodIssue({ customfield_8: '2026-11-19T03:00:00.000+0000' }));
  assert.equal(byId(report, 'schedule').status, 'fail');
});

test('closed without a resolution fails closure', () => {
  const report = run(goodIssue({ resolution: null }));
  assert.equal(byId(report, 'closure').status, 'fail');
});

test('remote links count towards traceability', () => {
  const issue = goodIssue({ issuelinks: [] });
  const snapshot = buildSnapshot(issue, { remoteLinks: [{ object: { title: 'Runbook', url: 'https://example.atlassian.net/wiki/x' } }] });
  assert.equal(evaluate(snapshot).results.find((r) => r.id === 'traceability').status, 'pass');
});

test('disabled checks are left out of the report and the score', () => {
  const issue = goodIssue({ customfield_5: null });
  assert.equal(run(issue).verdict, 'not-ready');
  const report = run(issue, { disabled: ['backout-plan'] });
  assert.equal(byId(report, 'backout-plan'), undefined);
  assert.equal(report.verdict, 'ready');
});

test('approvals field is found by type when it has been renamed', () => {
  const issue = goodIssue();
  issue.names = { ...NAMES, customfield_9: 'CAB sign-off' };
  issue.schema = { customfield_9: { type: 'sd-approvals', custom: 'com.atlassian.servicedesk.approvals-plugin:sd-approvals' } };
  assert.equal(byId(run(issue), 'approval').status, 'pass');
});

/** A space like a default Jira Service Management one: no plan or planned-window fields at all. */
function issueWithoutPlanFields(description) {
  const issue = goodIssue({ description });
  issue.names = { ...NAMES };
  for (const id of ['customfield_4', 'customfield_5', 'customfield_6', 'customfield_7', 'customfield_8']) {
    delete issue.fields[id];
    delete issue.names[id];
  }
  return issue;
}

test('plans written as sections of the description are recognised', () => {
  const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const description = {
    type: 'doc',
    version: 1,
    content: [
      para('PostgreSQL 14 reaches end of life.'),
      para('Implementation plan: 1. Snapshot the primary. 2. Promote the replica.'),
      { type: 'heading', content: [{ type: 'text', text: 'Rollback plan' }] },
      para('Repoint the service to the old primary.'),
      para('Restore from the snapshot if data diverged.'),
      para('Test plan - run the regression suite in staging.'),
    ],
  };
  const issue = issueWithoutPlanFields(description);
  const snapshot = buildSnapshot(issue);
  assert.match(snapshot.text.implementationPlan, /^1\. Snapshot the primary/);
  assert.equal(snapshot.text.backoutPlan, 'Repoint the service to the old primary. Restore from the snapshot if data diverged.');
  assert.match(snapshot.text.testPlan, /^run the regression suite/);

  const report = evaluate(snapshot);
  assert.equal(byId(report, 'implementation-plan').status, 'pass');
  assert.match(byId(report, 'implementation-plan').detail, /in the description/);
  assert.equal(byId(report, 'backout-plan').status, 'pass');
  // No planned-window fields exist in this space: flagged as weak, with the way out.
  assert.equal(byId(report, 'schedule').status, 'warn');
  assert.match(byId(report, 'schedule').detail, /no planned start\/end fields/);
});

test('risk, impact and change type can be given as lines in the description', () => {
  const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const issue = {
    key: 'IT-7',
    names: {},
    fields: {
      summary: 'Patch login',
      status: { name: 'Open', statusCategory: { key: 'new' } },
      description: {
        type: 'doc',
        version: 1,
        content: [
          para('Impact on customers is being investigated and login is failing.'),
          para('Risk: Medium'),
          para('Impact - Extensive'),
          para('Change type: Emergency'),
          para('This sentence must not be appended to the change type.'),
        ],
      },
    },
  };
  const snapshot = buildSnapshot(issue);
  assert.equal(snapshot.text.risk, 'Medium');
  assert.equal(snapshot.text.impact, 'Extensive');
  assert.equal(snapshot.text.changeType, 'Emergency');
  const report = evaluate(snapshot);
  assert.equal(byId(report, 'risk').status, 'pass');
  assert.equal(byId(report, 'impact').status, 'pass');
});

test('a sentence that merely starts with "Risk" is not read as a risk rating', () => {
  const report = run({
    key: 'IT-8',
    names: {},
    fields: { summary: 'x', status: { name: 'Open', statusCategory: { key: 'new' } }, description: adf('Risk of data loss is low if we snapshot first.') },
  });
  assert.equal(byId(report, 'risk').status, 'fail');
  assert.match(byId(report, 'risk').detail, /add a "Risk:" line/);
});

test('a missing plan in a space without plan fields says where to write it', () => {
  const report = run(issueWithoutPlanFields(adf('Certificates expire next month.')));
  assert.equal(byId(report, 'backout-plan').status, 'fail');
  assert.match(byId(report, 'backout-plan').detail, /add a "Backout plan:" section to the description/);
});
