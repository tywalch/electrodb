// Backwards-compatibility contract for the read path.
//
// Every expectation in this file was produced by ElectroDB 3.9.3 (the release
// before the compiled formatter existed) and the whole file passes there
// unmodified -- `compile` is simply an unknown option on that version. Each
// case runs once per entry in MODES. Every mode must produce the 3.9.3 result,
// so the compiled formatter is held to the interpreted formatter's observable
// behavior: values, key order, thrown errors and how often inputs are read.

import { expect } from "chai";
import {
  Entity,
  Service,
  isObject,
  isThrownError,
  type AttributeDefinitions,
  type AttributeFilter,
  type ClientMethodName,
  type CompiledFormatter,
  type DocumentClientDouble,
  type EntityConfiguration,
  type IndexDefinitions,
  type InternalEntity,
  type Item,
  type ModelDefinition,
  type RetrievalOptions,
  type ThrownError,
} from "./support/compile-types";

const TABLE = "electro";

// These tests feed ElectroDB what its public types forbid on purpose: stored
// items that do not match the model, options `parse()` never documented, model
// definitions that must be rejected, and (to force a compiled tier) internal
// state. ./support/compile-types describes that surface.
type Prepare = (entity: InternalEntity) => InternalEntity;
type Mode = [name: string, config: EntityConfiguration, prepare?: Prepare];

// The compiled formatter has two tiers: a generic function that formats any
// item, and a function specialized to an item's exact key order, generated once
// that key order has been seen a few times. `specialize` makes the second tier
// take over immediately so both are held to the same expectations.
const specialize: Prepare = (entity) => {
  const compiled = entity.model.schema.compiled;
  if (compiled) {
    compiled.specializeAfter = 0;
  }
  return entity;
};

const MODES: Mode[] = [
  ["default configuration", {}],
  ["compile: false", { compile: false }],
  ["compile: true", { compile: true }],
  ["compile: true, specialized", { compile: true }, specialize],
];

const mainIndex: IndexDefinitions = {
  main: {
    pk: { field: "pk", composite: ["id"] },
    sk: { field: "sk", composite: [] },
  },
};

type ModelOptions = {
  attributes: AttributeDefinitions;
  indexes?: IndexDefinitions;
  entity?: string;
};

function model(options: ModelOptions): ModelDefinition {
  const { attributes, indexes = mainIndex, entity = "compat" } = options;
  return {
    model: { entity, service: "compatsvc", version: "1" },
    attributes: { id: { type: "string" }, ...attributes },
    indexes,
  };
}

// deep equality that is also strict about key order and explicit undefined
type ExpectExactlyOptions = {
  actual: unknown;
  expected: unknown;
  path?: string;
};

function expectExactly(options: ExpectExactlyOptions): void {
  const { actual, expected, path = "$" } = options;
  if (!isObject(expected) || !isObject(actual)) {
    expect(actual, path).to.equal(expected);
    return;
  }
  expect(Array.isArray(actual), `${path} isArray`).to.equal(
    Array.isArray(expected),
  );
  expect(Object.keys(actual), `${path} keys (ordered)`).to.deep.equal(
    Object.keys(expected),
  );
  for (const key of Object.keys(expected)) {
    expectExactly({
      actual: actual[key],
      expected: expected[key],
      path: `${path}.${key}`,
    });
  }
}

function first(value: unknown): unknown {
  if (!Array.isArray(value)) {
    throw new Error("expected a list of items");
  }
  const items: unknown[] = value;
  return items[0];
}

function thrown(fn: () => unknown): ThrownError {
  try {
    fn();
  } catch (err) {
    if (isThrownError(err)) {
      return err;
    }
    throw new Error(`expected an Error to be thrown, got ${String(err)}`);
  }
  throw new Error("expected function to throw");
}

type ClientResponse = Item | ((params: Item) => Item);
type ClientCall = { method: ClientMethodName; params: Item };
type RecordingClient = DocumentClientDouble & { calls: ClientCall[] };

function mockClient(
  responses: Partial<Record<ClientMethodName, ClientResponse>> = {},
): RecordingClient {
  const calls: ClientCall[] = [];
  const respond = (method: ClientMethodName) => (params: Item) => {
    calls.push({ method, params });
    const configured = responses[method];
    const response =
      typeof configured === "function" ? configured(params) : configured || {};
    return { promise: async () => response, on: () => {} };
  };
  return {
    calls,
    createSet: (values: unknown) => {
      const list: unknown[] = Array.isArray(values) ? values : [values];
      return new Set(list);
    },
    get: respond("get"),
    put: respond("put"),
    update: respond("update"),
    delete: respond("delete"),
    query: respond("query"),
    scan: respond("scan"),
    batchGet: respond("batchGet"),
    batchWrite: respond("batchWrite"),
    transactGet: respond("transactGet"),
    transactWrite: respond("transactWrite"),
  };
}

