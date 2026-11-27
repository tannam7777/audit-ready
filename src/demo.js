/**
 * Sample change records so a new space (or a judge) can see the app working immediately.
 * Field ids differ per site, so values are matched to fields by display name and any
 * field the space does not have is simply skipped.
 */
import api, { route } from '@forge/api';

import { FIELD_ALIASES } from './engine/snapshot.js';
import { CHANGE_LABEL } from './jira.js';

const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const adf = (...paragraphs) => ({ type: 'doc', version: 1, content: paragraphs.filter(Boolean).map(paragraph) });
const inDays = (days, hour) => {
  const d = new Date(Date.now() + days * 86400000);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString().replace('Z', '+0000');
};

// Evidence that can live in the description when the work type has no dedicated field for it.
const DESCRIPTION_LABELS = {
  risk: 'Risk',
  impact: 'Impact',
  changeType: 'Change type',
  implementationPlan: 'Implementation plan',
  backoutPlan: 'Backout plan',
  testPlan: 'Test plan',
};
const SAMPLE_FIELDS = [...Object.keys(DESCRIPTION_LABELS), 'plannedStart', 'plannedEnd'];
const MAX_TYPES_TO_TRY = 6;

// Three records at different levels of completeness: well documented, thin, and an emergency.
const SAMPLES = [
  {
    summary: '[Demo] Upgrade payments database to PostgreSQL 16',
    description: 'PostgreSQL 14 reaches end of life. Upgrade the payments cluster to 16 to keep receiving security patches.',
    risk: 'Medium',
    impact: 'Significant',
    changeType: 'Normal',
    implementationPlan: '1. Snapshot the primary. 2. Promote the upgraded replica. 3. Repoint the payments service. 4. Run smoke tests.',
    backoutPlan: 'Repoint the payments service to the old primary and restore from the pre-change snapshot.',
    testPlan: 'Run the full regression suite against the upgraded replica in staging and attach the report.',
    plannedStart: inDays(3, 1),
    plannedEnd: inDays(3, 3),
  },
  {
    summary: '[Demo] Rotate API gateway TLS certificates',
    description: 'Certificates expire next month.',
    risk: 'Low',
    changeType: 'Normal',
    implementationPlan: 'Swap certs.',
    plannedStart: inDays(5, 2),
    plannedEnd: inDays(5, 3),
  },
  {
    summary: '[Demo] Emergency patch for login outage',
    description: 'Login is failing for all users after the last release.',
    changeType: 'Emergency',
    impact: 'Extensive',
  },
];

const idOf = (field) => field.fieldId || field.key;
const isChoice = (field) => ['option', 'priority'].includes(field.schema?.type) || field.schema?.items === 'option';

/**
 * Shape a sample value the way this particular field expects it; undefined to leave it unset.
 * Some Jira Service Management choice fields (Change type, Change risk) do not publish
 * their options, so those are addressed by option name instead of id.
 */
function valueFor(field, wanted) {
  const type = field.schema?.type;
  if (isChoice(field)) {
    const options = field.allowedValues || [];
    let option = { value: String(wanted) };
    if (field.optionNames?.length) {
      const hit =
        field.optionNames.find((n) => n.toLowerCase().includes(String(wanted).toLowerCase())) ||
        (field.required ? field.optionNames[0] : null);
      if (!hit) return undefined;
      option = { value: hit };
    } else if (options.length) {
      const text = (o) => String(o.value || o.name || '').toLowerCase();
      const hit = options.find((o) => text(o).includes(String(wanted).toLowerCase())) || (field.required ? options[0] : null);
      if (!hit) return undefined;
      option = { id: hit.id };
    }
    return type === 'array' ? [option] : option;
  }
  if (type === 'datetime') return wanted;
  if (type === 'date') return String(wanted).slice(0, 10);
  if (type === 'number') return undefined;
  // Single-line text fields take a plain string; every other text field takes a document.
  if (type === 'string' && !field.schema?.custom?.endsWith(':textarea')) return String(wanted);
  return adf(String(wanted));
}

/**
 * Option names for a choice field that does not publish them in the create metadata,
 * read from Jira's own search suggestions for that field.
 */
async function suggestedOptions(field) {
  const numericId = String(idOf(field)).replace('customfield_', '');
  const response = await api
    .asApp()
    .requestJira(route`/rest/api/3/jql/autocompletedata/suggestions?fieldName=${`cf[${numericId}]`}`);
  if (!response.ok) {
    console.log('suggestions', idOf(field), response.status, (await response.text()).slice(0, 200));
    return [];
  }
  const data = await response.json();
  const names = (data.results || [])
    .map((r) => String(r.displayName || r.value || '').replace(/<[^>]+>/g, '').replace(/^"|"$/g, '').trim())
    .filter(Boolean);
  console.log('suggestions', idOf(field), field.name, JSON.stringify(names));
  return names;
}

/** Fill in `allowedValues` (by name) for choice fields that came back without any. */
async function discoverOptions(metaFields) {
  for (const field of metaFields) {
    if (!isChoice(field) || (field.allowedValues || []).length || !String(idOf(field)).startsWith('customfield_')) continue;
    field.optionNames = await suggestedOptions(field);
  }
}

