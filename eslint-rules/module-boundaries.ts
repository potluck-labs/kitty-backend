import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Rule } from 'eslint';

// ESLint loads this file with plain Node, so it imports nothing relative.

/** The backend's modules (ADR 0007). Everything else in `src` is outside the modules. */
const MODULES = ['users', 'groups', 'ledger', 'statistics', 'notifications'];
const LAYERS = ['domain', 'application', 'adapters'];

/** NestJS and the database library, Kysely and `pg`. */
const FRAMEWORK_PACKAGE = /^(@nestjs\/|kysely(\/|$)|pg(\/|$))/;

/** The folders outside the modules that are adapters: Postgres going out and HTTP coming in. */
const SHARED_ADAPTERS = ['database', 'http'];

/** A node ESLint can report on, the way `context.report` types it. */
type ReportNode = Rule.ReportDescriptor extends infer D
  ? D extends { node: infer N }
    ? N
    : never
  : never;

const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** Where a file sits in `src`, or undefined when it is outside `src`. */
interface Place {
  module: string | undefined;
  layer: string | undefined;
  isFrontDesk: boolean;
  isSharedAdapter: boolean;
}

function placeOf(file: string): Place | undefined {
  const path = relative(SRC, file);
  if (path.startsWith('..') || resolve(SRC, path) !== resolve(file)) return undefined;
  const [first = '', second, third] = path.split(sep);
  const module = MODULES.includes(first) ? first : undefined;
  const layer =
    module !== undefined && second !== undefined && LAYERS.includes(second) ? second : undefined;
  return {
    module,
    layer,
    // `front-desk.js` in an import names `front-desk.ts`.
    isFrontDesk: layer === 'application' && third?.replace(/\.[jt]s$/, '') === 'front-desk',
    isSharedAdapter: module === undefined && SHARED_ADAPTERS.includes(first),
  };
}

/**
 * The layers and module boundaries of ADR 0007:
 *
 * - A domain file imports neither NestJS, the database library, nor an adapter.
 * - A file in one module imports another module only through its front desk,
 *   `<module>/application/front-desk.ts`, and only from its own application layer.
 */
export const moduleBoundaries: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep the layers and module boundaries of ADR 0007.' },
    schema: [],
    messages: {
      domainImportsFramework:
        "A domain file is plain TypeScript, so it must not import '{{specifier}}'. NestJS and the database library belong in an adapter or the application layer (ADR 0007).",
      domainImportsAdapter:
        "A domain file must not import an adapter, such as '{{specifier}}'. Dependencies point inward (ADR 0007).",
      notThroughFrontDesk:
        "Use the {{module}} module only through its front desk, {{module}}/application/front-desk.ts, not '{{specifier}}' (ADR 0007).",
      frontDeskOutsideApplication:
        "Only the application layer may call another module's front desk, such as '{{specifier}}'. Call it from a use case (ADR 0007).",
    },
  },

  create(context) {
    const importer = placeOf(context.filename);
    if (importer?.module === undefined) return {};
    const importerDir = dirname(context.filename);

    function check(node: ReportNode, specifier: unknown): void {
      if (typeof specifier !== 'string') return;
      const data = { specifier };

      if (!specifier.startsWith('.')) {
        if (importer?.layer === 'domain' && FRAMEWORK_PACKAGE.test(specifier)) {
          context.report({ node, messageId: 'domainImportsFramework', data });
        }
        return;
      }

      const target = placeOf(resolve(importerDir, specifier));
      if (target === undefined) return;
      if (importer?.layer === 'domain' && (target.layer === 'adapters' || target.isSharedAdapter)) {
        context.report({ node, messageId: 'domainImportsAdapter', data });
      }
      if (target.module === undefined || target.module === importer?.module) return;
      if (!target.isFrontDesk) {
        context.report({
          node,
          messageId: 'notThroughFrontDesk',
          data: { ...data, module: target.module },
        });
      } else if (importer?.layer !== 'application') {
        context.report({ node, messageId: 'frontDeskOutsideApplication', data });
      }
    }

    return {
      ImportDeclaration: (node) => {
        check(node.source, node.source.value);
      },
      ExportNamedDeclaration: (node) => {
        if (node.source) check(node.source, node.source.value);
      },
      ExportAllDeclaration: (node) => {
        check(node.source, node.source.value);
      },
      ImportExpression: (node) => {
        if (node.source.type === 'Literal') check(node.source, node.source.value);
      },
    };
  },
};