for (const [
  modeName,
  mode,
  prepare = (entity: InternalEntity) => entity,
] of MODES) {
  describe(`read path compatibility with 3.9.3 (${modeName})`, () => {
    type MakeOptions = {
      attributes: AttributeDefinitions;
      indexes?: IndexDefinitions;
      config?: EntityConfiguration;
    };

    function make(options: MakeOptions): InternalEntity {
      const { attributes, indexes, config = {} } = options;
      return prepare(
        new Entity(model({ attributes, indexes }), {
          table: TABLE,
          ...mode,
          ...config,
        }),
      );
    }

    type ParseOptions = {
      entity: InternalEntity;
      attributes: unknown;
      options?: RetrievalOptions;
    };

    function parse(options: ParseOptions): unknown {
      const { entity, attributes } = options;
      return entity.parse({ Attributes: attributes }, options.options).data;
    }

    // for tests that read a property off the result
    function parseItem(options: ParseOptions): Item {
      const item = parse(options);
      if (!isObject(item)) {
        throw new Error("parse() did not return an item");
      }
      return item;
    }

    const kitchenSink = make({
      attributes: {
        text: { type: "string", field: "t" },
        count: { type: "number" },
        flag: { type: "boolean" },
        anything: { type: "any" },
        choice: { type: ["a", "b"] },
        items: { type: "list", items: { type: "string" } },
        profile: {
          type: "map",
          properties: {
            name: { type: "string", field: "n" },
            secret: { type: "string", hidden: true },
            nested: {
              type: "map",
              properties: { deep: { type: "number" } },
            },
            labels: { type: "set", items: "string" },
            notes: { type: "list", items: { type: "string" } },
          },
        },
        maps: {
          type: "list",
          items: { type: "map", properties: { x: { type: "number" } } },
        },
        tags: { type: "set", items: "string" },
        sets: { type: "list", items: { type: "set", items: "string" } },
        lists: {
          type: "list",
          items: { type: "list", items: { type: "string" } },
        },
        secret: { type: "string", hidden: true },
        hiddenItems: {
          type: "list",
          items: { type: "string" },
          hidden: true,
        },
        hiddenMap: {
          type: "map",
          properties: { x: { type: "number" } },
          hidden: true,
        },
        itemsHidden: { type: "list", items: { type: "string", hidden: true } },
        allHidden: {
          type: "map",
          properties: { a: { type: "string", hidden: true } },
        },
      },
    });

    describe("key order", () => {
      it("returns attributes in the order the item stores them, not schema order", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { count: 1, t: "x", id: "1", flag: true },
          }),
          expected: {
            count: 1,
            text: "x",
            id: "1",
            flag: true,
          },
        });
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { tags: ["a"], items: [], profile: {}, id: "1" },
          }),
          expected: {
            tags: ["a"],
            items: [],
            profile: {},
            id: "1",
          },
        });
      });

      it("serializes identically to 3.9.3 (JSON.stringify of a result is stable)", () => {
        expect(
          JSON.stringify(
            parse({
              entity: kitchenSink,
              attributes: { flag: false, id: "1", count: 0, t: "" },
            }),
          ),
        ).to.equal('{"flag":false,"id":"1","count":0,"text":""}');
      });

      it("orders integer-like attribute names first, as JavaScript objects do", () => {
        const entity = make({
          attributes: {
            1: { type: "string", field: "one" },
            0: { type: "string", field: "zero" },
            b: { type: "string" },
          },
        });
        expectExactly({
          actual: parse({
            entity,
            attributes: { b: "b", one: "1", id: "i", zero: "0" },
          }),
          expected: { 0: "0", 1: "1", b: "b", id: "i" },
        });
      });

      it("keeps nested map keys in schema property order", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              profile: { notes: ["x"], nested: { deep: 1 }, n: "name" },
            },
          }),
          expected: {
            profile: { name: "name", nested: { deep: 1 }, notes: ["x"] },
          },
        });
      });

      it("includeKeys returns every stored key in item order", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              sk: "s",
              t: "x",
              pk: "p",
              id: "1",
              __edb_e__: "compat",
            },
            options: { data: "includeKeys" },
          }),
          expected: {
            sk: "s",
            text: "x",
            pk: "p",
            id: "1",
            __edb_e__: "compat",
          },
        });
      });
    });

    describe("explicitly undefined values", () => {
      it("keeps a scalar key whose stored value is undefined", () => {
        const out = parseItem({
          entity: kitchenSink,
          attributes: { id: "1", t: undefined, anything: undefined },
        });
        expectExactly({
          actual: out,
          expected: { id: "1", text: undefined, anything: undefined },
        });
        expect("text" in out).to.equal(true);
      });

      it("does not treat an item of only-undefined attributes as empty", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { count: undefined },
          }),
          expected: { count: undefined },
        });
        expect(parse({ entity: kitchenSink, attributes: {} })).to.equal(null);
        expect(
          parse({ entity: kitchenSink, attributes: { unmodeled: 1 } }),
        ).to.equal(null);
      });

      it("applies each container type's own handling of undefined", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              profile: undefined,
              items: undefined,
              tags: undefined,
              maps: undefined,
            },
          }),
          expected: {
            profile: undefined,
            items: [],
            tags: undefined,
            maps: [],
          },
        });
      });

      it("drops undefined children of maps and undefined elements of lists", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              profile: { n: undefined, nested: undefined, labels: undefined },
              items: ["a", undefined, "b"],
            },
          }),
          expected: { profile: {}, items: ["a", "b"] },
        });
      });

      it("handles undefined elements per container item type", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              maps: [undefined, { x: 2 }],
              sets: [undefined, new Set(["a"])],
              lists: [undefined, ["x", undefined]],
            },
          }),
          expected: { maps: [{ x: 2 }], sets: [["a"]], lists: [[], ["x"]] },
        });
      });

      it("invokes user getters for explicitly undefined values and their watchers", () => {
        let calls = 0;
        const entity = make({
          attributes: {
            value: {
              type: "string",
              get: (value: unknown) => {
                calls++;
                return value === undefined ? "defaulted" : value;
              },
            },
            derived: {
              type: "string",
              watch: ["value"],
              get: (_: unknown, item: Item) => `${item.value}!`,
            },
          },
        });
        expectExactly({
          actual: parse({ entity, attributes: { id: "1", value: undefined } }),
          expected: {
            id: "1",
            value: "defaulted",
            derived: "defaulted!",
          },
        });
        expect(calls).to.equal(1);
        expect(parse({ entity, attributes: {} })).to.equal(null);
      });
    });

    describe("lists", () => {
      it("returns a fresh array, never the stored array", () => {
        const items = Object.freeze(["a", "b"]);
        const out = parseItem({ entity: kitchenSink, attributes: { items } });
        expect(out.items).to.not.equal(items);
        expect(out.items).to.be.an("array");
        (out.items as string[]).push("c");
        expect(items).to.deep.equal(["a", "b"]);
      });

      it("compacts holes and undefined, and keeps null and falsy elements", () => {
        // eslint-disable-next-line no-sparse-arrays
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { items: ["a", , undefined, null, "", 0] },
          }),
          expected: {
            items: ["a", null, "", 0],
          },
        });
      });

      it("normalizes any iterable stored where a list is modeled", () => {
        expectExactly({
          actual: parse({ entity: kitchenSink, attributes: { items: "abc" } }),
          expected: { items: ["a", "b", "c"] },
        });
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { items: new Set(["x", "y"]) },
          }),
          expected: {
            items: ["x", "y"],
          },
        });
      });

      it("throws the same wrapped TypeError for non-iterable list values", () => {
        for (const value of [null, 42, { a: 1 }]) {
          for (const attr of ["items", "maps", "itemsHidden"]) {
            const err = thrown(() =>
              parse({ entity: kitchenSink, attributes: { [attr]: value } }),
            );
            expect(err.code, attr).to.equal(4001);
            expect(err.cause, attr).to.be.instanceOf(TypeError);
            expect(err.cause?.message, attr).to.equal("values is not iterable");
            expect(err.message, attr).to.equal(
              'Error thrown by DynamoDB client: "values is not iterable" - For more detail on this error reference: https://electrodb.dev/en/reference/errors/#aws-error',
            );
          }
        }
      });

      it("formats a list whose items are hidden as an empty list", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { itemsHidden: ["a", "b"] },
          }),
          expected: { itemsHidden: [] },
        });
      });

      it("does not iterate a hidden list, so a non-iterable hidden list does not throw", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { id: "1", hiddenItems: 42 },
          }),
          expected: { id: "1" },
        });
      });

      it("formats nested containers inside lists", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              maps: [{ x: 1, unknown: 2 }, {}],
              sets: [new Set(["a"]), ["b"], null],
              lists: [["a"], "bc", []],
            },
          }),
          expected: {
            maps: [{ x: 1 }, {}],
            sets: [["a"], ["b"], null],
            lists: [["a"], ["b", "c"], []],
          },
        });
      });

      it("throws for a null element in a list of maps", () => {
        const err = thrown(() =>
          parse({
            entity: kitchenSink,
            attributes: { maps: [{ x: 1 }, null] },
          }),
        );
        expect(err.code).to.equal(4001);
        expect(err.cause?.message).to.equal(
          "Cannot read properties of null (reading 'x')",
        );
      });
    });

    describe("maps", () => {
      it("renames fields, drops hidden and unmodeled children, keeps empty maps", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              profile: {
                n: "name",
                secret: "hidden",
                unmodeled: true,
                nested: {},
                labels: new Set(["l"]),
                notes: [],
              },
            },
          }),
          expected: {
            profile: { name: "name", nested: {}, labels: ["l"], notes: [] },
          },
        });
        expectExactly({
          actual: parse({ entity: kitchenSink, attributes: { profile: {} } }),
          expected: { profile: {} },
        });
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { profile: { secret: "only hidden" } },
          }),
          expected: {
            profile: {},
          },
        });
      });

      it("keeps falsy child values", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { profile: { n: "", nested: { deep: 0 } } },
          }),
          expected: {
            profile: { name: "", nested: { deep: 0 } },
          },
        });
      });

      it("silently formats non-object values stored where a map is modeled", () => {
        for (const value of ["text", 5, true, ["a"]]) {
          expectExactly({
            actual: parse({
              entity: kitchenSink,
              attributes: { profile: value },
            }),
            expected: { profile: {} },
          });
        }
      });

      it("throws the same TypeError for a null map, even when every child is hidden", () => {
        const err = thrown(() =>
          parse({ entity: kitchenSink, attributes: { profile: null } }),
        );
        expect(err.code).to.equal(4001);
        expect(err.cause?.message).to.equal(
          "Cannot read properties of null (reading 'n')",
        );
        const hidden = thrown(() =>
          parse({ entity: kitchenSink, attributes: { allHidden: null } }),
        );
        expect(hidden.cause?.message).to.equal(
          "Cannot read properties of null (reading 'a')",
        );
        const nested = thrown(() =>
          parse({
            entity: kitchenSink,
            attributes: { profile: { nested: null } },
          }),
        );
        expect(nested.cause?.message).to.equal(
          "Cannot read properties of null (reading 'deep')",
        );
      });

      it("does not format a hidden map, so a null hidden map does not throw", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { id: "1", hiddenMap: null },
          }),
          expected: { id: "1" },
        });
      });
    });

    describe("sets", () => {
      it("unwraps DocumentClient sets and native Sets into arrays", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { tags: new Set(["a", "b"]) },
          }),
          expected: {
            tags: ["a", "b"],
          },
        });
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              tags: { wrapperName: "Set", values: ["a"], type: "String" },
            },
          }),
          expected: { tags: ["a"] },
        });
      });

      it("passes arrays through by reference and leaves other values untouched", () => {
        const stored = ["a"];
        expect(
          parseItem({ entity: kitchenSink, attributes: { tags: stored } }).tags,
        ).to.equal(stored);
        expectExactly({
          actual: parse({ entity: kitchenSink, attributes: { tags: null } }),
          expected: { tags: null },
        });
        expectExactly({
          actual: parse({ entity: kitchenSink, attributes: { tags: "text" } }),
          expected: { tags: "text" },
        });
        expectExactly({
          actual: parse({ entity: kitchenSink, attributes: { tags: 5 } }),
          expected: { tags: 5 },
        });
        const object = { a: 1 };
        expect(
          parseItem({ entity: kitchenSink, attributes: { tags: object } }).tags,
        ).to.equal(object);
      });

      it("throws the same TypeErrors for malformed set values", () => {
        const noProto = thrown(() =>
          parse({
            entity: kitchenSink,
            attributes: { tags: Object.create(null) },
          }),
        );
        expect(noProto.code).to.equal(4001);
        expect(noProto.cause?.message).to.equal(
          "Cannot read properties of undefined (reading 'name')",
        );
        const badWrapper = thrown(() =>
          parse({
            entity: kitchenSink,
            attributes: { tags: { wrapperName: "Set" } },
          }),
        );
        expect(badWrapper.cause).to.be.instanceOf(TypeError);
        expect(badWrapper.cause?.message).to.match(/is not iterable/);
      });
    });

    describe("scalars and key fields", () => {
      it("passes values through without casting or validation", () => {
        const date = new Date(0);
        const out = parseItem({
          entity: kitchenSink,
          attributes: {
            t: 5,
            count: "not a number",
            flag: "yes",
            choice: "not in enum",
            anything: date,
          },
        });
        expectExactly({
          actual: out,
          expected: {
            text: 5,
            count: "not a number",
            flag: "yes",
            choice: "not in enum",
            anything: date,
          },
        });
        expect(out.anything).to.equal(date);
      });

      it("keeps null and every falsy value", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: {
              t: null,
              count: 0,
              flag: false,
              anything: "",
              choice: null,
            },
          }),
          expected: {
            text: null,
            count: 0,
            flag: false,
            anything: "",
            choice: null,
          },
        });
        expect(
          Number.isNaN(
            parseItem({ entity: kitchenSink, attributes: { count: NaN } })
              .count,
          ),
        ).to.equal(true);
      });

      it("removes key template labels from attributes stored in key fields exactly as before", () => {
        const entity = make({
          attributes: {
            id: { type: "string", field: "pk" },
            code: { type: ["A#1", "B#2"], field: "sk" },
            other: { type: "string" },
          },
          indexes: {
            main: {
              pk: { field: "pk", composite: ["id"], template: "USER#${id}" },
              sk: {
                field: "sk",
                composite: ["code"],
                template: "PRE#${code}#POST",
              },
            },
          },
        });
        expectExactly({
          actual: parse({
            entity,
            attributes: { sk: "PRE#A#1#POST", pk: "USER#42", other: "x" },
          }),
          expected: {
            code: "PRE#A#1",
            id: "USER#42",
            other: "x",
          },
        });
        expectExactly({
          actual: parse({
            entity,
            attributes: { pk: "user#42", sk: "pre#b#2#post" },
          }),
          expected: {
            id: "user#42",
            code: "pre#b#2",
          },
        });
        expectExactly({
          actual: parse({
            entity,
            attributes: { pk: "USER#", sk: "nofixings", other: "USER#x" },
          }),
          expected: {
            id: "",
            code: "nofixings",
            other: "USER#x",
          },
        });
        expectExactly({
          actual: parse({ entity, attributes: { sk: "A#1#POST" } }),
          expected: { code: "A#1" },
        });
        expectExactly({
          actual: parse({ entity, attributes: { pk: 42, sk: null } }),
          expected: { id: 42, code: null },
        });
        expectExactly({
          actual: parse({ entity, attributes: { pk: undefined } }),
          expected: { id: undefined },
        });
      });
    });

    describe("which properties of the stored item are read", () => {
      it("uses only own enumerable properties", () => {
        const item = Object.assign(Object.create({ id: "inherited" }), {
          items: [],
          t: "own",
        });
        Object.defineProperty(item, "count", { value: 1, enumerable: false });
        expectExactly({
          actual: parse({ entity: kitchenSink, attributes: item }),
          expected: { items: [], text: "own" },
        });
      });

      it("reads root properties once, in order, before formatting, and map children as before", () => {
        const log: string[] = [];
        const item = {
          get profile() {
            log.push("profile");
            return {
              get n() {
                log.push("profile.n");
                return "name";
              },
              get secret() {
                log.push("profile.secret");
                return "hidden";
              },
              get nested() {
                log.push("profile.nested");
                return undefined;
              },
            };
          },
          get unmodeled() {
            log.push("unmodeled");
            return 1;
          },
          get t() {
            log.push("t");
            return "x";
          },
        };
        expectExactly({
          actual: parse({ entity: kitchenSink, attributes: item }),
          expected: { profile: { name: "name" }, text: "x" },
        });
        expect(log).to.deep.equal([
          "profile",
          "unmodeled",
          "t",
          // a map child is read once to test it and again to format it
          "profile.n",
          "profile.n",
          "profile.secret",
          "profile.secret",
          "profile.nested",
        ]);
      });

      it("never mutates the stored item", () => {
        const item = Object.freeze({
          id: "1",
          items: Object.freeze(["a"]),
          profile: Object.freeze({
            n: "x",
            nested: Object.freeze({ deep: 1 }),
          }),
          tags: Object.freeze(["t"]),
          maps: Object.freeze([Object.freeze({ x: 1 })]),
        });
        expectExactly({
          actual: parse({ entity: kitchenSink, attributes: item }),
          expected: {
            id: "1",
            items: ["a"],
            profile: { name: "x", nested: { deep: 1 } },
            tags: ["t"],
            maps: [{ x: 1 }],
          },
        });
      });

      it("keeps the legacy mapping of unmodeled keys named like Object.prototype members", () => {
        const out = parseItem({
          entity: kitchenSink,
          attributes: { constructor: "c", toString: "t" },
        });
        expectExactly({
          actual: out,
          expected: {
            [String(Object)]: "c",
            [String(Object.prototype.toString)]: "t",
          },
        });
        expect(
          parse({ entity: kitchenSink, attributes: { id: "1", valueOf: 1 } }),
        ).to.have.keys(["id", String(Object.prototype.valueOf)]);
      });
    });

    describe("attribute projection (the attributes option)", () => {
      it("returns only requested attributes, in item order", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { count: 1, t: "x", id: "1" },
            options: { attributes: ["id", "count"] },
          }),
          expected: { count: 1, id: "1" },
        });
      });

      it("never returns hidden attributes, even when requested", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { t: "x", id: "1", secret: "s" },
            options: { attributes: ["text", "secret"] },
          }),
          expected: { text: "x" },
        });
      });

      it("formats every stored attribute before projecting, so errors are not masked", () => {
        const err = thrown(() =>
          parse({
            entity: kitchenSink,
            attributes: { id: "1", profile: null },
            options: { attributes: ["id"] },
          }),
        );
        expect(err.code).to.equal(4001);
        expect(err.cause?.message).to.equal(
          "Cannot read properties of null (reading 'n')",
        );
        const list = thrown(() =>
          parse({
            entity: kitchenSink,
            attributes: { id: "1", items: 42 },
            options: { attributes: ["id"] },
          }),
        );
        expect(list.cause?.message).to.equal("values is not iterable");
      });

      it("throws the error of the first failing attribute in item order", () => {
        const err = thrown(() =>
          parse({
            entity: kitchenSink,
            attributes: { items: 42, profile: null },
          }),
        );
        expect(err.cause?.message).to.equal("values is not iterable");
        const other = thrown(() =>
          parse({
            entity: kitchenSink,
            attributes: { profile: null, items: 42 },
          }),
        );
        expect(other.cause?.message).to.equal(
          "Cannot read properties of null (reading 'n')",
        );
      });

      it("accepts any iterable of names and treats an empty selection as no projection", () => {
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { id: "1", t: "x" },
            options: { attributes: new Set(["id"]) },
          }),
          expected: { id: "1" },
        });
        expectExactly({
          actual: parse({
            entity: kitchenSink,
            attributes: { id: "1", t: "x" },
            options: { attributes: [] },
          }),
          expected: {
            id: "1",
            text: "x",
          },
        });
      });

      it("honors a projection passed straight to formatResponse", () => {
        expectExactly({
          actual: kitchenSink.formatResponse(
            { Attributes: { id: "1", t: "x" } },
            "",
            {
              attributes: ["id"],
            },
          ).data,
          expected: { id: "1" },
        });
        expectExactly({
          actual: kitchenSink.formatResponse(
            { Items: [{ id: "1", t: "x" }, { t: "y" }] },
            "",
            { attributes: ["text"], ignoreOwnership: true },
          ).data,
          expected: [{ text: "x" }, { text: "y" }],
        });
      });

      it("honors a projection passed to a get transaction's go()", async () => {
        const stored = {
          pk: "$compatsvc#id_1",
          sk: "$compat_1",
          id: "1",
          a: 1,
          b: "x",
          __edb_e__: "compat",
          __edb_v__: "1",
        };
        const client = mockClient({
          transactGet: { Responses: [{ Item: stored }] },
        });
        const entity = make({
          attributes: { a: { type: "number" }, b: { type: "string" } },
          config: { client },
        });
        const service = new Service({ entity }, { table: TABLE, client });
        const all = await service.transaction
          .get(({ entity }) => [entity.get({ id: "1" }).commit()])
          .go();
        expectExactly({
          actual: all.data,
          expected: [{ rejected: false, item: { id: "1", a: 1, b: "x" } }],
        });
        const projected = await service.transaction
          .get(({ entity }) => [entity.get({ id: "1" }).commit()])
          .go({ attributes: ["a"] });
        expectExactly({
          actual: projected.data,
          expected: [{ rejected: false, item: { a: 1 } }],
        });
      });
    });

    describe("attribute name and field collisions", () => {
      it("formats by the attribute the traverser resolves for the name", () => {
        const entity = make({
          attributes: {
            b: { type: "string", field: "c" },
            a: {
              type: "map",
              field: "b",
              properties: { x: { type: "string" } },
            },
          },
        });
        expectExactly({
          actual: parse({
            entity,
            attributes: { id: "1", c: "valueOfB", b: { x: "1" } },
          }),
          expected: {
            id: "1",
            b: {},
            a: { x: "1" },
          },
        });
      });

      it("applies the resolved attribute's hidden flag without removing the key", () => {
        const entity = make({
          attributes: {
            b: { type: "string", field: "c" },
            a: { type: "string", field: "b", hidden: true },
          },
        });
        const out = parseItem({
          entity,
          attributes: { id: "1", c: "valueOfB", b: "valueOfA" },
        });
        expectExactly({ actual: out, expected: { id: "1", b: undefined } });
      });

      it("resolves a set attribute aliased by another attribute's field", () => {
        const entity = make({
          attributes: {
            value: { type: "set", items: "string", field: "other" },
            alias: { type: "string", field: "value" },
          },
        });
        const other = new Set(["a"]);
        const out = parseItem({ entity, attributes: { other, value: "text" } });
        expectExactly({
          actual: out,
          expected: { value: other, alias: "text" },
        });
        expect(out.value).to.equal(other);
      });
    });

    describe("watch attributes without getters", () => {
      it("never conjures watcher keys that the item does not store", () => {
        const entity = make({
          attributes: {
            base: { type: "string" },
            watcher: {
              type: "string",
              watch: ["base"],
              set: (v: unknown) => v,
            },
            all: { type: "string", watch: "*", set: (v: unknown) => v },
          },
        });
        expectExactly({
          actual: parse({ entity, attributes: { id: "1", base: "b" } }),
          expected: { id: "1", base: "b" },
        });
        expectExactly({
          actual: parse({
            entity,
            attributes: { watcher: "w", base: "b", all: "a" },
          }),
          expected: {
            watcher: "w",
            base: "b",
            all: "a",
          },
        });
        expectExactly({
          actual: parse({
            entity,
            attributes: { id: "1", base: "b" },
            options: { attributes: ["id"] },
          }),
          expected: {
            id: "1",
          },
        });
      });
    });

    describe("parse() options", () => {
      const item = {
        pk: "$compatsvc#id_1",
        sk: "$compat_1",
        id: "1",
        count: 1,
        t: "x",
        __edb_e__: "compat",
        __edb_v__: "1",
      };
      const formatted = { id: "1", count: 1, text: "x" };

      it("ignores options that are not relevant to parsing instead of validating them", () => {
        for (const options of [
          { data: "bogus" },
          { order: "sideways" },
          { count: 0 },
          { logger: "not a function" },
          { abortSignal: {} },
          { pager: "bogus" },
          { compare: "bogus" },
          { response: "bogus" },
          { unprocessed: "bogus" },
          { formatCursor: {} },
        ]) {
          expectExactly({
            actual: kitchenSink.parse({ Item: item }, options).data,
            expected: formatted,
          });
        }
      });

      it("does not let the hydrate option clear a requested projection", () => {
        expectExactly({
          actual: kitchenSink.parse(
            { Item: item },
            { hydrate: true, attributes: ["count"] },
          ).data,
          expected: { count: 1 },
        });
      });

      it("hands a custom parse function the options exactly as provided", () => {
        const custom = (options: unknown) => options;
        expectExactly({
          actual: kitchenSink.parse(
            { Item: item },
            { parse: custom, custom: 1 },
          ).data,
          expected: { ignoreOwnership: true, parse: custom, custom: 1 },
        });
      });

      it("returns raw responses untouched and null for unowned items", () => {
        const response = { Item: item };
        expect(kitchenSink.parse(response, { data: "raw" }).data).to.equal(
          response,
        );
        expect(
          kitchenSink.parse(
            { Item: { ...item, __edb_e__: "someone-else" } },
            { ignoreOwnership: false },
          ).data,
        ).to.equal(null);
        expect(kitchenSink.parse(null)).to.equal(null);
        expectExactly({
          actual: kitchenSink.parse({ Items: [item, item] }).data,
          expected: [formatted, formatted],
        });
      });
    });

    describe("model definitions", () => {
      it("accepts and rejects the same attribute and field names", () => {
        for (const field of ["constructor", "toString", "hasOwnProperty"]) {
          const err = thrown(() =>
            make({ attributes: { ok: { type: "string", field } } }),
          );
          expect(err.code, field).to.equal(1008);
          expect(err.message, field).to.include("Unique field property");
        }
        const named = thrown(() =>
          make({
            attributes: {
              toString: { type: "string" },
              valueOf: { type: "string" },
            },
          }),
        );
        expect(named).to.be.instanceOf(TypeError);
      });

      it("does not expose new enumerable state on attributes or schemas", () => {
        const schema = kitchenSink.model.schema;
        expect(Object.keys(schema)).to.deep.equal([
          "getClient",
          "attributes",
          "enums",
          "translationForTable",
          "translationForRetrieval",
          "hiddenAttributes",
          "readOnlyAttributes",
          "requiredAttributes",
          "translationForWatching",
          "traverser",
          "isRoot",
        ]);
        expect(Object.keys(schema.attributes.text)).to.not.include(
          "hasUserGet",
        );
        expect(Object.keys(schema.traverser)).to.deep.equal([
          "parent",
          "paths",
          "children",
        ]);
        expect(typeof schema.traverser.getAll().next).to.equal("function");
      });
    });

    describe("end to end through a DocumentClient", () => {
      const stored = {
        tags: new Set(["t"]),
        pk: "$compatsvc#id_1",
        sk: "$col#compat_1",
        b: "x",
        id: "1",
        m: { h: "hidden", x: "1" },
        a: 1,
        __edb_e__: "compat",
        __edb_v__: "1",
      };
      const formatted = {
        tags: ["t"],
        b: "x",
        id: "1",
        m: { x: "1" },
        a: 1,
      };
      const responses = {
        get: { Item: stored },
        query: { Items: [stored, stored] },
        scan: { Items: [stored] },
        update: { Attributes: stored },
        batchGet: { Responses: { [TABLE]: [stored] }, UnprocessedKeys: {} },
        transactGet: { Responses: [{ Item: stored }] },
      };
      const attributes = {
        a: { type: "number" },
        b: { type: "string" },
        tags: { type: "set", items: "string" },
        m: {
          type: "map",
          properties: {
            x: { type: "string" },
            h: { type: "string", hidden: true },
          },
        },
      };
      const indexes = {
        main: {
          collection: "col",
          pk: { field: "pk", composite: ["id"] },
          sk: { field: "sk", composite: [] },
        },
      };
      const client = mockClient(responses);
      const entity = make({ attributes, indexes, config: { client } });
      const service = new Service({ entity }, { table: TABLE, client });

      it("get", async () => {
        expectExactly({
          actual: (await entity.get({ id: "1" }).go()).data,
          expected: formatted,
        });
        expectExactly({
          actual: (await entity.get({ id: "1" }).go({ attributes: ["a", "m"] }))
            .data,
          expected: { m: { x: "1" }, a: 1 },
        });
      });

      it("query and scan", async () => {
        expectExactly({
          actual: (await entity.query.main({ id: "1" }).go()).data,
          expected: [formatted, formatted],
        });
        expectExactly({
          actual: (await entity.scan.go({ attributes: ["b", "tags"] })).data,
          expected: [{ tags: ["t"], b: "x" }],
        });
        expectExactly({
          actual: first(
            (await entity.query.main({ id: "1" }).go({ data: "includeKeys" }))
              .data,
          ),
          expected: { ...stored, tags: ["t"], m: { x: "1" } },
        });
      });

      it("batch get", async () => {
        expectExactly({
          actual: (await entity.get([{ id: "1" }]).go()).data,
          expected: [formatted],
        });
      });

      it("update with returned attributes", async () => {
        expectExactly({
          actual: (
            await entity
              .update({ id: "1" })
              .set({ a: 2 })
              .go({ response: "all_new" })
          ).data,
          expected: formatted,
        });
      });

      it("put echoes the written item", async () => {
        const out = await entity
          .put({ id: "1", a: 1, tags: ["z"], m: { x: "q", h: "hid" } })
          .go();
        expectExactly({
          actual: out.data,
          expected: {
            id: "1",
            a: 1,
            tags: ["z"],
            m: { x: "q" },
          },
        });
      });

      it("collection queries", async () => {
        expectExactly({
          actual: (await service.collections.col({ id: "1" }).go()).data,
          expected: {
            entity: [formatted, formatted],
          },
        });
        expectExactly({
          actual: (
            await service.collections.col({ id: "1" }).go({ attributes: ["a"] })
          ).data,
          expected: { entity: [{ a: 1 }, { a: 1 }] },
        });
      });

      it("hydrated queries", async () => {
        expectExactly({
          actual: (
            await entity.query
              .main({ id: "1" })
              .go({ hydrate: true, attributes: ["a"] })
          ).data,
          expected: [{ a: 1 }],
        });
      });
    });
  });
}

