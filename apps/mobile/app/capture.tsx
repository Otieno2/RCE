import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { chargesSummary, extractNameplateFields, type NameplateDraft } from '@rce/ocr';
import { uuidv7 } from '@rce/sync';
import { loadSession } from '../lib/session';
import { createFieldSync, type FieldSync } from '../lib/sync';

const EVENT_TYPES = [
  'refrigerant_add',
  'leak_inspection',
  'leak_repair',
  'verification_initial',
  'verification_followup',
  'charge_verification',
] as const;

export default function Capture() {
  const [sync, setSync] = useState<FieldSync | null>(null);
  const [applianceId, setApplianceId] = useState('');
  const [eventType, setEventType] = useState<string>('refrigerant_add');
  const [quantity, setQuantity] = useState('');
  const [occurredAt, setOccurredAt] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');

  // Nameplate OCR (spec §4.5): the text source stands in for on-device ML Kit
  // output; a real camera pass feeds the same parser.
  const [plateText, setPlateText] = useState('');
  const [draft, setDraft] = useState<NameplateDraft | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const config = await loadSession();
      setSync(createFieldSync(config));
    })();
  }, []);

  const parsePlate = useCallback(() => {
    const parsed = extractNameplateFields(plateText, 'on-device-mlkit-sim');
    setDraft(parsed);
    setConfirmed(false);
  }, [plateText]);

  const save = useCallback(async () => {
    if (!sync) return;
    const iso = `${occurredAt}T12:00:00.000Z`;
    try {
      if (draft && confirmed) {
        // FA-OCR-1: only the confirmation path creates appliance data from OCR.
        await sync.enqueue('create_appliance', {
          appliance: {
            id: uuidv7(),
            unique_description: draft.model ?? 'OCR appliance',
            appliance_type: 'commercial_refrigeration',
            refrigerant_code: draft.refrigerantCode ?? 'UNKNOWN',
            full_charge_lbs: draft.charges[0]?.lbs ?? 0,
            full_charge_method: 'factory_nameplate',
            leak_calc_method: 'rolling_average',
            manufacturer: draft.manufacturer ?? undefined,
            model: draft.model ?? undefined,
            serial: draft.serial ?? undefined,
            ocr_charge_unconfirmed: false,
          },
        });
        setStatus(
          `Appliance from nameplate queued (${chargesSummary(draft)}). Saved offline until sync.`,
        );
      } else {
        await sync.enqueue('create_event', {
          event: {
            id: uuidv7(),
            appliance_id: applianceId,
            event_type: eventType,
            occurred_at: iso,
            quantity_lbs: quantity ? Number(quantity) : undefined,
            payload: note ? { note } : {},
          },
        });
        setStatus('Event saved to the outbox. It syncs when you are online.');
      }
      setQuantity('');
      setNote('');
      setDraft(null);
      setPlateText('');
      setConfirmed(false);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    }
  }, [sync, draft, confirmed, applianceId, eventType, quantity, occurredAt, note]);

  const low = draft?.lowConfidenceFields ?? [];

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.label}>Appliance ID (from the site list)</Text>
      <TextInput style={styles.input} value={applianceId} onChangeText={setApplianceId} placeholder="0194…" />

      <Text style={styles.label}>Event type</Text>
      <View style={styles.chips}>
        {EVENT_TYPES.map((t) => (
          <Pressable
            key={t}
            style={[styles.chip, eventType === t && styles.chipActive]}
            onPress={() => setEventType(t)}
          >
            <Text style={eventType === t ? styles.chipTextActive : styles.chipText}>{t}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.label}>Quantity (lbs, for additions)</Text>
      <TextInput style={styles.input} value={quantity} onChangeText={setQuantity} keyboardType="decimal-pad" />

      <Text style={styles.label}>Occurred on (YYYY-MM-DD)</Text>
      <TextInput style={styles.input} value={occurredAt} onChangeText={setOccurredAt} autoCapitalize="none" />

      <Text style={styles.label}>Note / cause / repair detail</Text>
      <TextInput style={[styles.input, styles.multiline]} value={note} onChangeText={setNote} multiline />

      <Text style={styles.section}>Nameplate OCR</Text>
      <Text style={styles.hint}>
        Paste or capture on-device OCR text. Nothing is saved until you confirm — low-confidence
        fields are highlighted (FA-OCR-1).
      </Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={plateText}
        onChangeText={setPlateText}
        placeholder={'Manufacturer: …\nModel: …\nRefrigerant: R-404A\nFactory Charge: 12.5 LBS'}
        multiline
      />
      <Pressable style={styles.secondary} onPress={parsePlate} disabled={!plateText.trim()}>
        <Text style={styles.secondaryText}>Parse nameplate</Text>
      </Pressable>

      {draft ? (
        <View style={styles.draft}>
          <Text style={styles.draftRow}>
            Manufacturer: {draft.manufacturer ?? '—'}
            {low.includes('manufacturer') ? '  ⚠' : ''}
          </Text>
          <Text style={styles.draftRow}>
            Model: {draft.model ?? '—'}
            {low.includes('model') ? '  ⚠' : ''}
          </Text>
          <Text style={styles.draftRow}>
            Serial: {draft.serial ?? '—'}
            {low.includes('serial') ? '  ⚠' : ''}
          </Text>
          <Text style={styles.draftRow}>
            Refrigerant: {draft.refrigerantCode ?? '—'}
            {low.includes('refrigerant') ? '  ⚠' : ''}
          </Text>
          <Text style={styles.draftRow}>
            Charge: {chargesSummary(draft) || '—'}
            {low.includes('charge') ? '  ⚠' : ''}
          </Text>
          <Pressable
            style={[styles.chip, confirmed && styles.chipActive]}
            onPress={() => setConfirmed((c) => !c)}
          >
            <Text style={confirmed ? styles.chipTextActive : styles.chipText}>
              {confirmed ? '✓ Confirmed — save as appliance' : 'I confirm these values'}
            </Text>
          </Pressable>
        </View>
      ) : null}

      <Pressable
        style={[styles.primaryAction, (!sync || (!draft && !applianceId)) && styles.disabled]}
        disabled={!sync || (!draft && !applianceId)}
        onPress={() => void save()}
      >
        <Text style={styles.primaryActionText}>{draft ? 'Queue appliance' : 'Queue event'}</Text>
      </Pressable>

      {status ? <Text style={styles.status}>{status}</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f1f5f9' },
  content: { padding: 16, gap: 10 },
  label: { fontWeight: '600', color: '#0f172a' },
  section: { fontSize: 15, fontWeight: '700', color: '#0f172a', marginTop: 10 },
  hint: { color: '#64748b' },
  input: {
    backgroundColor: '#ffffff',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  multiline: { minHeight: 72, textAlignVertical: 'top' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#94a3b8',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  chipActive: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  chipText: { color: '#0f172a' },
  chipTextActive: { color: '#f8fafc' },
  draft: { backgroundColor: '#ffffff', borderRadius: 10, padding: 12, gap: 4 },
  draftRow: { color: '#0f172a' },
  secondary: {
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: '#94a3b8',
    alignSelf: 'flex-start',
  },
  secondaryText: { color: '#0f172a', fontWeight: '600' },
  primaryAction: { backgroundColor: '#0e7490', borderRadius: 10, padding: 14, alignItems: 'center' },
  primaryActionText: { color: '#f8fafc', fontSize: 16, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  status: { color: '#0e7490' },
});
