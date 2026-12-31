// Loaded via `mocha --file` by `npm run test:unit:parity`. Every read formatted
// through Schema#formatItemForRetrieval is also formatted by the interpreted
// formatter and by both tiers of the compiled formatter (the generic function
// and the function specialized to the item's key layout), and the test fails
// if any of them differ in value, key order or thrown error. Entities without
// `compile: true` get shadow compiled formatters so the whole suite is covered.
// The two compile specs are skipped: they compare the paths themselves and
// count how often accessor properties of an item are read, which formatting an
// item several times would change. The skip flag is set per test, so reads in
// before/after hooks inherit the previous test's flag.

import { isDeepStrictEqual } from "util";
import { expect } from "chai";
import {
  DataOptions,
  ElectroError,
  Entity,
  Schema,
  isObject,
  messageOf,
  type AttributeFilter,
  type CompiledFormatter,
  type FormatModule,
  type InternalEntity,
  type InternalSchema,
  type Item,
  type ModelDefinition,
  type RetrievalOptions,
} from "./compile-types";

const format: FormatModule = require("../../src/format");

const SKIPPED_SPECS = [
  "offline.compile.spec.ts",
  "offline.compile-compat.spec.ts",
];

// what formatting an item did: returned `value` or threw `error`
type Outcome = { value?: unknown; error?: unknown };

type NamedOutcome = { name: string; outcome: Outcome };

type ShadowFormatter = { name: string; formatter: CompiledFormatter };

function attempt(fn: () => unknown): Outcome {
  try {
    return { value: fn() };
  } catch (error) {
    return { error };
  }
}

type SameKeyOrderOptions = {
  a: unknown;
  b: unknown;
};

// isDeepStrictEqual ignores the order of an object's keys
function sameKeyOrder(options: SameKeyOrderOptions): boolean {
  const { a, b } = options;
  if (!isObject(a) || !isObject(b)) {
    return true;
  }
  if (Array.isArray(a)) {
    return a.every((value: unknown, index) =>
      sameKeyOrder({ a: value, b: b[index] }),
    );
  }
  const prototype: unknown = Object.getPrototypeOf(a);
  if (prototype !== Object.prototype && prototype !== null) {
    return true;
  }
  const keys = Object.keys(a);
  return (
    isDeepStrictEqual(keys, Object.keys(b)) &&
    keys.every((key) => sameKeyOrder({ a: a[key], b: b[key] }))
  );
}

function constructorOf(error: unknown): unknown {
  return isObject(error) ? error.constructor : undefined;
}

type SameOutcomeOptions = {
  a: Outcome;
  b: Outcome;
};

function sameOutcome(options: SameOutcomeOptions): boolean {
  const { a, b } = options;
  if (a.error || b.error) {
    return (
      !!a.error &&
      !!b.error &&
      messageOf(a.error) === messageOf(b.error) &&
      constructorOf(a.error) === constructorOf(b.error)
    );
  }
  return (
    isDeepStrictEqual(a.value, b.value) &&
    sameKeyOrder({ a: a.value, b: b.value })
  );
}

function describeOutcome(outcome: Outcome): string {
  return outcome.error
    ? `threw: ${messageOf(outcome.error)}`
    : JSON.stringify(outcome.value);
}

function fail(message: string): never {
  throw new ElectroError(undefined, `compile parity: ${message}`);
}

const stats = { compared: 0 };
const shadows = new WeakMap<InternalSchema, ShadowFormatter[] | null>();
let enabled = true;

// lazily compiled, never assigned to schema.compiled so library behavior is untouched
function shadowFor(schema: InternalSchema): ShadowFormatter[] | null {
  const existing = shadows.get(schema);
  if (existing !== undefined) {
    return existing;
  }
  const generic = format.compileDocumentFormatter(schema);
  const specialized = format.compileDocumentFormatter(schema);
  let shadow: ShadowFormatter[] | null = null;
  if (generic === null || specialized === null) {
    if (format.supportsCompilation() && format.isCompilable(schema)) {
      fail("an eligible schema failed to compile");
    }
  } else {
    generic.specializeAfter = Infinity;
    specialized.specializeAfter = 0;
    shadow = [
      { name: "compiled (generic)", formatter: generic },
      { name: "compiled (specialized)", formatter: specialized },
    ];
  }
  shadows.set(schema, shadow);
  return shadow;
}

