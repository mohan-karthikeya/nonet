import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Card, ProgressBar, Surface, Switch, Text } from 'react-native-paper';
import { useBle } from '@/contexts/BleContext';
import { MessageKind } from '@/lib/mesh';

export default function MeshScreen(): React.JSX.Element {
  const { hasInternet, isGateway, radioOn, setRadioOn, problem, activity } = useBle();

  let role = 'Offline: passing payments between nearby phones.';
  if (isGateway) role = 'Online: submitting nearby payments to the blockchain.';
  else if (hasInternet) role = 'Online: passing payments on. This phone has no test FLOW to pay fees.';

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Surface style={styles.section} elevation={2}>
        <View style={styles.row}>
          <Text variant="titleMedium">Bluetooth relay</Text>
          <Switch value={radioOn} onValueChange={setRadioOn} />
        </View>
        <Text>{radioOn ? role : 'Off: this phone cannot send or pass on payments.'}</Text>
        {radioOn && problem && <Text style={styles.problem}>{problem}</Text>}
      </Surface>

      <Text variant="titleMedium">Messages</Text>
      {activity.length === 0 && <Text>Nothing yet. Nearby payments appear here.</Text>}
      {activity.map((item) => (
        <Card key={item.id}>
          <Card.Content style={styles.message}>
            <View style={styles.row}>
              <Text variant="titleSmall">
                {item.kind === MessageKind.Payment ? 'Payment' : 'Receipt'} {item.id}
              </Text>
              <Text>
                {item.received}/{item.total} packets
              </Text>
            </View>
            <ProgressBar progress={item.received / item.total} />
            <Text>
              {item.received < item.total
                ? 'Arriving'
                : item.broadcasting && radioOn
                  ? 'Broadcasting'
                  : 'Not broadcasting'}
            </Text>
          </Card.Content>
        </Card>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12 },
  section: { padding: 16, borderRadius: 12, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  message: { gap: 8 },
  problem: { color: '#B00020' },
});
