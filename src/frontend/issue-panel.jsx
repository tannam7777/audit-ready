import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  DynamicTable,
  Heading,
  Inline,
  ProgressBar,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';

import { call, StatusLozenge, VerdictLozenge } from './shared';

const head = {
  cells: [
    { key: 'status', content: 'Result', width: 12 },
    { key: 'check', content: 'Check', width: 24 },
    { key: 'detail', content: 'Finding' },
    { key: 'controls', content: 'Controls', width: 22 },
  ],
};

const App = () => {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setReport(await call('getReport'));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const postEvidence = async () => {
    setBusy(true);
    setError(null);
    try {
      setReport(await call('postEvidence'));
      setPosted(true);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!report && !error) return <Spinner label="Checking audit readiness" />;

  return (
    <Stack space="space.200">
      {error && (
        <SectionMessage appearance="error" title="Could not check this change">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {report && (
        <>
          <Inline space="space.200" alignBlock="center" spread="space-between">
            <Inline space="space.150" alignBlock="center">
              <VerdictLozenge verdict={report.verdict} />
              <Heading as="h3">{report.score}% of applicable checks pass</Heading>
            </Inline>
            <Inline space="space.100">
              <Button onClick={load} isDisabled={busy}>
                Re-check
              </Button>
              <Button appearance="primary" onClick={postEvidence} isDisabled={busy}>
                Post evidence summary
              </Button>
            </Inline>
          </Inline>
          <ProgressBar value={report.score / 100} appearance={report.verdict === 'ready' ? 'success' : 'default'} ariaLabel="Readiness" />
          {posted && (
            <SectionMessage appearance="success">
              <Text>Evidence summary added as a comment on this change.</Text>
            </SectionMessage>
          )}
          <DynamicTable
            head={head}
            rows={report.results.map((r) => ({
              key: r.id,
              cells: [
                { key: 'status', content: <StatusLozenge status={r.status} /> },
                { key: 'check', content: <Text>{r.title}</Text> },
                { key: 'detail', content: <Text>{r.detail}</Text> },
                { key: 'controls', content: <Text>{r.controls.join(', ')}</Text> },
              ],
            }))}
          />
          <Text>Control references are pointers for the reviewer, not a certification.</Text>
        </>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
