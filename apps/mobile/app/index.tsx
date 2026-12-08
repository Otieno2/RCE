import { useCallback, useEffect, useState } from 'react';
import { Link } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { loadSession } from '../lib/session';
import {
  createFieldSync,
  loadDownstreamCache,
  type DownstreamCache,
  type FieldSync,
} from '../lib/sync';

type Snapshot = { unsynced: number; needsAttention: number; oldestUnsyncedAgeMs: number | null };

export default function Home() {
  const [sync, setSync] = useState<FieldSync | null>(null);
  const [state, setState] = useState<Snapshot | null>(null);
  const [cache, setCache] = useState<DownstreamCache | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const config = await loadSession();
      const fieldSync = createFieldSync(config);
      const cached = await loadDownstreamCache();
      if (!mounted) return;
      setSync(fieldSync);
      setState(await fieldSync.snapshot());
      setCache(cached);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const syncNow = useCallback(async () => {
    if (!sync) return;
    setBusy(true);
    setError(null);
    try {
      await sync.drain();
      setCache(await sync.pull());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setState(await sync.snapshot());
      setBusy(false);
    }
  }, [sync]);

  const attention = state?.needsAttention ?? 0;
  const unsynced = state?.unsynced ?? 0;
  const bannerTone =
    attention > 0 ? styles.bannerAttention : unsynced > 0 ? styles.bannerPending : styles.bannerClean;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={[styles.banner, bannerTone]} testID="sync-banner">
        <Text style={styles.bannerTitle}>
          {attention > 0
            ? `${attention} mutation${attention === 1 ? '' : 's'} need attention`
            : unsynced > 0
              ? `${unsynced} saved — waiting to sync`
              : 'All changes synced'}
        </Text>
        <Text style={styles.bannerSub}>
          {state?.oldestUnsyncedAgeMs != null
            ? `Oldest unsynced: ${Math.round(state.oldestUnsyncedAgeMs / 1000)}s ago`
            : 'Queue is empty'}
        </Text>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.row}>
        <Pressable style={styles.button} onPress={() => void syncNow()} disabled={busy || !sync}>
          <Text style={styles.buttonText}>{busy ? 'Syncing…' : 'Sync now'}</Text>
        </Pressable>
        <Link href="/queue" asChild>
          <Pressable style={styles.secondary}>
            <Text style={styles.secondaryText}>Queue</Text>
          </Pressable>
        </Link>
      </View>

      <Link href="/capture" asChild>
        <Pressable style={styles.primaryAction}>
          <Text style={styles.primaryActionText}>+ Capture event</Text>
        </Pressable>
      </Link>

      <Text style={styles.sectionTitle}>
        Sites (last pull: {cache ? new Date(cache.pulledAt).toLocaleString() : 'never'})
      </Text>
      {cache?.sites.length ? (
        cache.sites.map((site) => (
          <View key={site.id} style={styles.card}>
            <Text style={styles.cardTitle}>{site.name}</Text>
            <Text style={styles.cardSub}>
              {(cache.appliancesBySiteId[site.id] ?? []).length} appliances
            </Text>
          </View>
        ))
      ) : (
        <Text style={styles.empty}>No cached sites yet — tap “Sync now” while online.</Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f1f5f9' },
  content: { padding: 16, gap: 12 },
  banner: { borderRadius: 10, padding: 14 },
  bannerTitle: { color: '#0f172a', fontSize: 16, fontWeight: '700' },
  bannerSub: { color: '#334155', marginTop: 2 },
  bannerClean: { backgroundColor: '#bbf7d0' },
  bannerPending: { backgroundColor: '#fde68a' },
  bannerAttention: { backgroundColor: '#fecaca' },
  error: { color: '#b91c1c' },
  row: { flexDirection: 'row', gap: 8 },
  button: { backgroundColor: '#0f172a', borderRadius: 8, paddingVertical: 10, paddingHorizontal: 16 },
  buttonText: { color: '#f8fafc', fontWeight: '600' },
  secondary: {
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: '#94a3b8',
  },
  secondaryText: { color: '#0f172a', fontWeight: '600' },
  primaryAction: { backgroundColor: '#0e7490', borderRadius: 10, padding: 14, alignItems: 'center' },
  primaryActionText: { color: '#f8fafc', fontSize: 16, fontWeight: '700' },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: '#0f172a', marginTop: 8 },
  card: { backgroundColor: '#ffffff', borderRadius: 10, padding: 12 },
  cardTitle: { color: '#0f172a', fontWeight: '600' },
  cardSub: { color: '#64748b', marginTop: 2 },
  empty: { color: '#64748b' },
});
