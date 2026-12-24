import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// CI, the Docker image, and production run one exact Node release, because the release fixes the
// IANA time zone data and the Unicode version the contract names. A Node upgrade changes
// .node-version and every `FROM node:` line together.

const nodeVersion = readFileSync('.node-version', 'utf8').trim();
const nodeFromLines = readFileSync('Dockerfile', 'utf8')
  .split(/\r?\n/)
  .filter((line) => line.startsWith('FROM node:'));

describe('the pinned Node release', () => {
  it('names one exact release in .node-version', () => {
    expect(nodeVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('builds every Node stage of the Dockerfile from the .node-version release, pinned by digest', () => {
    expect(nodeFromLines.length).toBeGreaterThan(0);
    for (const line of nodeFromLines) {
      expect(line).toMatch(
        new RegExp(
          `^FROM node:${nodeVersion.replaceAll('.', '\\.')}-alpine@sha256:[0-9a-f]{64}( |$)`,
        ),
      );
    }
  });
});
