import { readFileSync } from 'node:fs';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { parse } from 'yaml';
import { CONTRACT_PATH, readApiVersion } from '../../src/contract/api-version.js';

// ajv-formats is CommonJS, so its default export arrives wrapped.
const addFormats = addFormatsModule as unknown as typeof addFormatsModule.default;

const SCHEMA_ID = 'channel-api.yaml';
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

export type HttpMethod = (typeof METHODS)[number];

export interface Operation {
  operationId: string;
  method: HttpMethod;
  /** The path as the contract writes it, such as `/v1/chats/{chat_id}`. */
  path: string;
}

export interface ContractResponse {
  status: number;
  /** Header names in lower case, as Node gives them. */
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

/** A JSON object from the contract, such as a Response Object or a Schema. */
type JsonObject = Record<string, unknown>;

/** `contracts/channel-api.yaml`, read the way the HTTP tests need it. */
export class Contract {
  readonly version: string;
  readonly operations: readonly Operation[];
  private readonly document: JsonObject;
  private readonly ajv: Ajv2020;
  private readonly pointers = new Map<string, string>();

  constructor(path: string) {
    this.version = readApiVersion(path);
    this.document = parse(readFileSync(path, 'utf8')) as JsonObject;

    const operations: Operation[] = [];
    for (const [route, pathItem] of Object.entries(this.document.paths as JsonObject)) {
      for (const method of METHODS) {
        const operation = (pathItem as JsonObject)[method] as JsonObject | undefined;
        if (operation === undefined) continue;
        const operationId = operation.operationId as string;
        operations.push({ operationId, method, path: route });
        this.pointers.set(operationId, `/paths/${escapeJsonPointer(route)}/${method}`);
      }
    }
    this.operations = operations;

    // OpenAPI 3.1 schemas are JSON Schema 2020-12. The whole file goes in as one schema, so
    // every `$ref` in it resolves, and keywords that are OpenAPI's own, such as
    // `discriminator`, are ignored.
    this.ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(this.ajv);
    this.ajv.addSchema({ ...this.document, $id: SCHEMA_ID });
  }

  operation(operationId: string): Operation {
    const operation = this.operations.find((candidate) => candidate.operationId === operationId);
    if (operation === undefined) {
      throw new Error(`The contract has no operation ${operationId}.`);
    }
    return operation;
  }

  /** Returns one message per way the response breaks the contract, or an empty list. */
  checkResponse(operationId: string, response: ContractResponse): string[] {
    this.operation(operationId);
    const responsesPointer = `${this.pointers.get(operationId) ?? ''}/responses`;
    const responses = this.objectAt(responsesPointer);
    const status = String(response.status);
    const key = [status, `${status.charAt(0)}XX`, 'default'].find((name) => name in responses);
    if (key === undefined) {
      return [`${operationId} has no ${status} response in the contract.`];
    }

    const label = `${operationId} ${status}`;
    const [responsePointer, responseObject] = this.resolve(`${responsesPointer}/${key}`);
    const problems: string[] = [];

    for (const name of Object.keys((responseObject.headers as JsonObject | undefined) ?? {})) {
      const [headerPointer, header] = this.resolve(
        `${responsePointer}/headers/${escapeJsonPointer(name)}`,
      );
      const value = response.headers[name.toLowerCase()];
      if (value === undefined) {
        if (header.required === true) problems.push(`${label} is missing the ${name} header.`);
        continue;
      }
      if (header.schema !== undefined) {
        const text = Array.isArray(value) ? value.join(', ') : value;
        for (const error of this.validate(`${headerPointer}/schema`, text)) {
          problems.push(`${label} header ${name}: ${error.message ?? 'is invalid'}`);
        }
      }
    }

    const content = responseObject.content as JsonObject | undefined;
    if (content === undefined) {
      if (response.text !== '') problems.push(`${label} must have an empty body.`);
      return problems;
    }

    const contentType = response.headers['content-type'];
    const mediaType = (typeof contentType === 'string' ? contentType : '').split(';')[0]?.trim();
    if (mediaType === undefined || !(mediaType in content)) {
      problems.push(
        `${label} has media type ${mediaType || 'none'}, but the contract lists ${Object.keys(content).join(', ')}.`,
      );
      return problems;
    }

    let body: unknown;
    try {
      body = JSON.parse(response.text);
    } catch {
      problems.push(`${label} body is not JSON.`);
      return problems;
    }
    for (const error of this.validate(
      `${responsePointer}/content/${escapeJsonPointer(mediaType)}/schema`,
      body,
    )) {
      problems.push(`${label} body ${error.instancePath || '/'}: ${error.message ?? 'is invalid'}`);
    }
    return problems;
  }

  /** Follows local `$ref`s from a JSON pointer to the object they end at. */
  private resolve(pointer: string): [string, JsonObject] {
    let current = pointer;
    for (;;) {
      const value = this.objectAt(current);
      const ref = value.$ref;
      if (typeof ref !== 'string') return [current, value];
      if (!ref.startsWith('#/')) throw new Error(`Only local $refs are supported, not ${ref}.`);
      current = ref.slice(1);
    }
  }

  private objectAt(pointer: string): JsonObject {
    let value: unknown = this.document;
    for (const part of pointer.split('/').slice(1)) {
      value = (value as JsonObject)[unescapeJsonPointer(part)];
      if (value === undefined) throw new Error(`The contract has nothing at ${pointer}.`);
    }
    return value as JsonObject;
  }

  private validate(pointer: string, value: unknown): ErrorObject[] {
    const fragment = pointer.split('/').map(encodeURIComponent).join('/');
    const validate = this.ajv.getSchema(`${SCHEMA_ID}#${fragment}`);
    if (validate === undefined) throw new Error(`The contract has no schema at ${pointer}.`);
    return validate(value) ? [] : (validate.errors ?? []);
  }
}

function escapeJsonPointer(part: string): string {
  return part.replaceAll('~', '~0').replaceAll('/', '~1');
}

function unescapeJsonPointer(part: string): string {
  return part.replaceAll('~1', '/').replaceAll('~0', '~');
}

export const contract = new Contract(CONTRACT_PATH);
