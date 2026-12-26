import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { contract } from '../support/contract.js';
import { readTimeZoneDataVersion } from '../support/contract-sections.js';

// CI, the Docker image, and production run one exact Node release, because the release fixes the
// IANA time zone data and the Unicode version the contract names. A Node upgrade changes
// .node-version and every `FROM node:` line together.

const nodeVersion = readFileSync('.node-version', 'utf8').trim();

// `FROM [--flag=value ...] <image> [AS name]`, in any case and indentation.
const FROM_LINE = /^\s*FROM\s+(?:--\S+\s+)*(\S+)/i;
const nodeImages = readFileSync('Dockerfile', 'utf8')
  .split(/\r?\n/)
  .map((line) => FROM_LINE.exec(line)?.[1])
  .filter((image) => image?.startsWith('node:') === true);

interface Workflow {
  jobs: Record<string, { env?: Record<string, unknown> }>;
}

describe('the pinned Node release', () => {
  it('names one exact release in .node-version', () => {
    expect(nodeVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('builds every Node stage of the Dockerfile from the .node-version release, pinned by digest', () => {
    expect(nodeImages, 'The Dockerfile has no `FROM node:` line.').not.toHaveLength(0);
    for (const image of nodeImages) {
      expect(image).toMatch(
        new RegExp(`^node:${nodeVersion.replaceAll('.', '\\.')}-alpine@sha256:[0-9a-f]{64}$`),
      );
    }
  });
});

describe('the IANA time zone data', () => {
  // The Docker job in CI checks `process.versions.tz` in the image against EXPECTED_TZ.
  it('that CI expects is the one the contract names', () => {
    const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as Workflow;
    const expected = Object.values(workflow.jobs)
      .map((job) => job.env?.EXPECTED_TZ)
      .filter((value) => value !== undefined);
    expect(expected, 'ci.yml sets EXPECTED_TZ in no job.').not.toHaveLength(0);
    for (const value of expected) {
      expect(value).toBe(readTimeZoneDataVersion(contract.description));
    }
  });
});
