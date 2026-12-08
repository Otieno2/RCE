import * as FileSystem from 'expo-file-system';

export type SessionConfig = {
  baseUrl: string;
  userId: string;
  orgId: string;
  role: string;
  deviceId: string;
};

const SESSION_FILE = `${FileSystem.documentDirectory}session.json`;

export const DEFAULT_SESSION: SessionConfig = {
  baseUrl: 'http://localhost:3000',
  userId: '01940000-0000-7000-8000-00000000a001',
  orgId: '01940000-0000-7000-8000-00000000b001',
  role: 'owner_admin',
  deviceId: 'field-device-01',
};

export async function loadSession(): Promise<SessionConfig> {
  try {
    const info = await FileSystem.getInfoAsync(SESSION_FILE);
    if (info.exists) {
      const text = await FileSystem.readAsStringAsync(SESSION_FILE);
      return { ...DEFAULT_SESSION, ...(JSON.parse(text) as Partial<SessionConfig>) };
    }
  } catch {
    // Corrupt or missing session file: fall back to defaults.
  }
  return DEFAULT_SESSION;
}

export async function saveSession(config: SessionConfig): Promise<void> {
  await FileSystem.writeAsStringAsync(SESSION_FILE, JSON.stringify(config, null, 2));
}

/**
 * Dev-token auth for local development (`Bearer dev:<userId>:<orgId>:<role>`).
 * Production devices authenticate via OIDC (server.ts rejects dev tokens when
 * an OIDC issuer is configured); the wire shape is the same.
 */
export function bearerToken(config: SessionConfig): string {
  return `dev:${config.userId}:${config.orgId}:${config.role}`;
}
