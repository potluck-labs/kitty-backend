import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// The production Compose stack (ADR 0006). The server checks in docs/deploy.md cover what only a
// real deploy shows. These checks keep the file's promises from drifting in a PR.

interface Service {
  image?: string;
  ports?: unknown;
  logging?: unknown;
  networks?: string[] | Record<string, unknown>;
  volumes?: unknown[];
  profiles?: string[];
  environment?: Record<string, string>;
}

interface ComposeFile {
  services: Record<string, Service>;
  networks?: Record<string, { external?: boolean } | null>;
}

const compose = parse(readFileSync('deploy/compose.yaml', 'utf8')) as ComposeFile;
const services = compose.services;

function service(name: string): Service {
  const found = services[name];
  if (found === undefined) throw new Error(`deploy/compose.yaml has no service ${name}`);
  return found;
}

function networksOf(service: Service): string[] {
  const networks = service.networks ?? [];
  return Array.isArray(networks) ? networks : Object.keys(networks);
}

describe('deploy/compose.yaml', () => {
  it('publishes no port, because Docker-published ports bypass ufw', () => {
    for (const [name, service] of Object.entries(services)) {
      expect(service.ports, name).toBeUndefined();
    }
  });

  it("sets no logging driver, so the server's 30-day log retention applies", () => {
    for (const [name, service] of Object.entries(services)) {
      expect(service.logging, name).toBeUndefined();
    }
  });

  it('puts the backend on the external network kitty, where the bot finds it at backend', () => {
    expect(compose.networks?.kitty).toEqual({ external: true });
    expect(networksOf(service('backend'))).toContain('kitty');
  });

  it('bind-mounts the Postgres data from the path setting, never from a named volume', () => {
    expect(service('postgres').volumes).toContainEqual({
      type: 'bind',
      source: '${KITTY_POSTGRES_DATA_DIR:?}',
      target: '/var/lib/postgresql',
    });
    expect(compose).not.toHaveProperty('volumes');
  });

  it('migrates with the backend image, only when the deploy runs migrate', () => {
    expect(service('migrate').image).toBe(service('backend').image);
    expect(service('migrate').profiles).toEqual(['migrate']);
  });
});