function returnAttributesOf(config: RetrievalOptions): AttributeFilter {
  if (config._returnAttributesFilter !== undefined) {
    return config._returnAttributesFilter;
  }
  const returnAttributes = new Set(config.attributes || []);
  return returnAttributes.size > 0 ? returnAttributes : null;
}

const formatItemForRetrieval = Schema.prototype.formatItemForRetrieval;
Schema.prototype.formatItemForRetrieval = function (
  this: InternalSchema,
  item: Item,
  config: RetrievalOptions,
): Item {
  const eligible =
    enabled &&
    (config.data === undefined || config.data === DataOptions.attributes);
  const shadow = eligible ? shadowFor(this) : null;
  if (shadow === null) {
    return formatItemForRetrieval.call(this, item, config);
  }
  let formatted: Item | undefined;
  const actual = attempt(() => {
    formatted = formatItemForRetrieval.call(this, item, config);
    return formatted;
  });
  const interpreted =
    this.compiled === null
      ? actual
      : attempt(() => this._formatItemForRetrievalInterpreted(item, config));
  const outcomes: NamedOutcome[] = shadow.map(({ name, formatter }) => ({
    name,
    outcome: attempt(() =>
      formatter.fromDocument(item, returnAttributesOf(config)),
    ),
  }));
  if (this.compiled !== null) {
    outcomes.push({ name: "compiled (entity)", outcome: actual });
  }
  stats.compared++;
  for (const { name, outcome } of outcomes) {
    if (!sameOutcome({ a: outcome, b: interpreted })) {
      fail(
        "compiled formatter diverged from interpreted formatter\n" +
          `  item:        ${JSON.stringify(item)}\n` +
          `  ${name}: ${describeOutcome(outcome)}\n` +
          `  interpreted: ${describeOutcome(interpreted)}`,
      );
    }
  }
  if (actual.error || formatted === undefined) {
    throw actual.error;
  }
  return formatted;
};

beforeEach(function () {
  const file = (this.currentTest && this.currentTest.file) || "";
  enabled = !SKIPPED_SPECS.some((name) => file.endsWith(name));
});

after("compile parity harness compared reads from the suite", () => {
  if (stats.compared === 0) {
    throw new Error(
      "compile parity harness is installed but compared no reads",
    );
  }
});

describe("compile parity harness", () => {
  const model: ModelDefinition = {
    model: { entity: "parity", service: "harness", version: "1" },
    attributes: { id: { type: "string" }, name: { type: "string" } },
    indexes: {
      main: {
        pk: { field: "pk", composite: ["id"] },
        sk: { field: "sk", composite: [] },
      },
    },
  };
  const response = { Attributes: { id: "1", name: "a" } };

  function compiledOf(entity: InternalEntity): CompiledFormatter {
    const { compiled } = entity.model.schema;
    if (compiled === null) {
      throw new Error("the entity has no compiled formatter");
    }
    return compiled;
  }

  // self-test reads must not satisfy the "compared reads from the suite" guard
  let compared = 0;
  beforeEach(() => {
    compared = stats.compared;
  });
  afterEach(() => {
    stats.compared = compared;
  });

  it("throws when the compiled formatter diverges", () => {
    const entity = new Entity(model, { table: "t", compile: true });
    compiledOf(entity).fromDocument = () => ({ name: "WRONG" });
    expect(() => entity.parse(response)).to.throw(
      ElectroError,
      "compiled formatter diverged",
    );
  });

  it("throws when only the key order differs", () => {
    const entity = new Entity(model, { table: "t", compile: true });
    compiledOf(entity).fromDocument = () => ({ name: "a", id: "1" });
    expect(() => entity.parse(response)).to.throw(
      ElectroError,
      "compiled formatter diverged",
    );
  });

  it("shadow-compiles entities without compile:true", () => {
    const entity = new Entity(model, { table: "t" });
    expect(entity.parse(response).data).to.deep.equal(response.Attributes);
    expect(entity.model.schema.compiled).to.equal(null);
    expect(stats.compared).to.equal(compared + 1);
  });

  it("throws when an eligible schema silently fails to compile", () => {
    const entity = new Entity(model, { table: "t" });
    const compileDocumentFormatter = format.compileDocumentFormatter;
    format.compileDocumentFormatter = () => null;
    try {
      expect(() => entity.parse(response)).to.throw(
        "eligible schema failed to compile",
      );
    } finally {
      format.compileDocumentFormatter = compileDocumentFormatter;
    }
  });
});

export { stats };
