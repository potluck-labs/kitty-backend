import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrivacyNotice } from '../domain/privacy-notice.js';

/**
 * The privacy notice versions, one Markdown file each, such as `v1.md`. They are word-for-word
 * copies from `kitty`, and they ship in the image.
 */
export const PRIVACY_NOTICES_DIR = fileURLToPath(
  new URL('../../../privacy-notices/', import.meta.url),
);

const FILE_NAME = /^v([1-9]\d*)\.md$/;

/** Reads every notice version from its folder. A file with any other name is a mistake. */
export function readPrivacyNotices(dir: string = PRIVACY_NOTICES_DIR): PrivacyNotice[] {
  return readdirSync(dir).map((name) => {
    const version = FILE_NAME.exec(name)?.[1];
    if (version === undefined) {
      throw new Error(`${join(dir, name)} is not named like v1.md.`);
    }
    return { version: Number(version), markdown: readFileSync(join(dir, name), 'utf8') };
  });
}
