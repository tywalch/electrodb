// Unit tests for src/format.js, one section per function or class.
//
// The other compile specs hold the compiled formatter to the interpreted
// formatter's output through an Entity. These call the parts directly, so a
// failure names the part that broke.

import { expect } from "chai";
import {
  Entity,
  type AttributeFilter,
  type CompiledFormatter,
  type FormatModule,
  type FormatOperation,
  type InternalAttribute,
  type InternalEntity,
  type InternalSchema,
  type Item,
  type ModelDefinition,
  type RetrievalOptions,
} from "./support/compile-types";

const format: FormatModule = require("../src/format");

const TABLE = "electro";

const model: ModelDefinition = {
  model: { entity: "unit", service: "formatspec", version: "1" },
  attributes: {
    id: { type: "string", field: "pk" },
    code: { type: ["A", "B"], field: "sk" },
    text: { type: "string", field: "t" },
    count: { type: "number" },
    tags: { type: "set", items: "string" },
    items: { type: "list", items: { type: "string" } },
    maps: {
      type: "list",
      items: { type: "map", properties: { x: { type: "number" } } },
    },
    profile: {
      type: "map",
      properties: {
        name: { type: "string", field: "n" },
        secret: { type: "string", hidden: true },
      },
    },
    secret: { type: "string", hidden: true },
  },
  indexes: {
    main: {
      pk: { field: "pk", composite: ["id"], template: "USER#${id}#END" },
      sk: { field: "sk", composite: ["code"], template: "CODE#${code}#END" },
    },
  },
};

function schemaOf(entity: InternalEntity): InternalSchema {
  return entity.model.schema;
}

// a schema nothing else has formatted with, and a formatter built on it
function freshSchema(): InternalSchema {
  return schemaOf(new Entity(model, { table: TABLE }));
}

function freshFormatter(): CompiledFormatter {
  return new format.CompiledFormatter(freshSchema(), "unit");
}

type AttributeOfOptions = {
  schema: InternalSchema;
  name: string;
};

function attributeOf(options: AttributeOfOptions): InternalAttribute {
  const attribute = options.schema.attributes[options.name];
  if (attribute === undefined) {
    throw new Error(`the model has no attribute "${options.name}"`);
  }
  return attribute;
}

type OperationOfOptions = {
  compiled: CompiledFormatter;
  field: string;
};

// the index of the operation for a stored field
function indexOf(options: OperationOfOptions): number {
  const index = options.compiled.operationByField.get(options.field);
  if (index === undefined) {
    throw new Error(`no operation for field "${options.field}"`);
  }
  return index;
}

function operationOf(options: OperationOfOptions): FormatOperation {
  return options.compiled.operations[indexOf(options)];
}

type InterpretOptions = {
  schema: InternalSchema;
  item: Item;
  filter?: AttributeFilter;
};

function interpret(options: InterpretOptions): Item {
  const { schema, item, filter = null } = options;
  return schema._formatItemForRetrievalInterpreted(item, {
    attributes: filter === null ? [] : [...filter],
  });
}

// runs `fn` in a realm where code generation from strings is refused, as it is
// under a Content-Security-Policy without 'unsafe-eval'
function withoutCodeGeneration(fn: () => void): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, "Function");
  if (original === undefined) {
    throw new Error("globalThis.Function is not an own property");
  }
  Object.defineProperty(globalThis, "Function", {
    configurable: true,
    writable: true,
    value: function Blocked() {
      throw new EvalError("Code generation from strings disallowed");
    },
  });
  try {
    fn();
  } finally {
    Object.defineProperty(globalThis, "Function", original);
  }
}

const stored: Item = {
  pk: "USER#42#END",
  sk: "CODE#A#END",
  t: "hello",
  count: 3,
  tags: new Set(["x"]),
  items: ["a", undefined, "b"],
  maps: [{ x: 1, y: 2 }],
  profile: { n: "Ty", secret: "s" },
  secret: "top",
  junk: true,
};

// key fields lose the label after the value; that is all `unformat` removes here
const formatted: Item = {
  id: "USER#42",
  code: "CODE#A",
  text: "hello",
  count: 3,
  tags: ["x"],
  items: ["a", "b"],
  maps: [{ x: 1 }],
  profile: { name: "Ty" },
};

