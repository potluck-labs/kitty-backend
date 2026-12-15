import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UNBUILT_OPERATIONS } from '../../src/contract/unbuilt-operations.js';
import { OPERATION_TESTS_DIR } from '../support/api.js';
import { contract } from '../support/contract.js';
import { checkOperationList } from '../support/operation-list.js';

describe('the unbuilt operation list', () => {
  it('names exactly the contract operations that have no HTTP test', () => {
    const tested = readdirSync(OPERATION_TESTS_DIR)
      .filter((file) => file.endsWith('.test.ts'))
      .map((file) => file.slice(0, -'.test.ts'.length));

    expect(
      checkOperationList({
        contractOperations: contract.operations.map((operation) => operation.operationId),
        unbuilt: UNBUILT_OPERATIONS,
        tested,
      }),
    ).toEqual([]);
  });
});
