/**
 * Connector credentials are encrypted at rest and write-only (SPEC MTR-7): staff can replace
 * them but never read them back. Each ciphertext is bound to its connector ("connector:<id>"),
 * so copying it to another row does not decrypt.
 */
import type { Connector } from '@fb/db';
import type { ConnectorContext } from '@fb/platforms';
import { decryptJson, encryptJson, type Keyring } from '@fb/shared/secret-box';

const context = (connectorId: string) => `connector:${connectorId}`;

export function encryptCredentials(
  connectorId: string,
  credentials: Record<string, string>,
  keyring?: Keyring,
): string {
  return encryptJson(credentials, context(connectorId), keyring);
}

export function decryptCredentials(
  connector: Pick<Connector, 'id' | 'credentialsEncrypted'>,
  keyring?: Keyring,
): Record<string, string> {
  if (!connector.credentialsEncrypted) return {};
  return decryptJson<Record<string, string>>(connector.credentialsEncrypted, context(connector.id), keyring);
}

/** Which credentials are set, without their values (for the admin). */
export function credentialNames(
  connector: Pick<Connector, 'id' | 'credentialsEncrypted'>,
  keyring?: Keyring,
): string[] {
  return Object.entries(decryptCredentials(connector, keyring))
    .filter(([, v]) => !!v)
    .map(([k]) => k)
    .sort();
}

export function connectorContext(
  connector: Pick<Connector, 'id' | 'environment' | 'baseUrl' | 'credentialsEncrypted' | 'settings'>,
  opts: { fetch?: typeof fetch; keyring?: Keyring } = {},
): ConnectorContext {
  return {
    connectorId: connector.id,
    environment: connector.environment,
    baseUrl: connector.baseUrl,
    credentials: decryptCredentials(connector, opts.keyring),
    settings: connector.settings,
    fetch: opts.fetch,
  };
}
