import { Stack } from 'expo-router';
import { StyleSheet } from 'react-native';

export default function RootLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: styles.header,
        headerTintColor: '#f8fafc',
        headerTitleStyle: styles.headerTitle,
      }}
    >
      <Stack.Screen name="index" options={{ title: 'RCE Field' }} />
      <Stack.Screen name="capture" options={{ title: 'Capture' }} />
      <Stack.Screen name="queue" options={{ title: 'Sync queue' }} />
    </Stack>
  );
}

const styles = StyleSheet.create({
  header: { backgroundColor: '#0f172a' },
  headerTitle: { fontWeight: '600' },
});
