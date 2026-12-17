import type { Server } from 'node:http';
import { basename, dirname, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request, { type Response } from 'supertest';
import { expect } from 'vitest';
import { contract } from './contract.js';

/** The folder of HTTP tests, one file per operation, named after its `operationId`. */
export const OPERATION_TESTS_DIR = resolve(import.meta.dirname, '../http/operations');

/** The operation an HTTP test file is for: `getHealth.test.ts` tests `getHealth`. */
export function operationOfTestFile(path: string): string {
  return basename(path, '.test.ts');
}

export interface OperationRequest {
  params?: Record<string, string>;
  headers?: Record<string, string>;
  body?: string | object;
}

/**
 * Sends one request for a contract operation and fails unless the response matches
 * `contracts/channel-api.yaml`: status, headers, and body. HTTP tests make requests only
 * through this function.
 */
export async function callOperation(
  app: INestApplication<Server>,
  operationId: string,
  { params = {}, headers = {}, body }: OperationRequest = {},
): Promise<Response> {
  assertCalledFromItsOwnTestFile(operationId);
  const operation = contract.operation(operationId);
  const path = operation.path.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`${operationId} needs the path parameter ${name}.`);
    return encodeURIComponent(value);
  });

  let pending = request(app.getHttpServer())[operation.method](path).set(headers);
  if (body !== undefined) pending = pending.send(body);
  const response = await pending;

  const problems = contract.checkResponse(operationId, {
    status: response.status,
    headers: response.headers,
    text: response.text,
  });
  if (response.headers['kitty-api-version'] !== contract.version) {
    problems.push(`Kitty-API-Version is not the contract's info.version ${contract.version}.`);
  }
  if (problems.length > 0) {
    throw new Error(
      `${operation.method.toUpperCase()} ${path} broke the contract:\n- ${problems.join('\n- ')}`,
    );
  }
  return response;
}

/**
 * The operation list check counts an operation as tested when a file in OPERATION_TESTS_DIR
 * is named after it, so a file there may call only its own operation.
 */
function assertCalledFromItsOwnTestFile(operationId: string): void {
  const testPath = expect.getState().testPath;
  if (testPath === undefined || resolve(dirname(testPath)) !== OPERATION_TESTS_DIR) return;
  const fileOperation = operationOfTestFile(testPath);
  if (fileOperation !== operationId) {
    throw new Error(`${fileOperation}.test.ts may only call ${fileOperation}, not ${operationId}.`);
  }
}
