export interface OperationListInput {
  /** Every `operationId` in `contracts/channel-api.yaml`. */
  contractOperations: readonly string[];
  /** The backend's list of operations that are not built yet. */
  unbuilt: readonly string[];
  /** The operations that have an HTTP test file. */
  tested: readonly string[];
}

/** Returns one message per problem, or an empty list when the list matches the tests. */
export function checkOperationList({
  contractOperations,
  unbuilt,
  tested,
}: OperationListInput): string[] {
  const unbuiltSet = new Set(unbuilt);
  const testedSet = new Set(tested);
  const problems: string[] = [];

  for (const operation of contractOperations) {
    const isUnbuilt = unbuiltSet.has(operation);
    const isTested = testedSet.has(operation);
    if (!isUnbuilt && !isTested) {
      problems.push(`${operation} has no HTTP test and is not on the unbuilt list.`);
    }
    if (isUnbuilt && isTested) {
      problems.push(`${operation} has an HTTP test, so take it off the unbuilt list.`);
    }
  }

  const contractSet = new Set(contractOperations);
  for (const operation of unbuilt) {
    if (!contractSet.has(operation)) {
      problems.push(`${operation} is on the unbuilt list but is not an operation in the contract.`);
    }
  }
  for (const operation of tested) {
    if (!contractSet.has(operation)) {
      problems.push(`${operation} has an HTTP test file but is not an operation in the contract.`);
    }
  }

  return problems;
}