async function readJson(response, what) {
  if (!response.ok) throw new Error(`${what} failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
  return response.json();
}

async function createIssue(fields, optionalIds) {
  const post = (body) =>
    api.asApp().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: body }),
    });

  let response = await post(fields);
  if (response.status === 400) {
    // A site can reject a sample value (for example a renamed option). Drop the optional
    // fields Jira complained about and try once more rather than failing the whole demo.
    const problem = await response.json();
    console.log('create rejected', JSON.stringify(problem), 'sent', JSON.stringify(fields).slice(0, 1500));
    const rejected = Object.keys(problem.errors || {}).filter((id) => optionalIds.has(id));
    if (!rejected.length) throw new Error(`Creating "${fields.summary}" failed (400): ${JSON.stringify(problem).slice(0, 300)}`);
    const retry = { ...fields };
    for (const id of rejected) delete retry[id];
    response = await post(retry);
  }
  return readJson(response, `Creating "${fields.summary}"`);
}

export async function createDemoChanges(projectKey, accountId) {
  const types = await readJson(
    await api.asApp().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`),
    'Reading issue types'
  );
  const list = (types.issueTypes || types.values || []).filter((t) => !t.subtask);
  const isChangeType = (t) => /change/i.test(t.name);
  // Prefer a real change work type, but fall back to others: a space whose change form is
  // not fully configured (a required field with no options) cannot create one at all.
  const candidates = [...list.filter(isChangeType), ...list.filter((t) => !isChangeType(t))].slice(0, MAX_TYPES_TO_TRY);
  if (!candidates.length) throw new Error('This space has no work type the app can create.');

  const skippedTypes = [];
  for (const type of candidates) {
    const meta = await readJson(
      await api.asApp().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes/${type.id}?maxResults=200`),
      'Reading fields'
    );
    const metaFields = meta.fields || meta.values || [];
    await discoverOptions(metaFields);

    const unusable = metaFields.find(
      (f) =>
        f.required &&
        !f.hasDefaultValue &&
        isChoice(f) &&
        !['project', 'issuetype'].includes(idOf(f)) &&
        !(f.allowedValues || []).length &&
        !(f.optionNames || []).length
    );
    if (unusable) {
      skippedTypes.push(`${type.name} (required field "${unusable.name}" has no options)`);
      continue;
    }

    try {
      const result = await createSamples(projectKey, type, metaFields, accountId, !isChangeType(type));
      return { ...result, issueType: type.name, skippedTypes };
    } catch (error) {
      // Nothing was created with this work type, so it is safe to try the next one.
      if (error.createdSoFar?.length) throw error;
      skippedTypes.push(`${type.name} (${String(error.message).slice(0, 160)})`);
    }
  }
  throw new Error(`No work type in this space could be created. ${skippedTypes.join('; ')}`);
}

async function createSamples(projectKey, type, metaFields, accountId, needsLabel) {
  const fieldFor = (aliasKey) =>
    metaFields.find((f) => FIELD_ALIASES[aliasKey].includes(String(f.name).toLowerCase())) || null;
  const hasField = (id) => metaFields.some((f) => idOf(f) === id);
  const optionalIds = new Set(metaFields.filter((f) => !f.required).map(idOf));

  const created = [];
  const missing = new Set();
  for (const sample of SAMPLES) {
    const fields = { project: { key: projectKey }, issuetype: { id: type.id }, summary: sample.summary };
    // Make the person who loaded the demo the implementer, so approving it yourself
    // demonstrates the segregation-of-duties check.
    if (accountId && hasField('assignee')) fields.assignee = { accountId };
    // Work items that are not of a change work type are marked as change records by label.
    if (needsLabel && hasField('labels')) fields.labels = [CHANGE_LABEL];

    const extraParagraphs = [];
    for (const key of SAMPLE_FIELDS) {
      if (sample[key] === undefined) continue;
      const field = fieldFor(key);
      if (field) {
        const value = valueFor(field, sample[key]);
        if (value !== undefined) fields[idOf(field)] = value;
      } else if (DESCRIPTION_LABELS[key]) {
        // No dedicated field on this work type: keep it in the description, where the checks also look.
        extraParagraphs.push(`${DESCRIPTION_LABELS[key]}: ${sample[key]}`);
      } else {
        missing.add(key);
      }
    }
    fields.description = adf(sample.description, ...extraParagraphs);

    let issue;
    try {
      issue = await createIssue(fields, optionalIds);
    } catch (error) {
      error.createdSoFar = created;
      throw error;
    }
    created.push(issue.key);

    if (needsLabel && !hasField('labels')) {
      // The create form has no Labels field; try to label the record afterwards.
      const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issue.key}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ update: { labels: [{ add: CHANGE_LABEL }] } }),
      });
      if (!response.ok) console.log('label failed', issue.key, response.status, (await response.text()).slice(0, 200));
    }
  }
  return { created, fieldsNotInSpace: [...missing] };
}
