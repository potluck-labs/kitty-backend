import { describe, expect, it } from 'vitest';
import { contract } from '../support/contract.js';

const version = { 'kitty-api-version': '1.2.0' };
const problemJson = { ...version, 'content-type': 'application/problem+json; charset=utf-8' };

const ID = '01941f29-7c00-7aaa-8bbb-cccccccccccc';

describe('contract.checkRequest', () => {
  /** The messages about a `PATCH` of the Account with this id, sent with a good body. */
  function checkPath(accountId: string) {
    return contract.checkRequest(
      'updateAccount',
      request({ account_id: accountId }, { name: 'Bank' }),
    );
  }

  /** The messages about choosing the Account with this id as the Default Account. */
  function checkBody(accountId: string) {
    return contract.checkRequest('setDefaultAccount', request({}, { account_id: accountId }));
  }

  function request(params: Record<string, string>, body: unknown) {
    return {
      params,
      query: {},
      headers: { 'kitty-actor': '1001', 'idempotency-key': ID },
      hasBody: true,
      mediaType: 'application/json',
      body,
    };
  }

  it('accepts a plain UUID as an id in the path and in the body', () => {
    expect(checkPath(ID)).toEqual([]);
    expect(checkBody(ID)).toEqual([]);
  });

  // ajv-formats allows it as the format `uuid`, but Postgres can't read it.
  it('refuses an id written as a URN in the path and in the body', () => {
    const urn = `urn:uuid:${ID}`;

    expect(checkPath(urn)).toEqual(['The path parameter account_id must match format "uuid".']);
    expect(checkBody(urn)).toEqual(['The body /account_id must match format "uuid".']);
  });
});

describe('contract.checkResponse', () => {
  it('accepts a response that matches the contract', () => {
    expect(
      contract.checkResponse('getHealth', { status: 200, headers: version, text: '' }),
    ).toEqual([]);
  });

  it('refuses a status the operation does not list', () => {
    expect(
      contract.checkResponse('getHealth', { status: 500, headers: version, text: '' }),
    ).toEqual(['getHealth has no 500 response in the contract.']);
  });

  it('refuses a response without a required header', () => {
    expect(contract.checkResponse('getHealth', { status: 200, headers: {}, text: '' })).toEqual([
      'getHealth 200 is missing the Kitty-API-Version header.',
    ]);
  });

  it('refuses a header value that breaks its schema', () => {
    expect(
      contract.checkResponse('getHealth', {
        status: 200,
        headers: { 'kitty-api-version': 'v1' },
        text: '',
      }),
    ).toEqual([
      'getHealth 200 header Kitty-API-Version: must match pattern "^\\d+\\.\\d+\\.\\d+$"',
    ]);
  });

  it('refuses a body where the contract says the body is empty', () => {
    expect(
      contract.checkResponse('getHealth', { status: 503, headers: version, text: 'down' }),
    ).toEqual(['getHealth 503 must have an empty body.']);
  });

  it('accepts a body that matches a schema reached through $refs', () => {
    expect(
      contract.checkResponse('createUser', {
        status: 400,
        headers: problemJson,
        text: JSON.stringify({ status: 400, code: 'invalid_request' }),
      }),
    ).toEqual([]);
  });

  it('refuses a body that breaks the schema', () => {
    expect(
      contract.checkResponse('createUser', {
        status: 400,
        headers: problemJson,
        text: JSON.stringify({ status: 400, code: 'something_else' }),
      }),
    ).toEqual(['createUser 400 body /code: must be equal to constant']);
  });

  it('refuses a media type the response does not list', () => {
    expect(
      contract.checkResponse('createUser', {
        status: 400,
        headers: { ...version, 'content-type': 'application/json' },
        text: JSON.stringify({ status: 400, code: 'invalid_request' }),
      }),
    ).toEqual([
      'createUser 400 has media type application/json, but the contract lists application/problem+json.',
    ]);
  });
});
