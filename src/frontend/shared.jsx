import React from 'react';
import { Lozenge } from '@forge/react';
import { invoke } from '@forge/bridge';

export const VERDICT = {
  ready: { label: 'Audit-ready', appearance: 'success' },
  'needs-attention': { label: 'Needs attention', appearance: 'moved' },
  'not-ready': { label: 'Not ready', appearance: 'removed' },
};

export const STATUS = {
  pass: { label: 'Pass', appearance: 'success' },
  fail: { label: 'Gap', appearance: 'removed' },
  warn: { label: 'Weak', appearance: 'moved' },
  na: { label: 'N/A', appearance: 'default' },
};

export const VerdictLozenge = ({ verdict }) => {
  const v = VERDICT[verdict] || VERDICT['not-ready'];
  return (
    <Lozenge appearance={v.appearance} isBold>
      {v.label}
    </Lozenge>
  );
};

export const StatusLozenge = ({ status }) => {
  const s = STATUS[status] || STATUS.na;
  return <Lozenge appearance={s.appearance}>{s.label}</Lozenge>;
};

/** Call a resolver and unwrap the { ok, data, error } envelope. */
export async function call(name, payload) {
  const response = await invoke(name, payload);
  if (!response?.ok) throw new Error(response?.error || 'Something went wrong.');
  return response.data;
}
