import { readFileSync } from 'node:fs';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { parse } from 'yaml';
import { CONTRACT_PATH, readApiVersion } from './api-version.js';

// ajv-formats is CommonJS, so its default export arrives wrapped.
const addFormats = addFormatsModule as unknown as typeof addFormatsModule.default;

const SCHEMA_ID = 'channel-api.yaml';
/** The format `uuid` without the `urn:uuid:` that ajv-formats allows, which Postgres can't read. */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

export type HttpMethod = (typeof METHODS)[number];

export interface Operation {
  operationId: string;
  method: HttpMethod;
  /** The path as the contract writes it, such as `/v1/chats/{chat_id}`. */
  path: string;
  /** False only for an operation whose `security` is empty, such as `GET /health`. */
  needsApiKey: boolean;
  /**
   * Whether the operation lists `400 invalid_request`. One that doesn't, such as `GET /health`,
   * has no way to refuse a request that breaks the contract, so its requests aren't checked.
   */
  checksRequests: boolean;
  /** Whether the operation lists the `Idempotency-Key` header, so its retries are replayed. */
  takesIdempotencyKey: boolean;
  /** Whether the operation lists the `Kitty-Actor` header, so it acts for a person. */
  takesActor: boolean;
}

/** A JSON object from the contract, such as a Response Object or a Schema. */
export type JsonObject = Record<string, unknown>;

/** The parts of an HTTP request the contract describes. */
export interface ContractRequest {
  /** Path parameters by name, as the route writes them, such as `chat_id`. */
  params: Readonly<Record<string, string>>;
  query: Readonly<Record<string, unknown>>;
  /** Header names in lower case, as Node gives them. */
  headers: Readonly<Record<string, string | string[] | undefined>>;
  hasBody: boolean;
  /** The media type of the body without parameters, such as `application/json`. */
  mediaType: string | undefined;
  /** The parsed body. */
  body: unknown;
}

/** The parts of a request that the contract lists as parameters. */
export type RequestParameters = Pick<ContractRequest, 'params' | 'query' | 'headers'>;

interface Parameter {
  name: string;
  in: 'path' | 'query' | 'header' | 'cookie';
  required: boolean;
  schemaPointer: string;
}

/** The injection token for the backend's one `Contract`. */
export const CONTRACT = Symbol('Contract');

/**
 * The backend's copy of `contracts/channel-api.yaml` (ADR 0005), read once at startup. The
 * HTTP edge checks each request against it.
 */
export class Contract {
  readonly version: string;
  readonly operations: readonly Operation[];
  protected readonly document: JsonObject;
  private readonly pointers = new Map<string, string>();
  private readonly ajv: Ajv2020;
  private readonly coercingAjv: Ajv2020;

  constructor(path: string = CONTRACT_PATH) {
    this.version = readApiVersion(path);
    this.document = parse(readFileSync(path, 'utf8')) as JsonObject;

    const operations: Operation[] = [];
    for (const [route, pathItem] of Object.entries(this.document.paths as JsonObject)) {
      for (const method of METHODS) {
        const operation = (pathItem as JsonObject)[method] as JsonObject | undefined;
        if (operation === undefined) continue;
        const operationId = operation.operationId as string;
        const security = operation.security ?? this.document.security;
        const pointer = `/paths/${escapeJsonPointer(route)}/${method}`;
        this.pointers.set(operationId, pointer);
        operations.push({
          operationId,
          method,
          path: route,
          needsApiKey: needsKey(security),
          checksRequests: '400' in (operation.responses as JsonObject),
          takesIdempotencyKey: this.takesHeader(pointer, 'idempotency-key'),
          takesActor: this.takesHeader(pointer, 'kitty-actor'),
        });
      }
    }
    this.operations = operations;

    this.ajv = createAjv(this.document, { coerceTypes: false });
    // Path, query, and header values are strings, so they are checked as what they spell.
    this.coercingAjv = createAjv(this.document, { coerceTypes: true });
  }

