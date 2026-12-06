export interface DeviceAdapter {
  scan(): Promise<Iterable<{ vendorId: string; productId: string }>>;
  readMeasurement(deviceId: string): Promise<{
    kind: 'pressure' | 'temperature' | 'weight';
    value: number;
    unit: string;
  }>;
}
