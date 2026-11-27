/**
 * Turn a raw Jira issue (GET /rest/api/3/issue/{key}?expand=names,changelog) into a
 * flat, site-independent snapshot the checks can reason about.
 *
 * Custom field ids differ on every Jira site, so fields are resolved by display name
 * through the `names` expansion rather than by id.
 */

const APPROVALS_FIELD_TYPE = 'sd-approvals';

/** Display-name aliases for the fields a change record is expected to carry. */
export const FIELD_ALIASES = {
  risk: ['change risk', 'risk', 'risk level'],
  impact: ['impact', 'business impact'],
  changeType: ['change type'],
  changeReason: ['change reason', 'reason for change', 'justification'],
  implementationPlan: ['implementation plan', 'implementation steps'],
  backoutPlan: ['backout plan', 'rollback plan', 'back-out plan'],
  testPlan: ['test plan', 'testing plan', 'verification plan'],
  plannedStart: ['planned start', 'planned start date', 'change start date'],
  plannedEnd: ['planned end', 'planned end date', 'change completion date'],
  approvals: ['approvals'],
};

/** Flatten Atlassian Document Format (or any nested value) into plain text. */
export function toPlainText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(toPlainText).filter(Boolean).join(' ').trim();
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text.trim();
    if (Array.isArray(value.content)) return toPlainText(value.content);
    // Select / option / user style values.
    for (const key of ['value', 'name', 'displayName']) {
      if (typeof value[key] === 'string') return value[key].trim();
    }
  }
  return '';
}

/** Headings people use when a space has no dedicated plan fields and plans live in the description. */
const SECTION_LABELS = {
  implementationPlan: '(?:implementation|deployment|rollout)\\s+(?:plan|steps)',
  backoutPlan: '(?:back-?out|roll-?back)\\s+plan',
  testPlan: '(?:test(?:ing)?|verification|validation)\\s+(?:plan|evidence|results?)',
  risk: '(?:change\\s+)?risk(?:\\s+(?:level|assessment))?',
  impact: '(?:business\\s+)?impact(?:\\s+assessment)?',
  changeType: 'change\\s+type',
};
/** Sections that hold free text and may run over several paragraphs. */
const MULTI_BLOCK_SECTIONS = new Set(['implementationPlan', 'backoutPlan', 'testPlan']);

// A label only counts when it is the whole block (a heading) or is followed by a
// separator, so an ordinary sentence starting with "Impact" or "Risk" is not a section.
const SECTION_PATTERNS = Object.fromEntries(
  Object.entries(SECTION_LABELS).map(([key, label]) => [key, new RegExp(`^${label}\\s*(?:[:\\-–—]\\s*(.*))?$`, 'is')])
);

/**
 * Pull "Implementation plan: ...", "Risk: Medium" style sections out of a description.
 * A section starts at a heading or paragraph that begins with a known label; plan
 * sections run until the next labelled block.
 */
export function extractSections(description) {
  const blocks = Array.isArray(description?.content) ? description.content : [];
  const sections = {};
  let current = null;
  for (const block of blocks) {
    const text = toPlainText(block);
    if (!text) continue;
    let matched = false;
    for (const [key, pattern] of Object.entries(SECTION_PATTERNS)) {
      const m = pattern.exec(text);
      if (!m) continue;
      sections[key] = (m[1] || '').trim();
      current = key;
      matched = true;
      break;
    }
    if (matched) continue;
    if (current && (MULTI_BLOCK_SECTIONS.has(current) || !sections[current])) {
      sections[current] = `${sections[current]} ${text}`.trim();
    }
  }
  return sections;
}

function findField(fields, names, aliases) {
  const wanted = aliases.map((a) => a.toLowerCase());
  for (const [id, name] of Object.entries(names || {})) {
    if (wanted.includes(String(name).toLowerCase())) {
      return { id, name, value: fields[id], present: true };
    }
  }
  return { id: null, name: null, value: undefined, present: false };
}