describe("src/format.js", () => {
  describe("supportsCompilation", () => {
    it("is true where the Function constructor works", () => {
      expect(format.supportsCompilation()).to.equal(true);
    });

    it("is false where the Function constructor throws", () => {
      withoutCodeGeneration(() => {
        expect(format.supportsCompilation()).to.equal(false);
      });
    });

    it("leaves the Function constructor working afterwards", () => {
      withoutCodeGeneration(() => {});
      expect(new Function("return 1")()).to.equal(1);
    });
  });

  describe("isCompilable", () => {
    type Case = {
      name: string;
      definition: ModelDefinition;
      expected: boolean;
    };

    const withAttribute = (
      attributes: ModelDefinition["attributes"],
    ): ModelDefinition => ({
      model: { entity: "gate", service: "formatspec", version: "1" },
      attributes: { id: { type: "string" }, ...attributes },
      indexes: {
        main: {
          pk: { field: "pk", composite: ["id"] },
          sk: { field: "sk", composite: [] },
        },
      },
    });
    const get = (value: unknown) => value;

    const cases: Case[] = [
      { name: "no getters", definition: model, expected: true },
      {
        name: "a setter only",
        definition: withAttribute({ a: { type: "string", set: get } }),
        expected: true,
      },
      {
        name: "a watcher without a getter",
        definition: withAttribute({
          a: { type: "string" },
          b: { type: "string", watch: ["a"], set: get },
        }),
        expected: true,
      },
      {
        name: "a getter on a root attribute",
        definition: withAttribute({ a: { type: "string", get } }),
        expected: false,
      },
      {
        name: "a getter on a map child",
        definition: withAttribute({
          a: { type: "map", properties: { b: { type: "string", get } } },
        }),
        expected: false,
      },
      {
        name: "a getter on a list's items",
        definition: withAttribute({
          a: { type: "list", items: { type: "string", get } },
        }),
        expected: false,
      },
      {
        name: "a getter on a map inside a list inside a map",
        definition: withAttribute({
          a: {
            type: "map",
            properties: {
              b: {
                type: "list",
                items: {
                  type: "map",
                  properties: { c: { type: "number", get } },
                },
              },
            },
          },
        }),
        expected: false,
      },
      {
        name: "a getter on a set",
        definition: withAttribute({
          a: { type: "set", items: "string", get },
        }),
        expected: false,
      },
    ];

    for (const { name, definition, expected } of cases) {
      it(`is ${expected} for a schema with ${name}`, () => {
        const schema = schemaOf(new Entity(definition, { table: TABLE }));
        expect(format.isCompilable(schema)).to.equal(expected);
      });
    }
  });

  describe("isUnformatted and isPassthrough", () => {
    type Case = { name: string; unformatted: boolean; passthrough: boolean };

    // unformatted: key labels are stripped. passthrough: returned as stored.
    const cases: Case[] = [
      { name: "id", unformatted: true, passthrough: false },
      { name: "code", unformatted: true, passthrough: false },
      { name: "text", unformatted: false, passthrough: true },
      { name: "count", unformatted: false, passthrough: true },
      { name: "secret", unformatted: false, passthrough: true },
      { name: "tags", unformatted: false, passthrough: false },
      { name: "items", unformatted: false, passthrough: false },
      { name: "profile", unformatted: false, passthrough: false },
    ];
    const schema = freshSchema();

    for (const { name, unformatted, passthrough } of cases) {
      it(`"${name}" (${
        attributeOf({ schema, name }).type
      }): unformatted ${unformatted}, passthrough ${passthrough}`, () => {
        const attribute = attributeOf({ schema, name });
        expect(format.isUnformatted(attribute)).to.equal(unformatted);
        expect(format.isPassthrough(attribute)).to.equal(passthrough);
      });
    }

    it("only treats string and enum key fields as unformatted", () => {
      const numeric = schemaOf(
        new Entity(
          {
            model: { entity: "numkey", service: "formatspec", version: "1" },
            attributes: { n: { type: "number", field: "pk" } },
            indexes: {
              main: { pk: { field: "pk", composite: ["n"], template: "${n}" } },
            },
          },
          { table: TABLE },
        ),
      );
      const attribute = attributeOf({ schema: numeric, name: "n" });
      expect(attribute.isKeyField).to.equal(true);
      expect(format.isUnformatted(attribute)).to.equal(false);
      expect(format.isPassthrough(attribute)).to.equal(true);
    });
  });

  describe("copyList", () => {
    it("returns a new array with the same elements", () => {
      const values = ["a", 1, null, false, ""];
      const copy = format.copyList(values);
      expect(copy).to.deep.equal(values);
      expect(copy).to.not.equal(values);
    });

    it("returns a new empty array for an empty array", () => {
      const values: unknown[] = [];
      const copy = format.copyList(values);
      expect(copy).to.deep.equal([]);
      expect(copy).to.not.equal(values);
    });

    it("drops undefined and keeps null", () => {
      expect(
        format.copyList([undefined, "a", undefined, null, "b", undefined]),
      ).to.deep.equal(["a", null, "b"]);
    });

    it("drops the holes of a sparse array", () => {
      const sparse = new Array(4);
      sparse[1] = "a";
      sparse[3] = "b";
      const copy = format.copyList(sparse);
      expect(copy).to.deep.equal(["a", "b"]);
      expect(copy.length).to.equal(2);
    });

    it("returns an array of only undefined as empty", () => {
      expect(format.copyList([undefined, undefined])).to.deep.equal([]);
    });

    it("iterates anything iterable", () => {
      function* generate() {
        yield "g";
        yield undefined;
        yield "h";
      }
      expect(format.copyList(new Set(["a", "b"]))).to.deep.equal(["a", "b"]);
      expect(format.copyList("ab")).to.deep.equal(["a", "b"]);
      expect(format.copyList(generate())).to.deep.equal(["g", "h"]);
      expect(
        format.copyList(
          new Map([
            ["k", 1],
            ["l", 2],
          ]),
        ),
      ).to.deep.equal([
        ["k", 1],
        ["l", 2],
      ]);
    });

    it("uses an array's own iterator, as for...of does", () => {
      const values: unknown[] = ["a", "b"];
      Object.defineProperty(values, Symbol.iterator, {
        value: function* () {
          yield "custom";
        },
      });
      expect(format.copyList(values)).to.deep.equal(["custom"]);
    });

    it("throws the interpreted formatter's TypeError for a value that is not iterable", () => {
      for (const value of [5, null, {}, true, { length: 1, 0: "a" }]) {
        expect(() => format.copyList(value))
          .to.throw(TypeError)
          .with.property("message", "values is not iterable");
      }
    });
  });

  describe("sameKeys", () => {
    it("is true for equal lists and for the same list", () => {
      const keys = ["a", "b", "c"];
      expect(format.sameKeys(keys, ["a", "b", "c"])).to.equal(true);
      expect(format.sameKeys(keys, keys)).to.equal(true);
      expect(format.sameKeys([], [])).to.equal(true);
    });

    it("is false when the lengths differ, in either direction", () => {
      expect(format.sameKeys(["a", "b"], ["a"])).to.equal(false);
      expect(format.sameKeys(["a"], ["a", "b"])).to.equal(false);
      expect(format.sameKeys([], ["a"])).to.equal(false);
    });

    it("is false when any position differs", () => {
      expect(format.sameKeys(["a", "b", "c"], ["x", "b", "c"])).to.equal(false);
      expect(format.sameKeys(["a", "b", "c"], ["a", "x", "c"])).to.equal(false);
      expect(format.sameKeys(["a", "b", "c"], ["a", "b", "x"])).to.equal(false);
    });

    it("is false for the same keys in another order", () => {
      expect(format.sameKeys(["a", "b"], ["b", "a"])).to.equal(false);
    });
  });

  describe("Emitter", () => {
    it("numbers generated names with one counter across prefixes", () => {
      const emitter = new format.Emitter();
      expect([
        emitter.next("m"),
        emitter.next("c"),
        emitter.next("m"),
      ]).to.deep.equal(["m0", "c1", "m2"]);
    });

    it("indents each pushed line by two spaces per level", () => {
      const emitter = new format.Emitter();
      emitter.push(0, "a;");
      emitter.push(1, "b;");
      emitter.push(3, "c;");
      expect(emitter.lines).to.deep.equal(["a;", "  b;", "      c;"]);
    });

    it("registers a helper once and refers to it by index", () => {
      const emitter = new format.Emitter();
      const first = () => 1;
      const second = () => 2;
      expect(emitter.helper(first)).to.equal("h[0]");
      expect(emitter.helper(second)).to.equal("h[1]");
      expect(emitter.helper(first)).to.equal("h[0]");
      expect(emitter.helpers).to.deep.equal([first, second]);
    });

    it("compiles its lines into a strict function that can call its helpers", () => {
      const emitter = new format.Emitter();
      const double = (value: number) => value * 2;
      emitter.push(1, `return ${emitter.helper(double)}(x) + y;`);
      const compiled = emitter.compile("x, y", "unit-test");
      expect(compiled.format(4, 1)).to.equal(9);
      expect(compiled.source.startsWith('"use strict";\n')).to.equal(true);
      expect(compiled.source).to.include("return function format(x, y) {");
      expect(compiled.source.trimEnd()).to.match(
        /\/\/# sourceURL=electrodb-compiled-format-unit-test\.js$/,
      );
    });

    it("formats a hidden attribute to undefined without emitting anything", () => {
      const emitter = new format.Emitter();
      const hidden = attributeOf({ schema: freshSchema(), name: "secret" });
      expect(emitter.value(hidden, "v", 1, true)).to.deep.equal({
        expr: "undefined",
        maybeUndefined: true,
      });
      expect(emitter.lines).to.deep.equal([]);
    });

    it("returns a passthrough value as its own source expression", () => {
      const emitter = new format.Emitter();
      const count = attributeOf({ schema: freshSchema(), name: "count" });
      expect(emitter.value(count, "v", 1, true)).to.deep.equal({
        expr: "v",
        maybeUndefined: false,
      });
      expect(emitter.value(count, "v", 1, false)).to.deep.equal({
        expr: "v",
        maybeUndefined: true,
      });
      expect(emitter.lines).to.deep.equal([]);
    });

    it("root() returns the stored value for an operation without an attribute", () => {
      const emitter = new format.Emitter();
      const operation: FormatOperation = {
        field: "f",
        name: "n",
        attribute: undefined,
        hidden: false,
      };
      expect(emitter.root(operation, "v", 1)).to.equal("v");
      expect(emitter.lines).to.deep.equal([]);
    });

    it("root() returns null for a hidden operation but still formats its value", () => {
      const compiled = freshFormatter();
      const emitter = new format.Emitter();
      // a hidden attribute's own value formats to nothing
      expect(
        emitter.root(operationOf({ compiled, field: "secret" }), "v", 1),
      ).to.equal(null);
      expect(emitter.lines).to.deep.equal([]);
      // the operation's `hidden` flag hides it even when the attribute it
      // resolved to is not hidden; the value is formatted because that can throw
      const tags = operationOf({ compiled, field: "tags" });
      expect(emitter.root({ ...tags, hidden: true }, "v", 1)).to.equal(null);
      expect(emitter.lines.length).to.be.greaterThan(0);
    });
  });

  describe("generateGeneric", () => {
    it("formats by the operation given for each key and skips unmodeled keys", () => {
      const compiled = freshFormatter();
      const generated = format.generateGeneric(compiled.operations, "unit");
      const keys = Object.keys(stored);
      const ops = keys.map((key) => compiled.operationByField.get(key) ?? -1);
      expect(
        Object.keys(generated.format(stored, keys, ops, null)),
      ).to.deep.equal(Object.keys(formatted));
      expect(generated.format(stored, keys, ops, null)).to.deep.equal(
        formatted,
      );
    });

    it("returns only the attributes in the filter", () => {
      const compiled = freshFormatter();
      const generated = format.generateGeneric(compiled.operations, "unit");
      const keys = Object.keys(stored);
      const ops = keys.map((key) => compiled.operationByField.get(key) ?? -1);
      expect(
        generated.format(stored, keys, ops, new Set(["count", "id", "secret"])),
      ).to.deep.equal({ id: "USER#42", count: 3 });
    });

    it("emits no case for attributes that are returned as stored", () => {
      const compiled = freshFormatter();
      const passthrough = [
        operationOf({ compiled, field: "t" }),
        operationOf({ compiled, field: "count" }),
      ];
      const generated = format.generateGeneric(passthrough, "unit");
      expect(generated.source).to.not.include("case ");
      expect(
        generated.format({ count: 1, t: "a" }, ["count", "t"], [1, 0], null),
      ).to.deep.equal({ count: 1, text: "a" });
    });

    it("reads every key of the item, in order, before formatting any value", () => {
      const compiled = freshFormatter();
      const generated = format.generateGeneric(compiled.operations, "unit");
      const reads: string[] = [];
      const item: Item = {};
      for (const key of ["junk", "t", "items"]) {
        Object.defineProperty(item, key, {
          enumerable: true,
          get() {
            reads.push(key);
            return key === "items" ? 5 : "v";
          },
        });
      }
      const ops = [
        -1,
        indexOf({ compiled, field: "t" }),
        indexOf({ compiled, field: "items" }),
      ];
      expect(() =>
        generated.format(item, ["junk", "t", "items"], ops, null),
      ).to.throw("values is not iterable");
      expect(reads).to.deep.equal(["junk", "t", "items"]);
    });

    it("names its source after the label", () => {
      const generated = format.generateGeneric([], "some-label");
      expect(generated.source.trimEnd()).to.match(
        /\/\/# sourceURL=electrodb-compiled-format-some-label-generic\.js$/,
      );
      expect(generated.format({ a: 1 }, ["a"], [-1], null)).to.deep.equal({});
    });
  });

  describe("generateSpecialized", () => {
    type LayoutForOptions = {
      compiled: CompiledFormatter;
      keys: string[];
    };

    function layoutFor(options: LayoutForOptions): {
      keys: string[];
      ops: number[];
    } {
      const { compiled, keys } = options;
      return {
        keys,
        ops: keys.map((key) => compiled.operationByField.get(key) ?? -1),
      };
    }

    it("returns the attributes of the layout in the layout's key order", () => {
      const compiled = freshFormatter();
      const keys = ["count", "junk", "pk", "secret", "t"];
      const generated = format.generateSpecialized(
        compiled.operations,
        layoutFor({ compiled, keys }),
        "unit",
      );
      expect(generated.names).to.deep.equal(["count", "id", "text"]);
      const out = generated.format(stored, null, null);
      expect(Object.keys(out)).to.deep.equal(["count", "id", "text"]);
      expect(out).to.deep.equal({ count: 3, id: "USER#42", text: "hello" });
    });

    it("returns only the attributes whose mask entry is true", () => {
      const compiled = freshFormatter();
      const generated = format.generateSpecialized(
        compiled.operations,
        layoutFor({ compiled, keys: ["count", "pk", "t"] }),
        "unit",
      );
      const filter = new Set(["id"]);
      expect(
        generated.format(stored, filter, [false, true, false]),
      ).to.deep.equal({ id: "USER#42" });
      expect(
        generated.format(stored, filter, [false, false, false]),
      ).to.deep.equal({});
    });

    it("reads unmodeled and hidden keys once each, like every other key", () => {
      const compiled = freshFormatter();
      const reads: string[] = [];
      const item: Item = {};
      for (const key of ["junk", "secret", "t"]) {
        Object.defineProperty(item, key, {
          enumerable: true,
          get() {
            reads.push(key);
            return "v";
          },
        });
      }
      const generated = format.generateSpecialized(
        compiled.operations,
        layoutFor({ compiled, keys: ["junk", "secret", "t"] }),
        "unit",
      );
      expect(generated.format(item, null, null)).to.deep.equal({ text: "v" });
      expect(reads).to.deep.equal(["junk", "secret", "t"]);
    });

    it("generates source for keys that are not valid identifiers", () => {
      const compiled = freshFormatter();
      const odd = 'we"ird\n${x}\\';
      const generated = format.generateSpecialized(
        compiled.operations,
        layoutFor({ compiled, keys: [odd, "t"] }),
        "unit",
      );
      expect(generated.format({ [odd]: 1, t: "a" }, null, null)).to.deep.equal({
        text: "a",
      });
    });

    it("names its source after the label", () => {
      const compiled = freshFormatter();
      const generated = format.generateSpecialized(
        compiled.operations,
        layoutFor({ compiled, keys: [] }),
        "some-label",
      );
      expect(generated.source.trimEnd()).to.match(
        /\/\/# sourceURL=electrodb-compiled-format-some-label-layout\.js$/,
      );
      expect(generated.names).to.deep.equal([]);
      expect(generated.format({}, null, null)).to.deep.equal({});
    });
  });

  describe("CompiledFormatter", () => {
    describe("constructor", () => {
      it("starts with the default limits and nothing remembered", () => {
        const compiled = freshFormatter();
        expect(compiled.specializeAfter).to.equal(8);
        expect(compiled.maxSpecialized).to.equal(64);
        expect(compiled.maxLayouts).to.equal(2048);
        expect(compiled.layoutCount).to.equal(0);
        expect(compiled.specializedCount).to.equal(0);
        expect(compiled.recent).to.equal(null);
        expect(compiled.layouts).to.deep.equal({
          key: null,
          child: null,
          alt: null,
          layout: null,
        });
      });

      it("builds one operation per modeled field, resolved through the schema", () => {
        const schema = freshSchema();
        const compiled = new format.CompiledFormatter(schema, "unit");
        const fields = Object.keys(schema.translationForRetrieval);
        expect(
          compiled.operations.map((operation) => operation.field),
        ).to.deep.equal(fields);
        expect([...compiled.operationByField.keys()]).to.deep.equal(fields);
        const text = operationOf({ compiled, field: "t" });
        expect(text.name).to.equal("text");
        expect(text.attribute).to.equal(schema.getAttribute("text"));
        expect(text.hidden).to.equal(false);
        expect(operationOf({ compiled, field: "secret" }).hidden).to.equal(
          true,
        );
      });

      it("skips fields the schema maps to no attribute name", () => {
        const schema = freshSchema();
        schema.translationForRetrieval.ghost = "";
        const compiled = new format.CompiledFormatter(schema, "unit");
        expect(compiled.operationByField.has("ghost")).to.equal(false);
        const item = { ghost: 1, t: "a" };
        expect(compiled.fromDocument(item, null)).to.deep.equal(
          interpret({ schema, item }),
        );
        expect(compiled.fromDocument(item, null)).to.deep.equal({ text: "a" });
      });

      it("replaces characters in the label that do not belong in a file name", () => {
        const compiled = new format.CompiledFormatter(
          freshSchema(),
          "my entity/α#1.v-2",
        );
        expect(compiled.label).to.equal("my_entity___1.v-2");
        expect(compiled.source).to.include(
          "sourceURL=electrodb-compiled-format-my_entity___1.v-2-generic.js",
        );
      });

      it('labels the source "entity" when no label is given', () => {
        const compiled = new format.CompiledFormatter(freshSchema());
        expect(compiled.label).to.equal("entity");
      });
    });

    describe("resolve", () => {
      it("maps each key to its operation, or -1 when the key is not modeled", () => {
        const compiled = freshFormatter();
        const layout = compiled.resolve(["t", "nope", "pk"]);
        expect(layout.ops).to.deep.equal([
          indexOf({ compiled, field: "t" }),
          -1,
          indexOf({ compiled, field: "pk" }),
        ]);
        expect(layout.keys).to.deep.equal(["t", "nope", "pk"]);
      });

      it("returns a layout that has not been used or specialized", () => {
        const layout = freshFormatter().resolve(["t"]);
        expect(layout).to.deep.include({
          interpreted: false,
          uses: 0,
          generic: false,
          format: null,
          source: null,
          names: null,
          filter: null,
          mask: null,
        });
      });

      it("marks a layout interpreted when an unmodeled key is named like an Object.prototype member", () => {
        const compiled = freshFormatter();
        for (const key of [
          "toString",
          "constructor",
          "hasOwnProperty",
          "valueOf",
        ]) {
          expect(compiled.resolve(["t", key]).interpreted, key).to.equal(true);
        }
        expect(compiled.resolve(["t", "tostring"]).interpreted).to.equal(false);
      });

      it("does not remember what it resolves", () => {
        const compiled = freshFormatter();
        expect(compiled.resolve(["t"])).to.not.equal(compiled.resolve(["t"]));
        expect(compiled.layoutCount).to.equal(0);
        expect(compiled.recent).to.equal(null);
      });
    });

    describe("layout", () => {
      it("returns the same layout for the same keys in the same order", () => {
        const compiled = freshFormatter();
        const first = compiled.layout(["t", "count"]);
        expect(compiled.layout(["t", "count"])).to.equal(first);
        expect(compiled.layoutCount).to.equal(1);
      });

      it("keeps a layout per key order, per prefix and for no keys at all", () => {
        const compiled = freshFormatter();
        const layouts = [
          compiled.layout(["t", "count"]),
          compiled.layout(["count", "t"]),
          compiled.layout(["t"]),
          compiled.layout(["t", "count", "pk"]),
          compiled.layout([]),
        ];
        expect(new Set(layouts).size).to.equal(5);
        expect(compiled.layoutCount).to.equal(5);
        expect(compiled.layout(["t"])).to.equal(layouts[2]);
        expect(compiled.layout([])).to.equal(layouts[4]);
      });

      it("remembers the layout it returned last as `recent`", () => {
        const compiled = freshFormatter();
        const first = compiled.layout(["t"]);
        expect(compiled.recent).to.equal(first);
        const second = compiled.layout(["count"]);
        expect(compiled.recent).to.equal(second);
        compiled.layout(["t"]);
        expect(compiled.recent).to.equal(first);
      });

      it("links alternatives for one position newest first", () => {
        const compiled = freshFormatter();
        compiled.layout(["a"]);
        compiled.layout(["b"]);
        compiled.layout(["b", "c"]);
        const newest = compiled.layouts.child;
        expect(newest?.key).to.equal("b");
        expect(newest?.alt?.key).to.equal("a");
        expect(newest?.alt?.alt).to.equal(null);
        expect(newest?.child?.key).to.equal("c");
      });

      it("past maxLayouts, resolves new layouts per call and never specializes them", () => {
        const compiled = freshFormatter();
        compiled.maxLayouts = 1;
        const remembered = compiled.layout(["t", "count"]);
        const transient = compiled.layout(["count"]);
        expect(transient.generic).to.equal(true);
        expect(transient.ops).to.deep.equal([
          indexOf({ compiled, field: "count" }),
        ]);
        expect(compiled.layout(["count"])).to.not.equal(transient);
        expect(compiled.layoutCount).to.equal(1);
        expect(compiled.recent).to.equal(remembered);
        expect(compiled.layout(["t", "count"])).to.equal(remembered);
      });

      it("past maxLayouts, does not adopt a prefix of a remembered layout", () => {
        const compiled = freshFormatter();
        compiled.maxLayouts = 1;
        compiled.layout(["t", "count"]);
        // the node for ["t"] exists but holds no layout
        const prefix = compiled.layout(["t"]);
        expect(prefix.generic).to.equal(true);
        expect(compiled.layout(["t"])).to.not.equal(prefix);
        expect(compiled.layoutCount).to.equal(1);
      });
    });

    describe("specialize", () => {
      it("gives the layout a function, its source and the names it returns", () => {
        const compiled = freshFormatter();
        const layout = compiled.layout(["count", "secret", "t"]);
        expect(compiled.specialize(layout)).to.equal(true);
        expect(compiled.specializedCount).to.equal(1);
        expect(layout.names).to.deep.equal(["count", "text"]);
        expect(layout.source).to.include(
          "sourceURL=electrodb-compiled-format-unit-layout.js",
        );
        expect(
          layout.format?.({ count: 1, secret: "s", t: "a" }, null, null),
        ).to.deep.equal({ count: 1, text: "a" });
        expect(layout.generic).to.equal(false);
      });

      it("refuses once maxSpecialized is reached and keeps the layout on the generic function", () => {
        const compiled = freshFormatter();
        compiled.maxSpecialized = 1;
        expect(compiled.specialize(compiled.layout(["t"]))).to.equal(true);
        const second = compiled.layout(["count"]);
        expect(compiled.specialize(second)).to.equal(false);
        expect(second.format).to.equal(null);
        expect(second.generic).to.equal(true);
        expect(compiled.specializedCount).to.equal(1);
      });

      it("falls back to the generic function when the specialized function cannot be generated", () => {
        const compiled = freshFormatter();
        const layout = compiled.layout(["count", "t"]);
        withoutCodeGeneration(() => {
          expect(compiled.specialize(layout)).to.equal(false);
        });
        expect(layout.format).to.equal(null);
        expect(layout.generic).to.equal(true);
        expect(compiled.specializedCount).to.equal(0);
        expect(compiled.fromDocument({ count: 1, t: "a" }, null)).to.deep.equal(
          {
            count: 1,
            text: "a",
          },
        );
      });
    });

    describe("fromDocument", () => {
      it("formats an item like the interpreted formatter, in both tiers", () => {
        const schema = freshSchema();
        const compiled = new format.CompiledFormatter(schema, "unit");
        const expected = interpret({ schema, item: stored });
        expect(expected).to.deep.equal(formatted);
        for (let i = 0; i <= compiled.specializeAfter + 1; i++) {
          const out = compiled.fromDocument(stored, null);
          expect(out, `call ${i}`).to.deep.equal(expected);
          expect(Object.keys(out), `call ${i}`).to.deep.equal(
            Object.keys(expected),
          );
        }
        expect(compiled.specializedCount).to.equal(1);
      });

      it("treats an undefined item as an empty one", () => {
        const compiled = freshFormatter();
        expect(compiled.fromDocument(undefined, null)).to.deep.equal({});
        expect(
          compiled.fromDocument(undefined, new Set(["text"])),
        ).to.deep.equal({});
      });

      it("uses the generic function specializeAfter times, then specializes", () => {
        const compiled = freshFormatter();
        compiled.specializeAfter = 2;
        const item = { t: "a", count: 1 };
        compiled.fromDocument(item, null);
        compiled.fromDocument(item, null);
        const layout = compiled.layout(Object.keys(item));
        expect(layout.uses).to.equal(2);
        expect(layout.format).to.equal(null);
        compiled.fromDocument(item, null);
        expect(layout.format).to.be.a("function");
        expect(compiled.specializedCount).to.equal(1);
      });

      it("does not look a layout up again while consecutive items share their keys", () => {
        const compiled = freshFormatter();
        const lookup = compiled.layout;
        let lookups = 0;
        compiled.layout = function (keys: string[]) {
          lookups++;
          return lookup.call(this, keys);
        };
        compiled.fromDocument({ t: "a", count: 1 }, null);
        compiled.fromDocument({ t: "b", count: 2 }, null);
        compiled.fromDocument({ t: "c", count: 3 }, null);
        expect(lookups).to.equal(1);
        compiled.fromDocument({ count: 4, t: "d" }, null);
        expect(lookups).to.equal(2);
        compiled.fromDocument({ t: "e", count: 5 }, null);
        expect(lookups).to.equal(3);
      });

      it("builds a layout's mask once per filter and rebuilds it for another filter", () => {
        const compiled = freshFormatter();
        compiled.specializeAfter = 0;
        const item = { t: "a", count: 1, pk: "USER#1#END" };
        const layout = compiled.layout(Object.keys(item));
        const filter = new Set(["text", "id"]);
        expect(compiled.fromDocument(item, filter)).to.deep.equal({
          text: "a",
          id: "USER#1",
        });
        const mask = layout.mask;
        expect(mask).to.deep.equal([true, false, true]);
        expect(layout.filter).to.equal(filter);
        compiled.fromDocument(item, filter);
        expect(layout.mask).to.equal(mask);
        // an equal filter that is another Set is another request
        const other = new Set(["count"]);
        expect(compiled.fromDocument(item, other)).to.deep.equal({ count: 1 });
        expect(layout.mask).to.deep.equal([false, true, false]);
        expect(layout.filter).to.equal(other);
        // no filter does not disturb the mask
        expect(compiled.fromDocument(item, null)).to.deep.equal({
          text: "a",
          count: 1,
          id: "USER#1",
        });
        expect(layout.filter).to.equal(other);
      });

      it("applies the filter in the generic tier too", () => {
        const compiled = freshFormatter();
        compiled.specializeAfter = Infinity;
        expect(
          compiled.fromDocument(stored, new Set(["tags", "missing", "secret"])),
        ).to.deep.equal({ tags: ["x"] });
        expect(compiled.specializedCount).to.equal(0);
      });

      it("hands an interpreted layout to the interpreted formatter with the same filter", () => {
        const schema = freshSchema();
        const compiled = new format.CompiledFormatter(schema, "unit");
        compiled.specializeAfter = 0;
        const calls: Array<{ item: Item; config: RetrievalOptions }> = [];
        const interpreted = schema._formatItemForRetrievalInterpreted;
        schema._formatItemForRetrievalInterpreted = function (item, config) {
          calls.push({ item, config });
          return interpreted.call(this, item, config);
        };
        const item = { t: "a", toString: "legacy", count: 1 };
        const filter = new Set(["count"]);
        expect(compiled.fromDocument(item, null)).to.deep.equal(
          interpret({ schema, item }),
        );
        expect(compiled.fromDocument(item, filter)).to.deep.equal({ count: 1 });
        expect(calls.length).to.equal(2 + 1);
        expect(calls[0].item).to.equal(item);
        expect(calls[0].config.attributes).to.equal(undefined);
        expect(calls[2].config.attributes).to.equal(filter);
        expect(compiled.specializedCount).to.equal(0);
      });

      it("throws what formatting a value throws, in both tiers", () => {
        const schema = freshSchema();
        const item = { t: "a", items: 5 };
        const expected = (() => {
          try {
            interpret({ schema, item });
          } catch (err) {
            return err instanceof Error ? err.message : String(err);
          }
          throw new Error("the interpreted formatter did not throw");
        })();
        for (const specializeAfter of [Infinity, 0]) {
          const compiled = new format.CompiledFormatter(schema, "unit");
          compiled.specializeAfter = specializeAfter;
          expect(() => compiled.fromDocument(item, null)).to.throw(
            TypeError,
            expected,
          );
        }
      });
    });
  });

  describe("generated code for each attribute shape", () => {
    type Case = {
      name: string;
      attributes: ModelDefinition["attributes"];
      items: Item[];
    };

    const cases: Case[] = [
      {
        name: "an optional root map that formats to nothing is omitted",
        attributes: {
          m: { type: "map", properties: { x: { type: "string" } } },
        },
        items: [{ m: {} }, { m: { unknown: 1 } }, { m: { x: "a" } }, {}],
      },
      {
        name: "a required root map is kept even when empty",
        attributes: {
          m: {
            type: "map",
            required: true,
            properties: { x: { type: "string" } },
          },
        },
        items: [{ m: {} }, { m: { x: "a" } }, { m: undefined }, { m: "text" }],
      },
      {
        name: "a root map with a default is kept even when empty",
        attributes: {
          m: {
            type: "map",
            default: () => ({}),
            properties: { x: { type: "string" } },
          },
        },
        items: [{ m: {} }, { m: { x: "a" } }, { m: undefined }],
      },
      {
        name: "a map nested in a map is kept when empty",
        attributes: {
          m: {
            type: "map",
            properties: {
              inner: { type: "map", properties: { x: { type: "string" } } },
            },
          },
        },
        items: [{ m: { inner: {} } }, { m: { inner: { x: "a" } } }, { m: {} }],
      },
      {
        name: "a list nested in a map",
        attributes: {
          m: {
            type: "map",
            properties: { l: { type: "list", items: { type: "string" } } },
          },
        },
        items: [
          { m: { l: ["a", undefined, null] } },
          { m: { l: [] } },
          { m: { l: "ab" } },
          { m: {} },
        ],
      },
      {
        name: "a set nested in a map",
        attributes: {
          m: {
            type: "map",
            properties: { s: { type: "set", items: "string" } },
          },
        },
        items: [
          { m: { s: new Set(["a"]) } },
          { m: { s: null } },
          { m: { s: 5 } },
          { m: {} },
        ],
      },
      {
        name: "a list of maps",
        attributes: {
          l: {
            type: "list",
            items: { type: "map", properties: { x: { type: "number" } } },
          },
        },
        items: [
          { l: [{ x: 1, y: 2 }, {}, undefined, "text"] },
          { l: [] },
          { l: undefined },
        ],
      },
      {
        name: "a list of lists",
        attributes: {
          l: {
            type: "list",
            items: { type: "list", items: { type: "number" } },
          },
        },
        items: [{ l: [[1, undefined], [], undefined, "ab"] }, { l: undefined }],
      },
      {
        name: "a list of sets",
        attributes: {
          l: { type: "list", items: { type: "set", items: "string" } },
        },
        items: [{ l: [new Set(["a"]), ["b"], undefined, null, "c"] }],
      },
      {
        name: "a list whose items are hidden",
        attributes: {
          l: { type: "list", items: { type: "string", hidden: true } },
        },
        items: [{ l: ["a", "b"] }, { l: [] }, { l: undefined }],
      },
      {
        name: "a set and a hidden set",
        attributes: {
          s: { type: "set", items: "number" },
          h: { type: "set", items: "number", hidden: true },
        },
        items: [
          { s: new Set([1]), h: new Set([2]) },
          { s: [1], h: undefined },
          { s: undefined },
          { s: null },
        ],
      },
    ];

    for (const { name, attributes, items } of cases) {
      it(name, () => {
        const schema = schemaOf(
          new Entity(
            {
              model: { entity: "shape", service: "formatspec", version: "1" },
              attributes: { id: { type: "string" }, ...attributes },
              indexes: {
                main: {
                  pk: { field: "pk", composite: ["id"] },
                  sk: { field: "sk", composite: [] },
                },
              },
            },
            { table: TABLE },
          ),
        );
        for (const specializeAfter of [Infinity, 0]) {
          const compiled = new format.CompiledFormatter(schema, "shape");
          compiled.specializeAfter = specializeAfter;
          items.forEach((item, index) => {
            const tier = specializeAfter === 0 ? "specialized" : "generic";
            const expected = interpret({ schema, item });
            const out = compiled.fromDocument(item, null);
            expect(out, `${tier} #${index}`).to.deep.equal(expected);
            expect(Object.keys(out), `${tier} #${index} keys`).to.deep.equal(
              Object.keys(expected),
            );
          });
        }
      });
    }
  });

  describe("compileDocumentFormatter", () => {
    it("returns a CompiledFormatter for a schema without getters", () => {
      const compiled = format.compileDocumentFormatter(freshSchema(), "label");
      expect(compiled).to.be.instanceOf(format.CompiledFormatter);
      expect(compiled?.label).to.equal("label");
    });

    it("returns null for a schema with a getter", () => {
      const schema = schemaOf(
        new Entity(
          {
            ...model,
            attributes: {
              ...model.attributes,
              text: { type: "string", get: (value: unknown) => value },
            },
          },
          { table: TABLE },
        ),
      );
      expect(format.compileDocumentFormatter(schema)).to.equal(null);
    });

    it("returns null where code cannot be generated", () => {
      const schema = freshSchema();
      withoutCodeGeneration(() => {
        expect(format.compileDocumentFormatter(schema)).to.equal(null);
      });
    });

    it("returns null instead of throwing when the formatter cannot be built", () => {
      const schema = freshSchema();
      schema.getAttribute = () => {
        throw new Error("no such attribute");
      };
      expect(format.compileDocumentFormatter(schema)).to.equal(null);
    });
  });
});