// The compiled formatter's own machinery: how it remembers key layouts, when it
// promotes one to a specialized function, and what it does at its limits. None
// of it exists in 3.9.3, so these are skipped there. Every result is still
// checked against the same model formatted without `compile`.
describe("compiled formatter key layouts and tiers", () => {
  const attributes: AttributeDefinitions = {
    s: { type: "string" },
    n: { type: "number" },
    m: {
      type: "map",
      properties: {
        alias: { type: "string", field: "a_f" },
        hidStr: { type: "string", hidden: true },
        ls: {
          type: "list",
          items: {
            type: "map",
            properties: { q: { type: "string", field: "q_f" } },
          },
        },
      },
    },
    l: { type: "list", items: { type: "string" } },
    lm: {
      type: "list",
      items: { type: "map", properties: { q: { type: "string" } } },
    },
    lset: { type: "list", items: { type: "set", items: "string" } },
    topSet: { type: "set", items: "string" },
    hidTopSet: { type: "set", items: "string", hidden: true },
    anyv: { type: "any" },
  };
  const definition = model({ attributes, entity: "tiers" });
  const plain = new Entity(definition, { table: TABLE });
  const item: Item = { s: "a", n: 1, l: ["x"], junk: true, m: { a_f: "A" } };

  // undefined on 3.9.3, which has no compiled formatter
  function compiledFormatter(): CompiledFormatter | null | undefined {
    const entity = new Entity(definition, { table: TABLE, compile: true });
    return entity.model.schema.compiled;
  }

  function fresh(): CompiledFormatter {
    const compiled = compiledFormatter();
    if (!compiled) {
      throw new Error("the entity has no compiled formatter");
    }
    return compiled;
  }

  type OracleOptions = {
    item: Item;
    filter?: Set<string> | null;
  };

  // what the interpreted formatter returns for the same item and projection
  function oracle(options: OracleOptions): Item {
    const { item, filter = null } = options;
    return plain.model.schema.formatItemForRetrieval(item, {
      attributes: filter === null ? [] : [...filter],
    });
  }

  type ExpectFormatOptions = {
    compiled: CompiledFormatter;
    item: Item;
    filter?: Set<string> | null;
    path?: string;
  };

  function expectFormat(options: ExpectFormatOptions): Item {
    const { compiled, item, filter = null, path } = options;
    const actual = compiled.fromDocument(item, filter);
    expectExactly({ actual, expected: oracle({ item, filter }), path });
    return actual;
  }

  type PickOptions<T> = {
    random: () => number;
    values: T[];
  };

  function pick<T>(options: PickOptions<T>): T {
    const { random, values } = options;
    return values[Math.floor(random() * values.length)];
  }

  // deterministic pseudo-random numbers in [0, 1)
  function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  before(function () {
    const compiled = compiledFormatter();
    if (!compiled || typeof compiled.layout !== "function") {
      this.skip();
    }
  });

  it("formats a layout with the generic function until it has been seen specializeAfter times", () => {
    const compiled = fresh();
    expect(compiled.specializeAfter).to.equal(8);
    for (let i = 0; i < compiled.specializeAfter; i++) {
      expectFormat({ compiled, item });
    }
    expect(compiled.layoutCount).to.equal(1);
    expect(compiled.specializedCount).to.equal(0);
    expectFormat({ compiled, item });
    expect(compiled.specializedCount).to.equal(1);
    const layout = compiled.layout(Object.keys(item));
    expect(layout.format).to.be.a("function");
    expect(layout.source).to.include('item["junk"];');
    expectFormat({ compiled, item });
    expect(compiled.specializedCount).to.equal(1);
  });

  it("treats every key order as its own layout, and each result follows its item", () => {
    const compiled = fresh();
    compiled.specializeAfter = 0;
    const reversed: Item = Object.fromEntries(Object.entries(item).reverse());
    const first = expectFormat({ compiled, item });
    const second = expectFormat({ compiled, item: reversed });
    expect(Object.keys(first)).to.deep.equal(["s", "n", "l", "m"]);
    expect(Object.keys(second)).to.deep.equal(["m", "l", "n", "s"]);
    expect(compiled.layoutCount).to.equal(2);
    expect(compiled.specializedCount).to.equal(2);
  });

  it("tells apart a layout that is a prefix of another", () => {
    const compiled = fresh();
    compiled.specializeAfter = 0;
    const candidates: Item[] = [
      { s: "a", n: 1 },
      { s: "a" },
      { s: "a", n: 1, l: [] },
      {},
      { s: "b" },
    ];
    for (const candidate of candidates) {
      expectFormat({ compiled, item: candidate });
    }
    expect(compiled.layoutCount).to.equal(4);
  });

  it("keeps formatting correctly once maxSpecialized is reached (generic function)", () => {
    const compiled = fresh();
    compiled.specializeAfter = 0;
    compiled.maxSpecialized = 1;
    const other: Item = { n: 2, s: "b", lm: [{ q: "1" }] };
    for (let i = 0; i < 3; i++) {
      expectFormat({ compiled, item });
      expectFormat({ compiled, item: other });
    }
    expect(compiled.specializedCount).to.equal(1);
    expect(compiled.layout(Object.keys(other)).format).to.equal(null);
  });

  it("keeps formatting correctly once maxLayouts is reached (layout resolved per item)", () => {
    const compiled = fresh();
    compiled.maxLayouts = 2;
    const candidates: Item[] = [
      { s: "a" },
      { n: 1 },
      { s: "a", n: 1 },
      { n: 1, s: "a", topSet: new Set(["t"]) },
      { constructor: "legacy", s: "a" },
    ];
    for (let round = 0; round < 3; round++) {
      for (const candidate of candidates) {
        expectFormat({ compiled, item: candidate });
      }
    }
    expect(compiled.layoutCount).to.equal(2);
  });

  it("applies each request's attribute filter to a specialized layout", () => {
    const compiled = fresh();
    compiled.specializeAfter = 0;
    const filters: Array<Set<string> | null> = [
      null,
      new Set(["s"]),
      new Set(["m", "n"]),
      new Set(["s"]),
      new Set(["hidTopSet", "missing"]),
      null,
    ];
    for (const filter of filters) {
      expectFormat({ compiled, item, filter });
      // the same Set again, as every item of one response does
      expectFormat({ compiled, item, filter });
    }
  });

  it("hands layouts with legacy proto-named keys to the interpreted formatter in every tier", () => {
    const compiled = fresh();
    const legacy: Item = { s: "a", toString: "t", n: 1 };
    for (let i = 0; i < 12; i++) {
      expectFormat({ compiled, item: legacy });
      expectFormat({ compiled, item: legacy, filter: new Set(["n"]) });
    }
    expect(compiled.specializedCount).to.equal(0);
    expect(compiled.layout(Object.keys(legacy)).interpreted).to.equal(true);
  });

  it("matches the interpreted formatter on randomized items, layouts and projections", () => {
    const compiled = fresh();
    compiled.specializeAfter = 2;
    compiled.maxSpecialized = 5;
    compiled.maxLayouts = 12;
    const random = mulberry32(586);
    const values: Record<string, () => unknown> = {
      id: () => "id",
      s: () => pick({ random, values: ["a", "", undefined, null, 5] }),
      n: () => pick({ random, values: [0, 1, undefined, "x"] }),
      m: () =>
        pick({
          random,
          values: [
            undefined,
            {},
            { a_f: "A", hidStr: "h" },
            { ls: [{ q_f: 1 }, undefined] },
            "str",
          ],
        }),
      l: () =>
        pick({
          random,
          values: [undefined, [], ["a", undefined, null], "ab"],
        }),
      lm: () =>
        pick({ random, values: [undefined, [{ q: 1 }, undefined], []] }),
      lset: () =>
        pick({
          random,
          values: [undefined, [new Set(["a"]), ["b"], undefined]],
        }),
      topSet: () =>
        pick({ random, values: [undefined, new Set([1]), ["a"], null, 5] }),
      hidTopSet: () => pick({ random, values: [undefined, new Set([1])] }),
      anyv: () => pick({ random, values: [undefined, { deep: [1] }, 0] }),
      junk: () => 1,
      toString: () => "legacy",
    };
    const fields = Object.keys(values);
    // 20 key orders drawn up front, so layouts repeat and some outgrow the limits
    const shapes = Array.from({ length: 20 }, () =>
      [...fields]
        .sort(() => random() - 0.5)
        .filter((field) =>
          field === "toString" ? random() < 0.1 : random() < 0.6,
        ),
    );
    const filters: Array<Set<string> | null> = [
      null,
      null,
      new Set(["s", "m", "l"]),
      new Set(["anyv"]),
    ];
    for (let i = 0; i < 600; i++) {
      const candidate: Item = {};
      for (const field of pick({ random, values: shapes })) {
        candidate[field] = values[field]();
      }
      expectFormat({
        compiled,
        item: candidate,
        filter: pick({ random, values: filters }),
        path: `#${i}`,
      });
    }
    expect(compiled.layoutCount).to.equal(12);
    expect(compiled.specializedCount).to.equal(5);
  });
});
