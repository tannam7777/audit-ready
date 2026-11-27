import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Link,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Toggle,
} from '@forge/react';

import { call, VerdictLozenge } from './shared';

const changeHead = {
  cells: [
    { key: 'key', content: 'Change', width: 10 },
    { key: 'summary', content: 'Summary' },
    { key: 'status', content: 'Status', width: 14 },
    { key: 'verdict', content: 'Readiness', width: 16 },
    { key: 'score', content: 'Score', width: 8 },
    { key: 'gaps', content: 'Gaps', width: 30 },
  ],
};

const settingsHead = {
  cells: [
    { key: 'on', content: 'Required', width: 12 },
    { key: 'check', content: 'Check' },
    { key: 'controls', content: 'Controls' },
  ],
};

const Overview = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await call('getDashboard'));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const loadDemo = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await call('createDemo');
      setNote(
        `Created ${result.created.join(', ')} as "${result.issueType}".` +
          (result.skippedTypes.length ? ` Skipped work types this space cannot create yet: ${result.skippedTypes.join('; ')}.` : '')
      );
      await load();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  if (!data && !error) return <Spinner label="Loading change records" />;

  return (
    <Stack space="space.200">
      {error && (
        <SectionMessage appearance="error" title="Something went wrong">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {note && (
        <SectionMessage appearance="success">
          <Text>{note}</Text>
        </SectionMessage>
      )}
      {data && (
        <>
          <Inline space="space.300" alignBlock="center" spread="space-between">
            <Heading as="h3">
              {data.ready} of {data.total} recent changes are audit-ready
            </Heading>
            <Inline space="space.100">
              <Button onClick={load} isDisabled={busy}>
                Refresh
              </Button>
              <Button onClick={loadDemo} isDisabled={busy}>
                Create sample changes
              </Button>
            </Inline>
          </Inline>
          <Text>
            Not ready: {data.notReady}. Needs attention: {data.needsAttention}. Ready: {data.ready}.
            {` Checking: ${[...data.changeTypesFound, `anything labelled "${data.changeLabel}"`].join(', ')}.`}
          </Text>
          {data.topGaps.length > 0 && (
            <SectionMessage appearance="warning" title="Most common gaps">
              <Text>{data.topGaps.map((g) => `${g.title} (${g.count})`).join(', ')}</Text>
            </SectionMessage>
          )}
          <DynamicTable
            head={changeHead}
            rowsPerPage={15}
            emptyView="No change records yet. Use “Create sample changes” to see the checks in action."
            rows={data.reports.map((r) => ({
              key: r.key,
              cells: [
                { key: 'key', content: <Link href={`/browse/${r.key}`}>{r.key}</Link> },
                { key: 'summary', content: <Text>{r.summary}</Text> },
                { key: 'status', content: <Text>{r.status}</Text> },
                { key: 'verdict', content: <VerdictLozenge verdict={r.verdict} /> },
                { key: 'score', content: <Text>{r.score}%</Text> },
                { key: 'gaps', content: <Text>{r.gaps.map((g) => g.title).join(', ') || 'None'}</Text> },
              ],
            }))}
          />
        </>
      )}
    </Stack>
  );
};

const Settings = () => {
  const [settings, setSettings] = useState(null);
  const [disabled, setDisabled] = useState([]);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    call('getSettings')
      .then((s) => {
        setSettings(s);
        setDisabled(s.policy.disabled);
      })
      .catch((e) => setError(e.message));
  }, []);

  const toggle = (id) => {
    setSaved(false);
    setDisabled((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  };

  const save = async () => {
    setError(null);
    try {
      const policy = await call('saveSettings', { disabled });
      setDisabled(policy.disabled);
      setSaved(true);
    } catch (e) {
      setError(e.message);
    }
  };

  if (!settings && !error) return <Spinner label="Loading policy" />;

  return (
    <Stack space="space.200">
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {saved && (
        <SectionMessage appearance="success">
          <Text>Policy saved for this space.</Text>
        </SectionMessage>
      )}
      {settings && (
        <>
          <Text>Switch off the checks your change policy does not require. Disabled checks are left out of the score.</Text>
          <DynamicTable
            head={settingsHead}
            rows={settings.checks.map((c) => ({
              key: c.id,
              cells: [
                { key: 'on', content: <Toggle isChecked={!disabled.includes(c.id)} onChange={() => toggle(c.id)} label={c.title} /> },
                { key: 'check', content: <Text>{c.title}</Text> },
                { key: 'controls', content: <Text>{c.controls.join(', ')}</Text> },
              ],
            }))}
          />
          <Inline>
            <Button appearance="primary" onClick={save}>
              Save policy
            </Button>
          </Inline>
        </>
      )}
    </Stack>
  );
};

const App = () => (
  <Tabs id="audit-ready-tabs">
    <TabList>
      <Tab>Change readiness</Tab>
      <Tab>Policy</Tab>
    </TabList>
    <TabPanel>
      <Overview />
    </TabPanel>
    <TabPanel>
      <Settings />
    </TabPanel>
  </Tabs>
);

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
