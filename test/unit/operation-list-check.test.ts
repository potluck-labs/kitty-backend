import { describe, expect, it } from 'vitest';
import { checkOperationList } from '../support/operation-list.js';

describe('checkOperationList', () => {
  it('passes when every operation is either tested or on the unbuilt list', () => {
    expect(
      checkOperationList({
        contractOperations: ['getHealth', 'createUser'],
        unbuilt: ['createUser'],
        tested: ['getHealth'],
      }),
    ).toEqual([]);
  });

  it('fails for an operation with no HTTP test that is missing from the unbuilt list', () => {
    expect(
      checkOperationList({
        contractOperations: ['getHealth', 'createUser'],
        unbuilt: [],
        tested: ['getHealth'],
      }),
    ).toEqual(['createUser has no HTTP test and is not on the unbuilt list.']);
  });

  it('fails for an operation on the unbuilt list that has an HTTP test', () => {
    expect(
      checkOperationList({
        contractOperations: ['getHealth', 'createUser'],
        unbuilt: ['getHealth', 'createUser'],
        tested: ['getHealth'],
      }),
    ).toEqual(['getHealth has an HTTP test, so take it off the unbuilt list.']);
  });

  it('fails for a name on the unbuilt list or a test file that is not an operation in the contract', () => {
    expect(
      checkOperationList({
        contractOperations: ['getHealth'],
        unbuilt: ['removedOperation'],
        tested: ['getHealth', 'getHelth'],
      }),
    ).toEqual([
      'removedOperation is on the unbuilt list but is not an operation in the contract.',
      'getHelth has an HTTP test file but is not an operation in the contract.',
    ]);
  });
});
