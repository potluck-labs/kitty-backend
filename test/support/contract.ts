import { Contract, escapeJsonPointer, type JsonObject } from '../../src/contract/contract.js';

export interface ContractResponse {
  status: number;
  /** Header names in lower case, as Node gives them. */
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

/** The backend's contract, plus the check on responses that only the HTTP tests need. */
export class TestContract extends Contract {
  /** Returns one message per way a Problem Details body breaks the contract's `Problem` schema. */
  checkProblem(body: unknown): string[] {
    return this.validate('/components/schemas/Problem', body).map(
      (error) => `Problem ${error.instancePath || '/'}: ${error.message ?? 'is invalid'}`,
    );
  }

  /** The contract's `info.description`, in Markdown. */
  get description(): string {
    return (this.document.info as JsonObject).description as string;
  }

  /** Returns one message per way the response breaks the contract, or an empty list. */
  checkResponse(operationId: string, response: ContractResponse): string[] {
    const responsesPointer = `${this.pointerTo(operationId)}/responses`;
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
}

export const contract = new TestContract();