function normaliseApprovals(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((a) => ({
    decision: String(a.finalDecision || 'pending').toLowerCase(),
    completedAt: a.completedDate?.iso8601 || a.completedDate?.jira || null,
    approvers: (a.approvers || []).map((p) => ({
      accountId: p.approver?.accountId || null,
      displayName: p.approver?.displayName || 'Unknown',
      decision: String(p.approverDecision || 'pending').toLowerCase(),
    })),
  }));
}

function firstTimeInProgress(changelog) {
  const histories = [...(changelog?.histories || [])].sort(
    (a, b) => new Date(a.created) - new Date(b.created)
  );
  for (const h of histories) {
    for (const item of h.items || []) {
      if (item.field !== 'status') continue;
      const to = String(item.toString || '').toLowerCase();
      if (/implement|in progress|deploy|rolling out/.test(to)) return h.created;
    }
  }
  return null;
}

export function buildSnapshot(issue, { remoteLinks = [] } = {}) {
  const fields = issue.fields || {};
  const names = issue.names || {};
  const resolved = {};
  for (const [key, aliases] of Object.entries(FIELD_ALIASES)) {
    resolved[key] = findField(fields, names, aliases);
  }

  // The approvals field can be renamed; fall back to locating it by field type.
  let approvalsRaw = resolved.approvals.value;
  if (!Array.isArray(approvalsRaw)) {
    const schema = issue.schema || {};
    const id = Object.keys(schema).find(
      (k) => schema[k]?.type === APPROVALS_FIELD_TYPE || String(schema[k]?.custom || '').endsWith(`:${APPROVALS_FIELD_TYPE}`)
    );
    if (id) approvalsRaw = fields[id];
  }

  const links = (fields.issuelinks || []).map((l) => {
    const other = l.outwardIssue || l.inwardIssue || {};
    return {
      key: other.key || null,
      type: other.fields?.issuetype?.name || '',
      summary: other.fields?.summary || '',
      relation: l.outwardIssue ? l.type?.outward : l.type?.inward,
    };
  });

  const text = Object.fromEntries(
    ['risk', 'impact', 'changeType', 'changeReason', 'implementationPlan', 'backoutPlan', 'testPlan'].map((k) => [
      k,
      toPlainText(resolved[k].value),
    ])
  );
  // Spaces without dedicated plan fields keep the plans in the description.
  const sections = extractSections(fields.description);
  const planSource = {};
  for (const key of ['implementationPlan', 'backoutPlan', 'testPlan', 'risk', 'impact', 'changeType']) {
    if (text[key]) planSource[key] = 'field';
    else if (sections[key]) {
      text[key] = sections[key];
      planSource[key] = 'description';
    }
  }

  return {
    key: issue.key,
    summary: fields.summary || '',
    issueType: fields.issuetype?.name || '',
    labels: fields.labels || [],
    status: fields.status?.name || '',
    statusCategory: fields.status?.statusCategory?.key || '',
    resolution: fields.resolution?.name || null,
    reporter: fields.reporter ? { accountId: fields.reporter.accountId, displayName: fields.reporter.displayName } : null,
    assignee: fields.assignee ? { accountId: fields.assignee.accountId, displayName: fields.assignee.displayName } : null,
    description: toPlainText(fields.description),
    text,
    planSource,
    fieldPresent: Object.fromEntries(Object.entries(resolved).map(([k, v]) => [k, v.present])),
    plannedStart: resolved.plannedStart.value || null,
    plannedEnd: resolved.plannedEnd.value || null,
    approvals: normaliseApprovals(approvalsRaw),
    links,
    remoteLinks: remoteLinks.map((r) => ({ title: r.object?.title || '', url: r.object?.url || '' })),
    attachmentCount: (fields.attachment || []).length,
    commentCount: fields.comment?.total ?? (fields.comment?.comments || []).length,
    startedAt: firstTimeInProgress(issue.changelog),
  };
}