  operation(operationId: string): Operation {
    const operation = this.operations.find((candidate) => candidate.operationId === operationId);
    if (operation === undefined) {
      throw new Error(`The contract has no operation ${operationId}.`);
    }
    return operation;
  }

  /**
   * The operation a route serves, from its method and its path as Express writes it, such as
   * `/v1/chats/:chat_id`. A `HEAD` request is served by the `GET` route.
   */
  operationAt(method: string, routePath: string): Operation | undefined {
    const wanted = contractMethod(method);
    const path = routePath.replace(/:(\w+)/g, '{$1}');
    return this.operations.find(
      (operation) => operation.method === wanted && operation.path === path,
    );
  }

  /**
   * The operation a request URL path would reach, such as `/v1/chats/-100123` for
   * `/v1/chats/{chat_id}`, before any routing. A `HEAD` request counts as a `GET`.
   */
  operationForUrl(method: string, urlPath: string): Operation | undefined {
    const wanted = contractMethod(method);
    return this.operations.find(
      (operation) => operation.method === wanted && pathPattern(operation.path).test(urlPath),
    );
  }

  /**
   * Returns one message per way the request breaks the contract, or an empty list. A message
   * names the part of the request with the contract's own names, never with a value. Headers the contract doesn't name are
   * allowed, because proxies and clients add their own, but a query parameter it doesn't name
   * is refused.
   */
  checkRequest(operationId: string, request: ContractRequest): string[] {
    return [
      ...this.checkParameters(operationId, request),
      ...this.checkRequestBody(this.pointerTo(operationId), request),
    ];
  }

  /** Like `checkRequest`, but only the path, query, and header parameters, not the body. */
  checkParameters(operationId: string, request: RequestParameters): string[] {
    const operationPointer = this.pointerTo(operationId);
    const pathItemPointer = operationPointer.slice(0, operationPointer.lastIndexOf('/'));
    const parameters = [
      ...this.parametersAt(pathItemPointer),
      ...this.parametersAt(operationPointer),
    ];
    const problems: string[] = [];

    const queryNames = new Set(parameters.filter((p) => p.in === 'query').map((p) => p.name));
    // The name is the caller's, so the message leaves it out.
    if (Object.keys(request.query).some((name) => !queryNames.has(name))) {
      problems.push('The request has a query parameter the contract does not list.');
    }

    for (const parameter of parameters) {
      const label = `The ${parameter.in} parameter ${parameter.name}`;
      const value = parameterValue(request, parameter);
      if (value === undefined) {
        if (parameter.required) problems.push(`${label} is missing.`);
      } else if (Array.isArray(value)) {
        problems.push(`${label} is given more than once.`);
      } else {
        for (const error of this.validate(parameter.schemaPointer, value, { coerce: true })) {
          problems.push(`${label} ${error.message ?? 'is invalid'}.`);
        }
      }
    }
    return problems;
  }

  private checkRequestBody(operationPointer: string, request: ContractRequest): string[] {
    if (this.objectAt(operationPointer).requestBody === undefined) {
      return request.hasBody ? ['The operation takes no body.'] : [];
    }
    const [bodyPointer, requestBody] = this.resolve(`${operationPointer}/requestBody`);
    if (!request.hasBody) {
      return requestBody.required === true ? ['The body is missing.'] : [];
    }
    const mediaTypes = Object.keys(requestBody.content as JsonObject);
    if (request.mediaType === undefined || !mediaTypes.includes(request.mediaType)) {
      return [`The body must be ${mediaTypes.join(' or ')}.`];
    }
    return this.validate(
      `${bodyPointer}/content/${escapeJsonPointer(request.mediaType)}/schema`,
      request.body,
    ).map((error) => `The body ${error.instancePath || '/'} ${error.message ?? 'is invalid'}.`);
  }

  /** Whether the operation at this pointer lists the header, named in lower case. */
  private takesHeader(pointer: string, name: string): boolean {
    return this.parametersAt(pointer).some(
      (parameter) => parameter.in === 'header' && parameter.name.toLowerCase() === name,
    );
  }

