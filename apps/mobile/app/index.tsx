import { View, Text } from 'react-native';

export default function Home() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Text>Field app shell — Phase 1 scope. Local-first: every write hits SQLite first.</Text>
    </View>
  );
}