describe("Schema retrieval formatter dispatch (src/schema.js)", () => {
  type Call = { item: Item; filter: AttributeFilter };

  type Spied = {
    schema: InternalSchema;
    calls: Call[];
  };

  // a compiled schema whose compiled formatter records what it is given
  function spied(): Spied {
    const schema = schemaOf(new Entity(model, { table: TABLE, compile: true }));
    const compiled = schema.compiled;
    if (compiled === null) {
      throw new Error("the schema did not compile");
    }
    const calls: Call[] = [];
    const fromDocument = compiled.fromDocument;
    compiled.fromDocument = function (item, filter) {
      calls.push({ item: item ?? {}, filter });
      return fromDocument.call(this, item, filter);
    };
    return { schema, calls };
  }

  const item = { t: "a", count: 1 };

  it("compileRetrievalFormatters stores the formatter on a non-enumerable property", () => {
    const schema = freshSchema();
    expect(schema.compiled).to.equal(null);
    const compiled = schema.compileRetrievalFormatters("label");
    expect(compiled).to.be.instanceOf(format.CompiledFormatter);
    expect(schema.compiled).to.equal(compiled);
    expect(Object.keys(schema)).to.not.include("compiled");
  });

  it("compileRetrievalFormatters leaves a schema with a getter uncompiled", () => {
    const schema = schemaOf(
      new Entity(
        {
          ...model,
          attributes: {
            ...model.attributes,
            text: { type: "string", get: (value: unknown) => value },
          },
        },
        { table: TABLE, compile: true },
      ),
    );
    expect(schema.compiled).to.equal(null);
    expect(schema.formatItemForRetrieval({ text: "a" }, {})).to.deep.equal({
      text: "a",
    });
  });

  it('uses the compiled formatter when `data` is undefined or "attributes"', () => {
    const { schema, calls } = spied();
    expect(schema.formatItemForRetrieval(item, {})).to.deep.equal({
      text: "a",
      count: 1,
    });
    schema.formatItemForRetrieval(item, { data: "attributes" });
    expect(calls.length).to.equal(2);
  });

  it("uses the interpreted formatter for every other `data` option", () => {
    const { schema, calls } = spied();
    for (const data of ["includeKeys", "raw", "bogus"]) {
      expect(schema.formatItemForRetrieval(item, { data }), data).to.deep.equal(
        { text: "a", count: 1 },
      );
    }
    expect(calls.length).to.equal(0);
  });

  it("passes no filter when no attributes are requested", () => {
    const { schema, calls } = spied();
    schema.formatItemForRetrieval(item, {});
    schema.formatItemForRetrieval(item, { attributes: [] });
    schema.formatItemForRetrieval(item, { attributes: new Set<string>() });
    expect(calls.map((call) => call.filter)).to.deep.equal([null, null, null]);
  });

  it("builds a Set from requested attributes", () => {
    const { schema, calls } = spied();
    expect(
      schema.formatItemForRetrieval(item, { attributes: ["count", "count"] }),
    ).to.deep.equal({ count: 1 });
    expect(calls[0].filter).to.be.instanceOf(Set);
    expect([...(calls[0].filter ?? [])]).to.deep.equal(["count"]);
  });

  it("uses the filter the entity prepared for the request instead of building one", () => {
    const { schema, calls } = spied();
    const prepared = new Set(["text"]);
    expect(
      schema.formatItemForRetrieval(item, {
        attributes: ["text"],
        _returnAttributesFilter: prepared,
      }),
    ).to.deep.equal({ text: "a" });
    expect(calls[0].filter).to.equal(prepared);
  });

  it("builds no filter when the entity prepared none", () => {
    const { schema, calls } = spied();
    expect(
      schema.formatItemForRetrieval(item, {
        attributes: [],
        _returnAttributesFilter: null,
      }),
    ).to.deep.equal({ text: "a", count: 1 });
    expect(calls[0].filter).to.equal(null);
  });
});