  /** The Parameter Objects listed at a Path Item or an Operation, with their `$ref`s resolved. */
  private parametersAt(pointer: string): Parameter[] {
    const listed = this.objectAt(pointer).parameters;
    if (!Array.isArray(listed)) return [];
    return listed.map((_parameter, index) => {
      const [parameterPointer, parameter] = this.resolve(`${pointer}/parameters/${index}`);
      return {
        name: parameter.name as string,
        in: parameter.in as Parameter['in'],
        required: parameter.required === true,
        schemaPointer: `${parameterPointer}/schema`,
      };
    });
  }

  /** The JSON pointer to an operation in the contract, such as `/paths/~1health/get`. */
  protected pointerTo(operationId: string): string {
    this.operation(operationId);
    return this.pointers.get(operationId) ?? '';
  }

  /** Follows local `$ref`s from a JSON pointer to the object they end at. */
  protected resolve(pointer: string): [string, JsonObject] {
    let current = pointer;
    for (;;) {
      const value = this.objectAt(current);
      const ref = value.$ref;
      if (typeof ref !== 'string') return [current, value];
      if (!ref.startsWith('#/')) throw new Error(`Only local $refs are supported, not ${ref}.`);
      current = ref.slice(1);
    }
  }

  protected objectAt(pointer: string): JsonObject {
    let value: unknown = this.document;
    for (const part of pointer.split('/').slice(1)) {
      value = (value as JsonObject)[unescapeJsonPointer(part)];
      if (value === undefined) throw new Error(`The contract has nothing at ${pointer}.`);
    }
    return value as JsonObject;
  }

  /**
   * Checks a value against the schema at a JSON pointer, and returns what is wrong with it.
   * With `coerce`, a string that reads as the schema's type passes, as a query parameter must.
   */
  protected validate(
    pointer: string,
    value: unknown,
    { coerce = false }: { coerce?: boolean } = {},
  ): ErrorObject[] {
    const fragment = pointer.split('/').map(encodeURIComponent).join('/');
    const ajv = coerce ? this.coercingAjv : this.ajv;
    const validate = ajv.getSchema(`${SCHEMA_ID}#${fragment}`);
    if (validate === undefined) throw new Error(`The contract has no schema at ${pointer}.`);
    return validate(value) ? [] : (validate.errors ?? []);
  }
}

/**
 * OpenAPI 3.1 schemas are JSON Schema 2020-12. The whole file goes in as one schema, so every
 * `$ref` in it resolves, and keywords that are OpenAPI's own, such as `discriminator`, are
 * ignored.
 */
function createAjv(document: JsonObject, { coerceTypes }: { coerceTypes: boolean }): Ajv2020 {
  const ajv = new Ajv2020({ strict: false, allErrors: true, coerceTypes });
  addFormats(ajv);
  ajv.addFormat('uuid', UUID);
  ajv.addSchema({ ...document, $id: SCHEMA_ID });
  return ajv;
}

function contractMethod(method: string): string {
  const lower = method.toLowerCase();
  return lower === 'head' ? 'get' : lower;
}

/** A path such as `/v1/chats/{chat_id}` as a pattern, where each parameter is one segment. */
function pathPattern(path: string): RegExp {
  const segments = path.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${segments.join('[^/]+')}$`);
}

function parameterValue(request: RequestParameters, parameter: Parameter): unknown {
  switch (parameter.in) {
    case 'path':
      return request.params[parameter.name];
    case 'query':
      return request.query[parameter.name];
    case 'header':
      return request.headers[parameter.name.toLowerCase()];
    case 'cookie':
      return undefined;
  }
}

/** An empty `security` list, or one with an empty requirement, lets a request in with no key. */
function needsKey(security: unknown): boolean {
  if (!Array.isArray(security)) return false;
  return (
    security.length > 0 &&
    security.every((requirement) => Object.keys(requirement as JsonObject).length > 0)
  );
}

export function escapeJsonPointer(part: string): string {
  return part.replaceAll('~', '~0').replaceAll('/', '~1');
}

function unescapeJsonPointer(part: string): string {
  return part.replaceAll('~1', '/').replaceAll('~0', '~');
}
