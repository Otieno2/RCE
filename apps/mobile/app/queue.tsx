import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { OutboxRecord } from '@rce/sync';
import { loadSession } from '../lib/session';
import { createFieldSync, type FieldSync } from '../lib/sync';

const STATE_COLORS: Record<OutboxRecord['status'], string> = {
  saved: '#fde68a',
  syncing: '#bfdbfe',
  synced: '#bbf7d0',
  needs_attention: '#fecaca',
};

export default function Queue() {
  const [sync, setSync] = useState<FieldSync | null>(null);
  const [records, setRecords] = useState<OutboxRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async (fieldSync: FieldSync) => {
    setRecords(await fieldSync.listQueue());
  }, []);

  useEffect(() => {
    void (async () => {
      const config = await loadSession();
      const fieldSync = createFieldSync(config);
      setSync(fieldSync);
      await refresh(fieldSync);
    })();
  }, [refresh]);

  const resubmit = useCallback(
    async (clientMutationId: string) => {
      if (!sync) return;
      setBusyId(clientMutationId);
      try {
        await sync.resubmit(clientMutationId);
        await sync.drain().catch(() => undefined);
        await refresh(sync);
      } finally {
        setBusyId(null);
      }
    },
    [sync, refresh],
  );

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.heading}>Outbox</Text>
      <Text style={styles.hint}>
        Every capture lands here first and survives app kills. Failed records move to
        needs-attention; fix the cause and resubmit.
      </Text>
      {records.length === 0 ? <Text style={styles.empty}>Queue is empty.</Text> : null}
      {records.map((record) => (
        <View key={record.client_mutation_id} style={styles.card}>
          <View style={[styles.badge, { backgroundColor: STATE_COLORS[record.status] }]}>
            <Text style={styles.badgeText}>{record.status}</Text>
          </View>
          <Text style={styles.type}>
            {record.type} · {record.client_mutation_id.slice(0, 8)}…
          </Text>
          <Text style={styles.meta}>
            attempts {record.attempts}
            {record.next_attempt_at
              ? ` · next try ${new Date(record.next_attempt_at).toLocaleTimeString()}`
              : ''}
          </Text>
          {record.last_error ? (
            <Text style={styles.error}>
              {record.last_error.code}: {record.last_error.message}
            </Text>
          ) : null}
          {record.status === 'needs_attention' ? (
            <Pressable
              style={styles.resubmit}
              disabled={busyId === record.client_mutation_id}
              onPress={() => void resubmit(record.client_mutation_id)}
            >
              <Text style={styles.resubmitText}>
                {busyId === record.client_mutation_id ? 'Resubmitting…' : 'Resubmit'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f1f5f9' },
  content: { padding: 16, gap: 10 },
  heading: { fontSize: 17, fontWeight: '700', color: '#0f172a' },
  hint: { color: '#64748b' },
  empty: { color: '#64748b' },
  card: { backgroundColor: '#ffffff', borderRadius: 10, padding: 12, gap: 4 },
  badge: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  badgeText: { fontSize: 12, fontWeight: '700', color: '#0f172a' },
  type: { color: '#0f172a', fontWeight: '600' },
  meta: { color: '#64748b' },
  error: { color: '#b91c1c' },
  resubmit: {
    alignSelf: 'flex-start',
    backgroundColor: '#0f172a',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 4,
  },
  resubmitText: { color: '#f8fafc', fontWeight: '600' },
});
