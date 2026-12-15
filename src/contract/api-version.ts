import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

/** The backend's copy of the channel API contract (ADR 0005). It ships in the image. */
export const CONTRACT_PATH = fileURLToPath(
  new URL('../../contracts/channel-api.yaml', import.meta.url),
);

const SEMANTIC_VERSION = /^\d+\.\d+\.\d+$/;

/** The contract's `info.version`, which the backend sends as `Kitty-API-Version`. */
export function readApiVersion(path: string = CONTRACT_PATH): string {
  const contract: unknown = parse(readFileSync(path, 'utf8'));
  const version = isRecord(contract) && isRecord(contract.info) ? contract.info.version : undefined;
  if (typeof version !== 'string' || !SEMANTIC_VERSION.test(version)) {
    throw new Error(`${path} has no semantic version in info.version.`);
  }
  return version;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
