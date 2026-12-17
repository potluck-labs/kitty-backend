import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Rule } from 'eslint';

// ESLint loads this file with plain Node, so it imports nothing relative.

/** The backend's modules (ADR 0007). Everything else in `src` is outside the modules. */
const MODULES = ['users', 'groups', 'ledger', 'statistics', 'notifications'];
const LAYERS = ['domain', 'application', 'adapters'];

/** NestJS and the database library, Kysely and `pg`. */
const FRAMEWORK_PACKAGE = /^(@nestjs\/|kysely(\/|$)|pg(\/|$))/;

/** A node ESLint can report on, the way `context.report` types it. */
type ReportNode = Rule.ReportDescriptor extends infer D
  ? D extends { node: infer N }
    ? N
    : never
  : never;

const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** Where a file sits in `src`, or undefined when it is outside `src`. */
interface Place {
  /** Undefined outside the modules: the app's wiring, the HTTP edge, and the shared folder. */
  module: string | undefined;
  layer: string | undefined;
  /** `<module>/application/front-desk.ts`, through which other modules call a module. */
  isFrontDesk: boolean;
  /** `<module>/<module>.module.ts`, which the app's wiring imports. */
  isNestModule: boolean;
  isShared: boolean;
}

function placeOf(file: string): Place | undefined {
  const path = relative(SRC, file);
  if (path.startsWith('..') || resolve(SRC, path) !== resolve(file)) return undefined;
  const [first = '', second, third] = path.split(sep);
  const module = MODULES.includes(first) ? first : undefined;
  const layer =
    module !== undefined && second !== undefined && LAYERS.includes(second) ? second : undefined;
  // An import names `front-desk.js` for the file `front-desk.ts`.
  const name = (part: string | undefined): string | undefined => part?.replace(/.[jt]s$/, '');
  return {
    module,
    layer,
    isFrontDesk: layer === 'application' && name(third) === 'front-desk',
    isNestModule:
      module !== undefined && third === undefined && name(second) === `${module}.module`,
    isShared: first === 'shared',
  };
}

/**
 * The layers and module boundaries of ADR 0007:
 *
 * - A domain file imports neither NestJS nor the database library, and of the backend's own
 *   files only its own module's domain and the shared folder. So no adapter, no application
 *   layer, and nothing from the HTTP edge.
 * - A file in one module imports another module only through its front desk,
 *   `<module>/application/front-desk.ts`, and only from its own application layer.
 * - A file outside the modules imports a module only through its front desk or, to wire it
 *   into the app, its Nest module.
 */
export const moduleBoundaries: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep the layers and module boundaries of ADR 0007.' },
    schema: [],
    messages: {
      domainImportsFramework:
        "A domain file is plain TypeScript, so it must not import '{{specifier}}'. NestJS and the database library belong in an adapter or the application layer (ADR 0007).",
      domainImportsOutward:
        "A domain file may import only its own module's domain and src/shared, not '{{specifier}}'. Dependencies point inward, so adapters, use cases, and the HTTP edge stay out (ADR 0007).",
      notThroughFrontDesk:
        "Use the {{module}} module only through its front desk, {{module}}/application/front-desk.ts, not '{{specifier}}' (ADR 0007).",
      frontDeskOutsideApplication:
        "Only the application layer may call another module's front desk, such as '{{specifier}}'. Call it from a use case (ADR 0007).",
    },
  },

  create(context) {
    const importer = placeOf(context.filename);
    if (importer === undefined) return {};
    const importerDir = dirname(context.filename);
    const isDomain = importer.layer === 'domain';

    function check(node: ReportNode, specifier: unknown): void {
      if (typeof specifier !== 'string' || importer === undefined) return;
      const data = { specifier };

      if (!specifier.startsWith('.')) {
        if (isDomain && FRAMEWORK_PACKAGE.test(specifier)) {
          context.report({ node, messageId: 'domainImportsFramework', data });
        }
        return;
      }

      const target = placeOf(resolve(importerDir, specifier));
      if (target === undefined) return;

      if (target.module === undefined || target.module === importer.module) {
        const ownDomain = target.module === importer.module && target.layer === 'domain';
        if (isDomain && !ownDomain && !target.isShared) {
          context.report({ node, messageId: 'domainImportsOutward', data });
        }
        return;
      }

      // The import crosses into another module.
      const viaWiring = importer.module === undefined && target.isNestModule;
      if (!target.isFrontDesk && !viaWiring) {
        context.report({
          node,
          messageId: 'notThroughFrontDesk',
          data: { ...data, module: target.module },
        });
      } else if (
        target.isFrontDesk &&
        importer.module !== undefined &&
        importer.layer !== 'application'
      ) {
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
