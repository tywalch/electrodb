import path from "path";
import fs from "fs";
import { execFileSync } from "child_process";
import { expect } from "chai";
import { TABLE, registry, type RegisteredModel } from "./models/compile.models";
import {
  Entity,
  Service,
  isObject,
  isThrownError,
  messageOf,
  read,
  type AttributeDefinition,
  type AttributeDefinitions,
  type AttributeFilter,
  type ClientMethodName,
  type CompiledFormatter,
  type DocumentClientDouble,
  type FormatModule,
  type InternalEntity,
  type InternalService,
  type Item,
  type ModelDefinition,
  type RetrievalOptions,
  type ThrownError,
} from "./support/compile-types";

// the parameters `put()` builds
type PutParams = { Item: Item };

// `DynamoDBSet` in src/set.js
type DynamoDBSetConstructor = new (list: unknown[], type: string) => object;
const DynamoDBSet: DynamoDBSetConstructor = require("../src/set").DynamoDBSet;

const FORMAT_PATH = path.resolve(__dirname, "../src/format.js");
const format: FormatModule = require("../src/format.js");

describe("JIT compiled item formatter", () => {
  describe("A. module surface (src/format.js)", () => {
    it("exports { supportsCompilation, isCompilable, compileDocumentFormatter }", () => {
      expect(Object.keys(format).sort()).to.deep.equal([
        "compileDocumentFormatter",
        "isCompilable",
        "supportsCompilation",
      ]);
      expect(format.supportsCompilation).to.be.a("function");
      expect(format.isCompilable).to.be.a("function");
      expect(format.compileDocumentFormatter).to.be.a("function");
    });

    it("supportsCompilation() returns true where new Function works", () => {
      expect(format.supportsCompilation()).to.equal(true);

      expect(format.supportsCompilation()).to.equal(true);
    });

    it("compiled.source ends with the sourceURL marker", () => {
      const compiled = getCompiled({
        entity: pair("orderRemapTorture").jit,
        label: "sourceURL",
      });
      expect(compiled.source.trimEnd()).to.match(
        /\/\/# sourceURL=electrodb-compiled-format-[\w.-]+-generic\.js$/,
      );
    });
  });

  describe("B. eligibility gate (compileDocumentFormatter direct)", () => {
    for (const name of Object.keys(registry)) {
      const def = registry[name];
      it(`${name}: ${
        def.eligible ? "eligible → compiled object" : "INELIGIBLE → null"
      } (${def.why})`, () => {
        const entity = pair(name).plain;
        const result = format.compileDocumentFormatter(entity.model.schema);
        expect(format.isCompilable(entity.model.schema), name).to.equal(
          def.eligible,
        );
        if (def.eligible) {
          expect(result, name).to.be.an("object");
          if (result === null) {
            throw new Error(`${name} did not compile`);
          }
          expect(result.fromDocument).to.be.a("function");
          expect(result.source).to.be.a("string");
        } else {
          expect(result, name).to.equal(null);
        }
      });
    }

    it("eligible-but-codegen-throws: returns null", () => {
      const schema = pair("orderRemapTorture").plain.model.schema;
      const poisoned = new Proxy(schema, {
        get(target, prop, receiver) {
          if (
            prop === "attributes" ||
            prop === "translationForRetrieval" ||
            prop === "hiddenAttributes"
          ) {
            throw new Error("intentional-codegen-failure");
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      expect(format.compileDocumentFormatter(poisoned)).to.equal(null);
    });

    it("codegen is deterministic: same schema compiles to identical source", () => {
      const schema = pair("containerTorture").plain.model.schema;
      const a = format.compileDocumentFormatter(schema);
      const b = format.compileDocumentFormatter(schema);
      expect(a).to.be.an("object");
      expect(b).to.be.an("object");
      if (a === null || b === null) {
        throw new Error("the schema did not compile");
      }
      expect(a.source, "temp-name counters must reset per compile").to.equal(
        b.source,
      );
    });

    it("gate does not miss a user getter hidden by a traverser path collision", () => {
      const model: ModelDefinition = {
        model: { entity: "collideget", service: "compilespec", version: "1" },
        attributes: {
          id: { type: "string" },
          map: {
            type: "map",
            properties: { cf: { type: "string", get: (v) => `${v}!!` } },
          },
          other: {
            type: "map",
            properties: { cf2: { type: "string", field: "cf" } },
          },
        },
        indexes: {
          main: {
            pk: { field: "pk", composite: ["id"] },
            sk: { field: "sk", composite: [] },
          },
        },
      };
      const plain = new Entity(model, { table: TABLE });
      const jit = new Entity(model, { table: TABLE, compile: true });

      expectNotCompiled({ entity: jit, label: "user-getter-behind-collision" });

      const item = { id: "1", map: { cf: "hello" }, other: { cf: "world" } };
      const viaJit = jit.parse({ Attributes: item });
      const viaPlain = plain.parse({ Attributes: item });
      expectSame({
        actual: viaJit.data,
        expected: viaPlain.data,
        label: "collision-getter parity",
      });
      expect(read({ from: viaJit.data, path: ["map", "cf"] })).to.equal(
        "hello!!",
      );
    });
  });

  describe("C. no-silent-fallback eligibility table (Entity + compile:true)", () => {
    const DEFINITION_FILE_CLASSIFICATION = {
      "castkeys.json": "dynamodb-table-definition",
      "composite-projection.json": "dynamodb-table-definition",
      "customkeys.json": "dynamodb-table-definition",
      "issue530.json": "dynamodb-table-definition",
      "keynamesattributenames.json": "dynamodb-table-definition",
      "keysonly.json": "dynamodb-table-definition",
      "leadingunderscorekeys.json": "dynamodb-table-definition",
      "localsecondaryindexes.json": "dynamodb-table-definition",
      "multiattribute-projections.json": "dynamodb-table-definition",
      "multiattributekeys.json": "dynamodb-table-definition",
      "nosortkey.json": "dynamodb-table-definition",
      "nostringkeys.json": "dynamodb-table-definition",
      "projection-include-without-edb.json": "dynamodb-table-definition",
      "projection-include.json": "dynamodb-table-definition",
      "reverseindex.json": "dynamodb-table-definition",
    };

    it("every test/definitions/*.json file is classified (add new files to the table)", () => {
      const files = fs
        .readdirSync(path.resolve(__dirname, "definitions"))
        .filter((f) => f.endsWith(".json"))
        .sort();
      const classified = Object.keys(DEFINITION_FILE_CLASSIFICATION).sort();
      expect(
        files,
        "unclassified definitions file — update DEFINITION_FILE_CLASSIFICATION (and the registry if it is an Entity model)",
      ).to.deep.equal(classified);
    });

    for (const name of Object.keys(registry)) {
      const def = registry[name];
      it(`${name}: schema.compiled ${
        def.eligible ? "!== null" : "=== null"
      } under compile:true (${def.why})`, () => {
        const entity = new Entity(def.model, { table: TABLE, compile: true });
        if (def.eligible) getCompiled({ entity, label: name });
        else expectNotCompiled({ entity, label: name });
      });
    }

    it("compile defaults to OFF: plain entity has schema.compiled === null", () => {
      const entity = new Entity(registry.orderRemapTorture.model, {
        table: TABLE,
      });
      expectNotCompiled({ entity, label: "default-off" });
    });

    it("fix #11: Service({models}, {compile:true}) compiles model-joined members", () => {
      const svc = new Service(
        {
          e1: registry.collectionMemberE1.model,
          e2: registry.collectionMemberE2.model,
        },
        { table: TABLE, compile: true },
      );
      getCompiled({ entity: svc.entities.e1, label: "service-model-join e1" });
      getCompiled({ entity: svc.entities.e2, label: "service-model-join e2" });
    });

    it("fix #11: pre-built Entity instance joins are a no-op for compile (already constructed)", () => {
      const e1 = new Entity(registry.collectionMemberE1.model, {
        table: TABLE,
      });
      const e2 = new Entity(registry.collectionMemberE2.model, {
        table: TABLE,
        compile: true,
      });
      const svc = new Service({ e1, e2 }, { table: TABLE, compile: true });
      expectNotCompiled({
        entity: svc.entities.e1,
        label: "instance-join keeps its own mode",
      });
      getCompiled({
        entity: svc.entities.e2,
        label: "instance-join keeps compiled mode",
      });
    });
  });

  describe("D. dispatch predicate & config surface", () => {
    function ownedItem(extra?: Item): Item {
      const p = pair("containerTorture");
      const item = p.plain
        .put({ id: "d1", s: "sv", n: 2 })
        .params<PutParams>().Item;
      return Object.assign({}, item, extra || {});
    }

    type SpyCall = { item: Item; filter: AttributeFilter };

    type WithSpyOptions = {
      jit: InternalEntity;
      label: string;
      fn: (calls: SpyCall[]) => void;
    };

    function withSpy(options: WithSpyOptions): void {
      const { jit, label, fn } = options;
      const compiled = getCompiled({ entity: jit, label });
      const original = compiled.fromDocument;
      const calls: SpyCall[] = [];
      compiled.fromDocument = function (item: Item, filter: AttributeFilter) {
        calls.push({ item, filter });
        return original.call(this, item, filter);
      };
      try {
        fn(calls);
      } finally {
        compiled.fromDocument = original;
      }
    }

    it("EC-02: parse({Item}) with no options (data undefined) takes the compiled path and matches interpreted", () => {
      const p = pair("containerTorture");
      const item = ownedItem();
      withSpy({
        jit: p.jit,
        label: "EC-02",
        fn: (calls) => {
          const viaJit = p.jit.parse({ Item: item });
          expect(calls.length).to.equal(1);
          expect(calls[0].filter, "filter null when no attributes").to.equal(
            null,
          );
          const viaPlain = p.plain.parse({ Item: item });
          expectSame({
            actual: viaJit.data,
            expected: viaPlain.data,
            label: "EC-02 parity",
          });
        },
      });
    });

    it("EC-01: compiled path is never consulted for config.parse / data:'raw'", () => {
      const p = pair("containerTorture");
      const item = ownedItem();
      withSpy({
        jit: p.jit,
        label: "EC-01",
        fn: (calls) => {
          p.jit.parse({ Item: item }, { data: "raw" });
          p.jit.parse({ Item: item }, { parse: () => ({ custom: true }) });
          expect(calls.length).to.equal(0);
        },
      });
    });

    it("EC-04: data:'includeKeys' (hydrate first pass) bails to interpreted and keeps key fields", () => {
      const p = pair("containerTorture");
      const item = ownedItem();
      withSpy({
        jit: p.jit,
        label: "EC-04",
        fn: (calls) => {
          const res = p.jit.parse({ Item: item }, { data: "includeKeys" });
          expect(calls.length).to.equal(0);
          expect(res.data).to.have.property("pk");
          const viaPlain = p.plain.parse(
            { Item: item },
            { data: "includeKeys" },
          );
          expectSame({
            actual: res.data,
            expected: viaPlain.data,
            label: "EC-04 parity",
          });
        },
      });
    });

    it("EC-03: attributes [] → null filter; ['s'] → Set filter reaches compiled fromDocument", () => {
      const p = pair("containerTorture");
      const item = ownedItem();
      withSpy({
        jit: p.jit,
        label: "EC-03",
        fn: (calls) => {
          const empty = p.jit.parse({ Item: item }, { attributes: [] });
          expect(calls.length).to.equal(1);
          expect(calls[0].filter, "[] → null filter").to.equal(null);

          const one = p.jit.parse({ Item: item }, { attributes: ["s"] });
          expect(calls.length).to.equal(2);
          expect(calls[1].filter, "['s'] → Set filter").to.be.instanceOf(Set);
          expect([...(calls[1].filter || [])]).to.deep.equal(["s"]);

          expectSame({
            actual: empty.data,
            expected: p.plain.parse({ Item: item }, { attributes: [] }).data,
            label: "EC-03 [] parity",
          });
          expectSame({
            actual: one.data,
            expected: p.plain.parse({ Item: item }, { attributes: ["s"] }).data,
            label: "EC-03 ['s'] parity",
          });
          expect(one.data).to.deep.equal({ s: "sv" });
        },
      });
    });

    it("fix #1: the precomputed filter Set is passed through and reused across items", () => {
      const p = pair("containerTorture");
      const item = ownedItem();
      const filter = new Set(["s", "n"]);
      const config = {
        attributes: ["s", "n"],
        _returnAttributesFilter: filter,
      };
      withSpy({
        jit: p.jit,
        label: "fix1-cache",
        fn: (calls) => {
          p.jit.model.schema.formatItemForRetrieval(item, config);
          p.jit.model.schema.formatItemForRetrieval(item, config);
          expect(calls.length).to.equal(2);
          expect(calls[0].filter).to.equal(filter);
          expect(calls[1].filter, "same instance reused per item").to.equal(
            filter,
          );
        },
      });
    });

    it("T1: attributes filter × watcher epilogue — artifact keys are pruned by the filter", () => {
      const { oracle, actual } = expectParity({
        name: "getterlessWatchers",
        item: { a: "av" },
        config: { attributes: ["a"] },
        label: "T1",
      });
      expect(Object.keys(oracle)).to.deep.equal(["a"]);
      expect(
        Object.keys(actual),
        "epilogue artifacts must respect the filter",
      ).to.deep.equal(["a"]);
    });

    it("T2: attributes filter × cold branch — key-present-undefined pruned when unrequested", () => {
      const { oracle, actual } = expectParity({
        name: "containerTorture",
        item: { s: undefined, n: 1 },
        config: { attributes: ["n"] },
        label: "T2",
      });
      expect(hasOwn({ o: actual, k: "s" })).to.equal(false);
      expect(hasOwn({ o: oracle, k: "s" })).to.equal(false);
      expect(actual).to.deep.equal({ n: 1 });
    });

    it("EC-09: legacy includeKeys:true execution option does NOT include keys (data untouched) — compiled parity", () => {
      const p = pair("containerTorture");
      const item = ownedItem();
      withSpy({
        jit: p.jit,
        label: "EC-09",
        fn: (calls) => {
          const res = p.jit.parse({ Item: item }, { includeKeys: true });
          expect(calls.length).to.equal(1);
          expect(res.data).to.not.have.property("pk");
          expect(res.data).to.not.have.property("sk");
          expect(res.data).to.not.have.property("__edb_e__");
          expectSame({
            actual: res.data,
            expected: p.plain.parse({ Item: item }, { includeKeys: true }).data,
            label: "EC-09 parity",
          });
        },
      });
    });

    it("EC-06: parse({Attributes:{s:undefined}}) keeps the explicitly undefined attribute, both paths", () => {
      const p = pair("containerTorture");
      getCompiled({ entity: p.jit, label: "EC-06" });
      const viaJit = p.jit.parse({ Attributes: { s: undefined } });
      const viaPlain = p.plain.parse({ Attributes: { s: undefined } });

      expect(viaPlain.data).to.deep.equal({ s: undefined });
      expect(hasOwn({ o: viaPlain.data, k: "s" })).to.equal(true);
      expectSame({
        actual: viaJit.data,
        expected: viaPlain.data,
        label: "EC-06",
      });
    });

    it("EC-05: put echo formats request params through the compiled path (DynamoDBSet + prefixed keys)", async () => {
      const def = registry.putEcho;
      const { client } = mockClient({ put: () => ({}) });
      const plain = new Entity(def.model, { table: TABLE, client });
      const jit = new Entity(def.model, {
        table: TABLE,
        client,
        compile: true,
      });
      const compiled = getCompiled({ entity: jit, label: "EC-05" });

      const params = plain
        .put({ id: "42", code: "A#1", other: "o", tags: ["t1", "t2"] })
        .params<PutParams>();
      expect(
        read({ from: params.Item, path: ["tags", "wrapperName"] }),
        "fixture: set attr serialized as DynamoDBSet",
      ).to.equal("Set");
      expect(params.Item.pk).to.equal("user#42");

      let calls = 0;
      const original = compiled.fromDocument;
      compiled.fromDocument = function (item: Item, filter: AttributeFilter) {
        calls += 1;
        return original.call(this, item, filter);
      };
      let jitRes, plainRes;
      try {
        jitRes = await jit
          .put({ id: "42", code: "A#1", other: "o", tags: ["t1", "t2"] })
          .go();
        plainRes = await plain
          .put({ id: "42", code: "A#1", other: "o", tags: ["t1", "t2"] })
          .go();
      } finally {
        compiled.fromDocument = original;
      }
      expect(calls).to.be.greaterThan(0);
      expectSame({
        actual: jitRes.data,
        expected: plainRes.data,
        label: "EC-05 put-echo parity",
      });

      expect(plainRes.data).to.deep.equal({
        id: "user#42",
        code: "pre#a#1",
        other: "o",
        tags: ["t1", "t2"],
      });
    });

    it("EC-07: collection query results format each record through the compiled path (service parity)", async () => {
      const e1def = registry.collectionMemberE1;
      const e2def = registry.collectionMemberE2;
      const item1 = new Entity(e1def.model, { table: TABLE })
        .put({ prop1: "p1", prop2: "a", prop3: "x1" })
        .params<PutParams>().Item;
      const item2 = new Entity(e2def.model, { table: TABLE })
        .put({ prop1: "p1", prop2: "b", prop3: "x2" })
        .params<PutParams>().Item;

      const mkService = (compile: boolean) => {
        const { client } = mockClient({
          query: () => ({ Items: [item1, item2] }),
        });
        return new Service(
          {
            e1: new Entity(e1def.model, { table: TABLE, compile }),
            e2: new Entity(e2def.model, { table: TABLE, compile }),
          },
          { client },
        );
      };
      const jitSvc = mkService(true);
      const plainSvc = mkService(false);
      const compiled1 = getCompiled({
        entity: jitSvc.entities.e1,
        label: "EC-07 e1",
      });
      getCompiled({ entity: jitSvc.entities.e2, label: "EC-07 e2" });

      let calls = 0;
      const original = compiled1.fromDocument;
      compiled1.fromDocument = function (item: Item, filter: AttributeFilter) {
        calls += 1;
        return original.call(this, item, filter);
      };
      let jitRes, plainRes;
      try {
        jitRes = await jitSvc.collections.col({ prop1: "p1" }).go();
        plainRes = await plainSvc.collections.col({ prop1: "p1" }).go();
      } finally {
        compiled1.fromDocument = original;
      }
      expect(calls).to.be.greaterThan(0);
      expectSame({
        actual: jitRes.data,
        expected: plainRes.data,
        label: "EC-07 collection parity",
      });
      expect(plainRes.data, "oracle sanity").to.deep.equal({
        e1: [{ prop1: "p1", prop2: "a", prop3: "x1" }],
        e2: [{ prop1: "p1", prop2: "b", prop3: "x2" }],
      });
    });
  });

  describe("E. behavior parity — top-level remap & scalars", () => {
    it("EC-11: top-level key order is the stored item's key order in both paths", () => {
      const item = {
        s: "sv",
        anyv: { a: 1 },
        'f"\\\n${y}': "w",
        num: 7,
        pk: "kp",
        zero_f: "z",
        bool: false,
        en: "TWO",
        storeLocationId: "junk-unmodeled",
      };
      const { oracle, actual } = expectParity({
        name: "orderRemapTorture",
        item,
        label: "EC-11",
      });
      // "0" sorts first because integer-like keys always do
      expect(Object.keys(oracle)).to.deep.equal([
        "0",
        "s",
        "anyv",
        'we"ird\n${x}',
        "num",
        "bool",
        "en",
      ]);
      expect(Object.keys(actual)).to.deep.equal(Object.keys(oracle));
    });

    it("EC-11/EC-30: nested map key order is schema property order in BOTH paths (exact parity)", () => {
      const p = pair("containerTorture");
      const compiled = getCompiled({ entity: p.jit, label: "EC-11-nested" });
      const item = {
        m: { st: new Set([2, 1]), a_f: "A", innerAny: 9, ls: [{ q_f: "Q" }] },
      };
      const out = compiled.fromDocument(item, null);
      const oracle = interpret({ entity: p.plain, item, config: {} });
      expect(
        keysOf(oracle.m),
        "oracle sanity: interpreted nested order is schema order",
      ).to.deep.equal(["alias", "ls", "innerAny", "st"]);
      expect(keysOf(out.m)).to.deep.equal(keysOf(oracle.m));
      expectSame({ actual: out, expected: oracle, label: "EC-30 parity" });
    });

    it("EC-12: unmodeled fields named like Object.prototype members keep their legacy mapping in both paths", () => {
      const item = {
        s: "v",
        constructor: "evil",
        hasOwnProperty: "evil2",
        toString: "evil3",
      };
      const { oracle } = expectParity({
        name: "containerTorture",
        item,
        label: "EC-12",
      });
      expect(Object.keys(oracle)).to.deep.equal([
        "s",
        "function Object() { [native code] }",
        "function hasOwnProperty() { [native code] }",
        "function toString() { [native code] }",
      ]);
    });

    it("EC-12b: an item of only proto-named keys is not empty, so {Attributes} stays an object in both paths", () => {
      const item = {
        constructor: "c",
        toString: "t",
        valueOf: "v",
        hasOwnProperty: "h",
      };
      const { oracle } = expectParity({
        name: "containerTorture",
        item,
        label: "EC-12b",
      });
      expect(Object.keys(oracle)).to.deep.equal([
        "function Object() { [native code] }",
        "function toString() { [native code] }",
        "function valueOf() { [native code] }",
        "function hasOwnProperty() { [native code] }",
      ]);

      const p = pair("containerTorture");
      const viaPlain = p.plain.parse({ Attributes: { constructor: "evil" } });
      const viaJit = p.jit.parse({ Attributes: { constructor: "evil" } });
      expect(viaPlain.data).to.deep.equal({
        "function Object() { [native code] }": "evil",
      });
      expectSame({
        actual: viaJit.data,
        expected: viaPlain.data,
        label: "EC-12b parse",
      });
    });

    it("EC-10: inherited and non-enumerable properties are ignored in both paths", () => {
      const item = Object.create({ s: "inherited" });
      Object.defineProperty(item, "l", { value: ["x"], enumerable: false });
      item.n = 1;
      const { oracle } = expectParity({
        name: "containerTorture",
        item,
        label: "EC-10",
      });
      expect(oracle).to.deep.equal({ n: 1 });
    });

    it("EC-14: injection-probe attribute names/fields round-trip inertly through generated code", () => {
      const p = pair("orderRemapTorture");
      const compiled = getCompiled({ entity: p.jit, label: "EC-14" });
      const item = { 'f"\\\n${y}': "inj", zero_f: "z0" };
      const out = compiled.fromDocument(item, null);
      const oracle = interpret({ entity: p.plain, item, config: {} });
      expect(oracle).to.deep.equal({ 0: "z0", 'we"ird\n${x}': "inj" });
      expectSame({ actual: out, expected: oracle, label: "EC-14 parity" });
    });

    it("T5: whitespace-bearing field names (\\r, \\t, space) round-trip identically", () => {
      const { oracle } = expectParity({
        name: "whitespaceFields",
        item: { "car\rriage": "cr", "ta\tb": "tb", "with space": "sp" },
        label: "T5",
      });
      expect(oracle).to.deep.equal({ cr: "cr", tab: "tb", sp: "sp" });
    });

    it("EC-15: attribute-name/field collision (legal declaration order) remaps by FIELD", () => {
      expectParity({
        name: "collisionLegal",
        item: { x: "vx", x2: "vx2" },
        label: "EC-15",
      });
      const { oracle } = expectParity({
        name: "collisionLegal",
        item: { x: "vx", x2: "vx2" },
        label: "EC-15b",
      });
      expect(
        oracle,
        "pinned: field x → attr a, field x2 → attr x",
      ).to.deep.equal({ a: "vx", x: "vx2" });
    });

    it("EC-16: scalar key-present-undefined keeps its key with an undefined value", () => {
      const { oracle, actual } = expectParity({
        name: "containerTorture",
        item: { s: undefined, n: 1 },
        label: "EC-16",
      });
      expect(hasOwn({ o: oracle, k: "s" })).to.equal(true);
      expect(hasOwn({ o: actual, k: "s" })).to.equal(true);
      expect(actual).to.deep.equal({ s: undefined, n: 1 });
    });

    it("EC-17: falsy values (0, '', false, null, NaN, -0) pass through untouched", () => {
      const { actual } = expectParity({
        name: "orderRemapTorture",
        item: { num: NaN, bool: false, s: "", anyv: null },
        label: "EC-17a",
      });
      expect(Number.isNaN(actual.num)).to.equal(true);
      const r2 = expectParity({
        name: "containerTorture",
        item: { n: -0, s: "" },
        label: "EC-17b",
      });
      expect(Object.is(r2.actual.n, -0), "-0 must survive").to.equal(true);
      expect(r2.actual.s).to.equal("");
    });

    it("EC-25: no cast/validate on read — out-of-enum and mistyped scalars pass through", () => {
      const { actual } = expectParity({
        name: "orderRemapTorture",
        item: { en: "ZZZ", s: 123, num: "not-a-number", bool: "yes" },
        label: "EC-25",
      });
      expect(actual.en).to.equal("ZZZ");
      expect(actual.s).to.equal(123);
      expect(actual.num).to.equal("not-a-number");
      expect(actual.bool).to.equal("yes");
    });

    it("EC-26: any/custom attributes are pure passthrough incl. object identity", () => {
      const p = pair("orderRemapTorture");
      const compiled = getCompiled({ entity: p.jit, label: "EC-26" });
      const anyObj = { deep: new Set([1]), d: new Date(0) };
      const out = compiled.fromDocument({ anyv: anyObj }, null);
      expect(out.anyv, "same reference, no clone").to.equal(anyObj);
      const oracle = interpret({
        entity: p.plain,
        item: { anyv: anyObj },
        config: {},
      });
      expect(oracle.anyv).to.equal(anyObj);
    });

    it("EC-27/EC-28: template fixings via bound unformat closures — pinned interpreted outputs (probed)", () => {
      const cases = [
        [
          { pk: "USER#42", sk: "PRE#A#1#POST", other: "o" },
          { id: "USER#42", code: "PRE#A#1", other: "o" },
        ],
        [{ sk: "pre#a#1#post" }, { code: "pre#a#1" }],
        [{ sk: "PO" }, { code: "PO" }],
        [{ sk: 5 }, { code: 5 }],
        [{ pk: "USER#" }, { id: "" }],
        [{ sk: "#POST" }, { code: "" }],
        [{ sk: "xx#POST" }, { code: "xx" }],
        [{ sk: "PRE#abc" }, { code: "PRE#abc" }],
      ];
      for (const [item, pinned] of cases) {
        const { oracle, actual } = expectParity({
          name: "templateTorture",
          item,
          label: `EC-28 ${show(item)}`,
        });
        expect(
          oracle,
          `oracle drift for ${show(
            item,
          )} — interpreted behavior changed, re-pin`,
        ).to.deep.equal(pinned);
        expectSame({
          actual,
          expected: pinned,
          label: `EC-28 pinned ${show(item)}`,
        });
      }
    });

    it("EC-29: hidden top-level scalar is absent (no own key) in both paths", () => {
      const { actual } = expectParity({
        name: "hiddenProjection",
        item: { visible: "v", hidS: "secret" },
        label: "EC-29",
      });
      expect(hasOwn({ o: actual, k: "hidS" })).to.equal(false);
      expect(actual.visible).to.equal("v");
    });
  });

  describe("F. behavior parity — containers (maps & lists)", () => {
    it("EC-30: nested map — alias remap, hidden children dropped, unknown nested keys dropped, falsy kept", () => {
      const item = {
        m: {
          a_f: "",
          hidStr: "gone",
          unknown_nested: "dropped",
          innerAny: 0,
          ls: [{ q_f: "Q", junk: 1 }],
        },
      };
      const { oracle, actual } = expectParity({
        name: "containerTorture",
        item,
        label: "EC-30",
      });
      expect(oracle.m).to.deep.equal({
        alias: "",
        ls: [{ q: "Q" }],
        innerAny: 0,
      });
      expect(hasOwn({ o: actual.m, k: "hidStr" })).to.equal(false);
      expect(hasOwn({ o: actual.m, k: "unknown_nested" })).to.equal(false);
    });

    it("EC-31: map key-present-undefined keeps its key with an undefined value", () => {
      const { oracle, actual } = expectParity({
        name: "containerTorture",
        item: { m: undefined, s: "x" },
        label: "EC-31",
      });
      expect(hasOwn({ o: oracle, k: "m" })).to.equal(true);
      expect(hasOwn({ o: actual, k: "m" })).to.equal(true);
      expect(actual).to.deep.equal({ m: undefined, s: "x" });
    });

    it("EC-33: map value of wrong type is silently mangled, not rejected (pinned fixtures)", () => {
      let r = expectParity({
        name: "containerTorture",
        item: { m: "abc" },
        label: "EC-33 m:'abc'",
      });
      expect(r.oracle).to.deep.equal({ m: {} });
      r = expectParity({
        name: "containerTorture",
        item: { m: ["q", "r"] },
        label: "EC-33 m:[..]",
      });
      expect(r.oracle).to.deep.equal({ m: {} });

      r = expectParity({
        name: "mapIndexFields",
        item: { m: "qr" },
        label: "EC-33 midx m:'qr'",
      });
      expect(r.oracle).to.deep.equal({ m: { zero: "q", len: 2 } });
      r = expectParity({
        name: "mapIndexFields",
        item: { m: ["q", "r"] },
        label: "EC-33 midx m:[..]",
      });
      expect(r.oracle).to.deep.equal({ m: { zero: "q", len: 2 } });
      r = expectParity({
        name: "mapIndexFields",
        item: { m: 5 },
        label: "EC-33 midx m:5",
      });
      expect(r.oracle).to.deep.equal({ m: {} });
      r = expectParity({
        name: "mapIndexFields",
        item: { m: true },
        label: "EC-33 midx m:true",
      });
      expect(r.oracle).to.deep.equal({ m: {} });
    });

    it("EC-35: list key-present-undefined is coerced to []", () => {
      const { oracle, actual } = expectParity({
        name: "containerTorture",
        item: { l: undefined, lm: undefined },
        label: "EC-35",
      });
      expect(oracle).to.deep.equal({ l: [], lm: [] });
      expect(actual).to.deep.equal({ l: [], lm: [] });
    });

    it("EC-36: proper scalar array round-trips identically (null kept)", () => {
      const { oracle, actual } = expectParity({
        name: "containerTorture",
        item: { l: ["x", "y", null] },
        label: "EC-36",
      });
      expect(oracle.l).to.deep.equal(["x", "y", null]);
      expect(actual.l).to.deep.equal(["x", "y", null]);
    });

    it("EC-36b: undefined and missing elements of container lists are skipped in both paths", () => {
      const dense = { lm: [{ q: "a" }, { q: "b" }] };
      expectParity({
        name: "containerTorture",
        item: dense,
        label: "EC-36b dense",
      });

      const sparse = { lm: [{ q: "a" }, , undefined, { q: "b" }] }; // eslint-disable-line no-sparse-arrays
      expect(
        expectParity({
          name: "containerTorture",
          item: sparse,
          label: "EC-36b sparse",
        }).oracle.lm,
      ).to.deep.equal([{ q: "a" }, { q: "b" }]);

      const lsetSparse = { lset: [new Set(["a"]), undefined] };
      expect(
        expectParity({
          name: "containerTorture",
          item: lsetSparse,
          label: "EC-36b lset",
        }).oracle.lset,
      ).to.deep.equal([["a"]]);
    });

    it("EC-37: scalar lists are rebuilt by iteration in both paths (coercion and compaction)", () => {
      let r = expectParity({
        name: "containerTorture",
        item: { l: "abc" },
        label: "EC-37 string",
      });
      expect(r.actual.l).to.deep.equal(["a", "b", "c"]);

      r = expectParity({
        name: "containerTorture",
        item: { l: new Set(["p", "q"]) },
        label: "EC-37 set",
      });
      expect(r.actual.l).to.deep.equal(["p", "q"]);

      const sparse = ["x", , "y", undefined, null]; // eslint-disable-line no-sparse-arrays
      r = expectParity({
        name: "containerTorture",
        item: { l: sparse },
        label: "EC-37 sparse",
      });
      expect(r.actual.l).to.deep.equal(["x", "y", null]);
      expect(r.actual.l).to.not.equal(sparse);

      for (const value of [null, 5, { a: 1 }]) {
        const { cErr } = expectThrowParity({
          name: "containerTorture",
          item: { l: value },
          label: `EC-37 l:${JSON.stringify(value)}`,
        });
        expect(cErr.message).to.equal("values is not iterable");
      }
    });

    it("EC-38: deep composition — list<map> remap, set-in-list conversion", () => {
      let r = expectParity({
        name: "containerTorture",
        item: { m: { ls: [{ q_f: "deep" }] } },
        label: "EC-38 nest",
      });
      expect(r.oracle).to.deep.equal({ m: { ls: [{ q: "deep" }] } });
      r = expectParity({
        name: "containerTorture",
        item: { lset: [new Set(["a", "b"])] },
        label: "EC-38 lset",
      });
      expect(r.oracle).to.deep.equal({ lset: [["a", "b"]] });
    });

    it("EC-34/EC-47: fresh output objects, deep-frozen input formats safely, input never mutated", () => {
      const p = pair("containerTorture");
      const compiled = getCompiled({ entity: p.jit, label: "EC-34" });
      const innerAny = Object.freeze({ z: 1 });
      const item = Object.freeze({
        s: "a",
        m: Object.freeze({
          a_f: "A",
          innerAny,
          ls: Object.freeze([Object.freeze({ q_f: "Q" })]),
        }),
        l: Object.freeze(["x"]),
      });
      const out = compiled.fromDocument(item, null);
      const oracle = interpret({ entity: p.plain, item, config: {} });
      expectSame({ actual: out, expected: oracle, label: "EC-34 parity" });
      expect(out).to.not.equal(item);
      expect(out.m, "map output must be a fresh object").to.not.equal(item.m);
      expect(
        read({ from: out, path: ["m", "innerAny"] }),
        "any children keep input references",
      ).to.equal(innerAny);

      expect(out.l, "lists are always fresh arrays").to.not.equal(item.l);
      expect(oracle.l).to.not.equal(item.l);
    });
  });

  describe("G. behavior parity — sets", () => {
    it("EC-39: fromDDBSet duck-typing through the full formatter (each input shape)", () => {
      let r = expectParity({
        name: "containerTorture",
        item: { topSet: new Set(["a", "b"]) },
        label: "EC-39 native",
      });
      expect(r.oracle).to.deep.equal({ topSet: ["a", "b"] });
      r = expectParity({
        name: "containerTorture",
        item: { topSet: new DynamoDBSet(["a", "b"], "string") },
        label: "EC-39 ddbset",
      });
      expect(r.oracle).to.deep.equal({ topSet: ["a", "b"] });
      r = expectParity({
        name: "containerTorture",
        item: { topSet: { wrapperName: "Set", values: ["x", "y"] } },
        label: "EC-39 wrapper",
      });
      expect(r.oracle).to.deep.equal({ topSet: ["x", "y"] });
      r = expectParity({
        name: "containerTorture",
        item: { topSet: "zz" },
        label: "EC-39 string",
      });
      expect(r.oracle).to.deep.equal({ topSet: "zz" });
      r = expectParity({
        name: "containerTorture",
        item: { topSet: 7 },
        label: "EC-39 number",
      });
      expect(r.oracle).to.deep.equal({ topSet: 7 });
    });

    it("EC-39: arrays and plain objects pass through a set attribute by REFERENCE", () => {
      const p = pair("containerTorture");
      const compiled = getCompiled({ entity: p.jit, label: "EC-39-identity" });
      const arr = ["k"];
      expect(compiled.fromDocument({ topSet: arr }, null).topSet).to.equal(arr);
      expect(
        interpret({ entity: p.plain, item: { topSet: arr }, config: {} })
          .topSet,
      ).to.equal(arr);
      const obj = { foo: 1 };
      expect(compiled.fromDocument({ topSet: obj }, null).topSet).to.equal(obj);
      expect(
        interpret({ entity: p.plain, item: { topSet: obj }, config: {} })
          .topSet,
      ).to.equal(obj);
    });

    it("EC-42: set key-present-undefined keeps its key with an undefined value", () => {
      const { oracle, actual } = expectParity({
        name: "containerTorture",
        item: { topSet: undefined, s: "x" },
        label: "EC-42",
      });
      expect(hasOwn({ o: oracle, k: "topSet" })).to.equal(true);
      expect(actual).to.deep.equal({ topSet: undefined, s: "x" });
    });

    it("EC-43: hidden sets are pruned everywhere (nested + top-level) since #580", () => {
      const item = {
        m: {
          a_f: "A",
          hidStr: "H",
          hidSet: new Set(["a"]),
          st: new Set([1, 2]),
        },
        hidTopSet: new Set(["x"]),
        topSet: new Set(["y"]),
      };
      const { oracle, actual } = expectParity({
        name: "containerTorture",
        item,
        label: "EC-43",
      });

      expect(oracle.m).to.deep.equal({ alias: "A", st: [1, 2] });
      expect(hasOwn({ o: oracle, k: "hidTopSet" })).to.equal(false);
      expect(hasOwn({ o: actual.m, k: "hidSet" }), "nested pruned").to.equal(
        false,
      );
      expect(
        hasOwn({ o: actual, k: "hidTopSet" }),
        "top-level pruned",
      ).to.equal(false);

      const r2 = expectParity({
        name: "hiddenProjection",
        item: { m: { x: "x", hs: new Set(["a"]) } },
        label: "EC-43b",
      });
      expect(r2.oracle.m).to.deep.equal({ x: "x" });
    });

    it("EC-49: BigInt values pass through set and any attributes", () => {
      const { actual } = expectParity({
        name: "containerTorture",
        item: { topSet: 10n, anyv: 10n },
        label: "EC-49",
      });
      expect(actual.topSet).to.equal(10n);
      expect(actual.anyv).to.equal(10n);
    });
  });

  describe("H. hidden sweep & returnAttributes filtering", () => {
    it("EC-45: hidden top-level attributes of every type are omitted; visible ones survive", () => {
      const item = {
        visible: "v",
        zero_f: "z",
        hidS: "s",
        hidL: ["a"],
        hidM: { x: "x" },
        hidSet: new Set(["s"]),
      };
      const { oracle, actual } = expectParity({
        name: "hiddenProjection",
        item,
        label: "EC-45",
      });
      expect(Object.keys(oracle).sort()).to.deep.equal(["0", "visible"]);
      expect(Object.keys(actual).sort()).to.deep.equal(["0", "visible"]);
    });

    it("EC-45: hidden beats an explicit attributes filter naming the hidden attribute", () => {
      const { actual } = expectParity({
        name: "hiddenProjection",
        item: { visible: "v", hidS: "s" },
        config: { attributes: ["hidS"] },
        label: "EC-45-filter",
      });
      expect(actual).to.deep.equal({});
    });

    it("returnAttributes Set prunes identifiers, key composites and unrequested attributes", () => {
      const p = pair("collectionMemberE1");
      const compiled = getCompiled({
        entity: p.jit,
        label: "returnAttributes",
      });
      const full = p.plain
        .put({ prop1: "p1", prop2: "a", prop3: "x1" })
        .params<PutParams>().Item;

      const out = compiled.fromDocument(full, new Set(["prop3"]));
      expect(out).to.deep.equal({ prop3: "x1" });
      const oracle = interpret({
        entity: p.plain,
        item: full,
        config: { attributes: ["prop3"] },
      });
      expectSame({
        actual: out,
        expected: oracle,
        label: "returnAttributes parity",
      });
    });

    it("EC-46: integer-like attribute name '0' sorts first in both paths (JS own-key order)", () => {
      const { oracle, actual } = expectParity({
        name: "hiddenProjection",
        item: { visible: "v", zero_f: "z" },
        label: "EC-46",
      });
      expect(Object.keys(oracle)[0]).to.equal("0");
      expect(Object.keys(actual)[0]).to.equal("0");
    });
  });

  describe("I. read counts on hostile inputs (EC-48)", () => {
    function countingItem() {
      let topReads = 0;
      let nestedReads = 0;
      const item: Item = {};
      Object.defineProperty(item, "s", {
        enumerable: true,
        get() {
          topReads += 1;
          return "sv";
        },
      });
      const inner = {};
      Object.defineProperty(inner, "x", {
        enumerable: true,
        get() {
          nestedReads += 1;
          return "xv";
        },
      });
      item.m = inner;
      return { item, reads: () => ({ topReads, nestedReads }) };
    }

    it("interpreted invariant (passes today by design): 1 top-level read, 2 nested reads", () => {
      const p = pair("readCounts");
      const { item, reads } = countingItem();
      const out = interpret({ entity: p.plain, item, config: {} });
      expect(out).to.deep.equal({ s: "sv", m: { x: "xv" } });
      expect(reads()).to.deep.equal({ topReads: 1, nestedReads: 2 });
    });

    it("compiled: exactly 1 top-level read; nested reads 1..2 (deviation from 2 must be deliberate — EC-48)", () => {
      const p = pair("readCounts");
      const compiled = getCompiled({ entity: p.jit, label: "EC-48" });
      const { item, reads } = countingItem();
      const out = compiled.fromDocument(item, null);
      expectSame({
        actual: out,
        expected: { s: "sv", m: { x: "xv" } },
        label: "EC-48 output",
      });
      const r = reads();
      expect(r.topReads, "top-level read exactly once").to.equal(1);
      expect(
        r.nestedReads,
        "nested read 1 (temp-cached) or 2 (interpreted-parity)",
      ).to.be.within(1, 2);
    });
  });

  describe("J. error parity — raw TypeErrors and the formatResponse wrap (EC-32/33/36/37/40/41/56)", () => {
    it("EC-32: map value null throws with the identical TypeError message", () => {
      expectThrowParity({
        name: "containerTorture",
        item: { m: null },
        label: "EC-32",
      });
    });

    it("EC-37: non-iterable list values — list<map> throws identically (still loops)", () => {
      expectThrowParity({
        name: "containerTorture",
        item: { lm: 5 },
        label: "EC-37 lm:5",
      });
      expectThrowParity({
        name: "containerTorture",
        item: { lm: {} },
        label: "EC-37 lm:{}",
      });
    });

    it("EC-36: null element in a list of maps throws identically", () => {
      expectThrowParity({
        name: "containerTorture",
        item: { lm: [null] },
        label: "EC-36 lm:[null]",
      });
    });

    it("EC-41: null-prototype object in a set attribute throws; in a map attribute it succeeds", () => {
      expectThrowParity({
        name: "containerTorture",
        item: { topSet: Object.create(null) },
        label: "EC-41 set",
      });
      const mapVal = Object.create(null);
      mapVal.a_f = "A";
      expectParity({
        name: "containerTorture",
        item: { m: mapVal },
        label: "EC-41 map ok",
      });
    });

    it("EC-40: {wrapperName:'Set'} without iterable values throws identically", () => {
      expectThrowParity({
        name: "containerTorture",
        item: { topSet: { wrapperName: "Set" } },
        label: "EC-40",
      });
    });

    it("T3: native Set duck-typed as {wrapperName:'Set'} throws identically (wrapperName checked first)", () => {
      const hybrid = () =>
        Object.assign(new Set(["a", "b"]), { wrapperName: "Set" });
      const { iErr } = expectThrowParity({
        name: "containerTorture",
        item: { topSet: hybrid() },
        label: "T3",
      });
      expect(iErr.message).to.equal("value.values is not iterable");
    });

    it("EC-56: through entity.parse both paths wrap as ElectroError 4001 with identical message and cause", () => {
      const p = pair("containerTorture");
      getCompiled({ entity: p.jit, label: "EC-56" });
      const plainErr = captureError(() =>
        p.plain.parse({ Attributes: { m: null } }),
      );
      const jitErr = captureError(() =>
        p.jit.parse({ Attributes: { m: null } }),
      );
      expect(plainErr, "oracle must throw").to.not.equal(null);
      expect(jitErr, "compiled must throw").to.not.equal(null);
      if (plainErr === null || jitErr === null) {
        throw new Error("both paths must throw");
      }
      expect(jitErr.code).to.equal(4001);
      expect(plainErr.code).to.equal(4001);
      expect(jitErr.message).to.equal(plainErr.message);
      expect(
        jitErr.cause && jitErr.cause.message,
        "err.cause carries the raw TypeError",
      ).to.equal(plainErr.cause && plainErr.cause.message);
    });
  });

  describe("K. getter-less watchers format as ordinary attributes (#578 method-aware watch)", () => {
    function ownKeys(out: Item): Item {
      const res: Item = {};
      for (const k of Object.keys(out)) res[k] = out[k];
      return res;
    }

    it("getterlessWatchers model is ELIGIBLE and compiles", () => {
      getCompiled({
        entity: pair("getterlessWatchers").jit,
        label: "watch-eligible",
      });
    });

    it("watched present but watchers absent → no watcher keys conjured (W1)", () => {
      const { oracle, actual } = expectParity({
        name: "getterlessWatchers",
        item: { a: "av" },
        label: "W1",
      });
      expect(ownKeys(oracle)).to.deep.equal({ a: "av" });
      expect(hasOwn({ o: actual, k: "wS" }), "no phantom watcher key").to.equal(
        false,
      );
      expect(
        hasOwn({ o: actual, k: "wStar" }),
        "no phantom watch:'*'",
      ).to.equal(false);
    });

    it("empty item → empty result (no watch:'*' artifacts) (W2)", () => {
      const { oracle } = expectParity({
        name: "getterlessWatchers",
        item: {},
        label: "W2",
      });
      expect(ownKeys(oracle)).to.deep.equal({});
    });

    it("watcher present in item keeps its stored value (W3)", () => {
      const { oracle } = expectParity({
        name: "getterlessWatchers",
        item: { a: "av", wS: "stored" },
        label: "W3",
      });
      expect(oracle.wS).to.equal("stored");
    });

    it("watcher present while watched absent is formatted normally (W4)", () => {
      const { oracle } = expectParity({
        name: "getterlessWatchers",
        item: { wS: "only" },
        label: "W4",
      });
      expect(ownKeys(oracle)).to.deep.equal({ wS: "only" });
    });

    it("watched present-with-undefined does not conjure watchers (W5)", () => {
      const { oracle, actual } = expectParity({
        name: "getterlessWatchers",
        item: { a: undefined },
        label: "W5",
      });
      expect(hasOwn({ o: oracle, k: "a" }), "undefined 'a' kept").to.equal(
        true,
      );
      expect(hasOwn({ o: actual, k: "a" })).to.equal(true);
      expect(hasOwn({ o: oracle, k: "wS" }), "no watcher conjured").to.equal(
        false,
      );
      expect(hasOwn({ o: actual, k: "wS" })).to.equal(false);
    });

    it("multi-watch attribute is not conjured when a watched attr is present (W6)", () => {
      const { oracle } = expectParity({
        name: "getterlessWatchers",
        item: { b: "bv" },
        label: "W6",
      });
      expect(ownKeys(oracle)).to.deep.equal({ b: "bv" });
    });

    it("unrelated attribute surfaces alone, no watch:'*' artifact (W7)", () => {
      const { oracle } = expectParity({
        name: "getterlessWatchers",
        item: { id: "1" },
        label: "W7",
      });
      expect(Object.keys(oracle).sort()).to.deep.equal(["id"]);
    });

    it("stored list/set watchers format through their type machinery (W8)", () => {
      const { oracle, actual } = expectParity({
        name: "getterlessWatchers",
        item: { a: "av", wL: ["x"], wSet: new Set(["s"]) },
        label: "W8",
      });
      expect(oracle.wL).to.deep.equal(["x"]);
      expect(oracle.wSet).to.deep.equal(["s"]);
      expect(actual.wSet).to.deep.equal(["s"]);
    });

    it("hidden watched attribute is pruned and its getter-less watcher is not conjured (W9)", () => {
      const { oracle, actual } = expectParity({
        name: "hiddenWatched",
        item: { h: "hv" },
        label: "W9",
      });
      expect(ownKeys(oracle)).to.deep.equal({});
      expect(hasOwn({ o: actual, k: "h" }), "hidden pruned").to.equal(false);
      expect(hasOwn({ o: actual, k: "wOfH" }), "watcher not conjured").to.equal(
        false,
      );
    });

    it("EC-24: nested watch without get is inert AND eligible", () => {
      getCompiled({ entity: pair("nestedWatchNoGet").jit, label: "EC-24" });
      const { oracle } = expectParity({
        name: "nestedWatchNoGet",
        item: { m: { a: "A" } },
        label: "EC-24",
      });
      expect(oracle).to.deep.equal({ m: { a: "A" } });
    });

    it("fix #2: a watcher watching a watch:'*' attribute is NEVER triggered by its presence (phantom key)", () => {
      getCompiled({ entity: pair("watcherOfWatchAll").jit, label: "fix2" });

      let r = expectParity({
        name: "watcherOfWatchAll",
        item: { star: "S" },
        label: "fix2 star-only",
      });
      expect(hasOwn({ o: r.oracle, k: "w" }), "oracle: no phantom w").to.equal(
        false,
      );
      expect(
        hasOwn({ o: r.actual, k: "w" }),
        "compiled: no phantom w",
      ).to.equal(false);
      expect(hasOwn({ o: r.actual, k: "star" })).to.equal(true);
      r = expectParity({
        name: "watcherOfWatchAll",
        item: { star: "S", w: "W" },
        label: "fix2 both",
      });
      expect(r.actual.w).to.equal("W");
      r = expectParity({
        name: "watcherOfWatchAll",
        item: {},
        label: "fix2 empty",
      });
      expect(ownKeys(r.oracle)).to.deep.equal({});
      r = expectParity({
        name: "watcherOfWatchAll",
        item: { w: "W" },
        label: "fix2 w-only",
      });
      expect(ownKeys(r.oracle)).to.deep.equal({ w: "W" });
    });

    it("ineligible gettered entities still construct and format via interpreted fallback", () => {
      const p = pair("getterWatcherTorture");
      expectNotCompiled({ entity: p.jit, label: "gettered-fallback" });
      const out = p.jit.parse({ Attributes: { a: "raw" } });
      expect(
        read({ from: out.data, path: ["a"] }),
        "interpreted getter runs",
      ).to.equal("raw+A");
    });
  });

  describe("L. differential fuzz (seeded, deterministic)", () => {
    const N = 500;
    const SEED = 0xe1ec720;

    const stringPool = [
      "",
      "a",
      "A",
      "user#42",
      "USER#42",
      "PRE#A#1#POST",
      "pre#a#1#post",
      "#POST",
      "PO",
      "0",
      "line\nbreak",
      'q"uo\\te',
      "π🙂",
      "car\rriage",
      "ta\tb",
      " ",
      "\uD800",
    ];
    const numberPool = [
      0,
      -0,
      1,
      -1.5,
      NaN,
      Infinity,
      -Infinity,
      9007199254740992,
      0.1,
    ];
    const junkPool = [null, true, false, 0, "", "zz", 42];

    // one stored field of a generated item, and what to put in it
    type FieldSpec = {
      field: string;
      kind: string;
      itemKind?: string;
      children?: FieldSpec[];
    };

    type GenScalarOptions = {
      rng: Random;
      kind: string;
    };

    function genScalar(options: GenScalarOptions): unknown {
      const { rng, kind } = options;
      if (rng() < 0.12) return pick({ rng, arr: junkPool });
      switch (kind) {
        case "string":
        case "enum":
          return pick({ rng, arr: stringPool });
        case "number":
          return pick({ rng, arr: numberPool });
        case "boolean":
          return rng() < 0.5;
        default:
          return pick({ rng, arr: junkPool });
      }
    }

    type GenListOptions = {
      rng: Random;
      hostile: boolean;
      spec?: FieldSpec;
    };

    function genList(options: GenListOptions): unknown {
      const { rng, hostile, spec } = options;
      const scalar = !(spec && spec.itemKind);
      const roll = rng();
      if (!scalar) {
        if (hostile && roll < 0.04) return pick({ rng, arr: [5, null, {}] });
        if (roll < 0.12) return pick({ rng, arr: stringPool });
        if (roll < 0.2)
          return new Set([
            pick({ rng, arr: stringPool }),
            pick({ rng, arr: stringPool }),
          ]);
      }
      if (roll < 0.24) return [];
      const len = Math.floor(rng() * 4);
      const arr: unknown[] = [];
      const element = (): unknown => {
        if (spec && spec.itemKind === "map")
          return genMapValue({ rng, fields: spec.children || [], hostile });
        if (spec && spec.itemKind === "set") return genSet({ rng, hostile });
        return pick({ rng, arr: stringPool });
      };
      for (let i = 0; i < len; i++) {
        if (rng() < 0.2) arr.push(null);
        else arr.push(element());
      }
      return arr;
    }

    type GenSetOptions = {
      rng: Random;
      hostile: boolean;
    };

    function genSet(options: GenSetOptions): unknown {
      const { rng, hostile } = options;
      const roll = rng();
      if (hostile && roll < 0.03) return { wrapperName: "Set" };
      if (hostile && roll < 0.05)
        return Object.assign(new Set([pick({ rng, arr: stringPool })]), {
          wrapperName: "Set",
        });
      if (roll < 0.1) return new Set();
      if (roll < 0.2) return new Set([pick({ rng, arr: stringPool })]);
      if (roll < 0.35)
        return {
          wrapperName: "Set",
          values: [
            pick({ rng, arr: stringPool }),
            pick({ rng, arr: stringPool }),
          ],
        };
      if (roll < 0.45)
        return new DynamoDBSet(
          [pick({ rng, arr: stringPool }) || "x"],
          "string",
        );
      if (roll < 0.5) return new DynamoDBSet([], "string");
      if (roll < 0.6) return [pick({ rng, arr: stringPool })];
      if (roll < 0.65) return [];
      if (roll < 0.75) return { foo: 1 };
      return pick({ rng, arr: ["zz", 7, null] });
    }

    function genAny(rng: Random): unknown {
      return pick<unknown>({
        rng,
        arr: [
          { a: 1 },
          [1, 2],
          new Set([1]),
          "s",
          7,
          null,
          10n,
          { nested: { deep: [true] } },
        ],
      });
    }

    type GenMapValueOptions = {
      rng: Random;
      fields: FieldSpec[];
      hostile: boolean;
    };

    function genMapValue(options: GenMapValueOptions): unknown {
      const { rng, fields, hostile } = options;
      const roll = rng();
      if (hostile && roll < 0.03) return null;
      if (roll < 0.15) return pick({ rng, arr: ["abc", ["q", "r"], 7, true] });
      if (roll < 0.19) return {};
      const obj: Item = {};
      for (const f of fields) {
        if (rng() < 0.6)
          obj[f.field] = genFieldValue({ rng, spec: f, hostile });
      }
      if (rng() < 0.3) obj.unknown_nested = "u";
      return obj;
    }

    type GenFieldValueOptions = {
      rng: Random;
      spec: FieldSpec;
      hostile: boolean;
    };

    function genFieldValue(options: GenFieldValueOptions): unknown {
      const { rng, spec, hostile } = options;
      if (rng() < 0.08) return undefined;
      switch (spec.kind) {
        case "list":
          return genList({ rng, hostile, spec });
        case "set":
          return genSet({ rng, hostile });
        case "map":
          return genMapValue({ rng, fields: spec.children || [], hostile });
        case "any":
          return genAny(rng);
        default:
          return genScalar({ rng, kind: spec.kind });
      }
    }

    const fieldSpecs: Record<string, FieldSpec[]> = {
      orderRemapTorture: [
        { field: "storeLocationId", kind: "string" },
        { field: "zero_f", kind: "string" },
        { field: 'f"\\\n${y}', kind: "string" },
        { field: "bool", kind: "boolean" },
        { field: "num", kind: "number" },
        { field: "en", kind: "enum" },
        { field: "s", kind: "string" },
        { field: "anyv", kind: "any" },
        { field: "id", kind: "string" },
        { field: "pk", kind: "string" },
        { field: "sk", kind: "string" },
        { field: "__edb_e__", kind: "string" },
        { field: "__edb_v__", kind: "string" },
        { field: "unknown_top", kind: "string" },
      ],
      containerTorture: [
        { field: "id", kind: "string" },
        { field: "s", kind: "string" },
        { field: "n", kind: "number" },
        {
          field: "m",
          kind: "map",
          children: [
            { field: "a_f", kind: "string" },
            { field: "hidStr", kind: "string" },
            { field: "hidSet", kind: "set" },
            {
              field: "ls",
              kind: "list",
              itemKind: "map",
              children: [{ field: "q_f", kind: "string" }],
            },
            { field: "innerAny", kind: "any" },
            { field: "st", kind: "set" },
          ],
        },
        { field: "l", kind: "list" },
        {
          field: "lm",
          kind: "list",
          itemKind: "map",
          children: [{ field: "q", kind: "string" }],
        },
        { field: "lset", kind: "list", itemKind: "set" },
        { field: "topSet", kind: "set" },
        { field: "hidTopSet", kind: "set" },
        { field: "anyv", kind: "any" },
        { field: "pk", kind: "string" },
        { field: "sk", kind: "string" },
        { field: "__edb_e__", kind: "string" },
        { field: "unknown_top", kind: "string" },
      ],
      templateTorture: [
        { field: "pk", kind: "string" },
        { field: "sk", kind: "string" },
        { field: "other", kind: "string" },
        { field: "__edb_e__", kind: "string" },
        { field: "unknown_top", kind: "string" },
      ],
      getterlessWatchers: [
        { field: "id", kind: "string" },
        { field: "a", kind: "string" },
        { field: "b", kind: "string" },
        { field: "wS", kind: "string" },
        { field: "wL", kind: "list" },
        {
          field: "wM",
          kind: "map",
          children: [{ field: "x", kind: "string" }],
        },
        { field: "wSet", kind: "set" },
        { field: "wAny", kind: "any" },
        { field: "wMulti", kind: "string" },
        { field: "wStar", kind: "string" },
        { field: "wStarL", kind: "list" },
        {
          field: "wStarM",
          kind: "map",
          children: [{ field: "x", kind: "string" }],
        },
        { field: "wStarSet", kind: "set" },
        { field: "unknown_top", kind: "string" },
      ],
    };

    type GenItemOptions = {
      rng: Random;
      specs: FieldSpec[];
      hostile: boolean;
    };

    function genItem(options: GenItemOptions): Item {
      const { rng, specs, hostile } = options;
      if (rng() < 0.03) return {};
      const chosen = specs.filter(() => rng() < 0.65);

      for (let i = chosen.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
      }
      const item: Item = {};
      for (const spec of chosen)
        item[spec.field] = genFieldValue({ rng, spec, hostile });
      return item;
    }

    for (const modelName of Object.keys(fieldSpecs)) {
      it(`${modelName}: ${N} seeded items — compiled === interpreted (values, own-key sets, thrown messages)`, () => {
        const p = pair(modelName);
        const compiled = getCompiled({
          entity: p.jit,
          label: `fuzz:${modelName}`,
        });
        const rng = mulberry32(SEED ^ modelName.length);
        const failures = [];
        for (let i = 0; i < N && failures.length < 3; i++) {
          const item = genItem({
            rng,
            specs: fieldSpecs[modelName],
            hostile: true,
          });
          let iOut: unknown, cOut: unknown, iErr: unknown, cErr: unknown;
          try {
            iOut = interpret({ entity: p.plain, item, config: {} });
          } catch (err) {
            iErr = err;
          }
          try {
            cOut = compiled.fromDocument(item, null);
          } catch (err) {
            cErr = err;
          }
          if (!!iErr !== !!cErr) {
            failures.push(
              `#${i}: throw mismatch (interpreted ${
                iErr ? `threw "${messageOf(iErr)}"` : "returned"
              }, compiled ${
                cErr ? `threw "${messageOf(cErr)}"` : "returned"
              }) item=${show(item)}`,
            );
            continue;
          }
          if (iErr) {
            continue;
          }
          const diffs: string[] = [];
          deepDiff({ a: cOut, b: iOut, at: "$", out: diffs, depth: 0 });
          if (diffs.length > 0) {
            failures.push(`#${i}: ${diffs.join("; ")} item=${show(item)}`);
          }
        }
        expect(
          failures,
          `fuzz divergences (seed ${SEED}):\n  ${failures.join("\n  ")}`,
        ).to.deep.equal([]);
      });

      it(`${modelName}: ${
        N / 2
      } seeded items with a random attributes filter — compiled === interpreted`, () => {
        const p = pair(modelName);
        const compiled = getCompiled({
          entity: p.jit,
          label: `fuzz-filter:${modelName}`,
        });
        const attributeNames = Object.keys(
          registry[modelName].model.attributes,
        );
        const rng = mulberry32((SEED ^ 0x51f7e6) + modelName.length);
        const failures = [];
        for (let i = 0; i < N / 2 && failures.length < 3; i++) {
          const item = genItem({
            rng,
            specs: fieldSpecs[modelName],
            hostile: true,
          });
          const attributes = attributeNames.filter(() => rng() < 0.4);
          const config = { attributes };
          let iOut: unknown, cOut: unknown, iErr: unknown, cErr: unknown;
          try {
            iOut = interpret({ entity: p.plain, item, config });
          } catch (err) {
            iErr = err;
          }
          try {
            cOut = compiled.fromDocument(item, filterOf(config));
          } catch (err) {
            cErr = err;
          }
          if (!!iErr !== !!cErr) {
            if (iErr && !cErr) {
              let cErrNoFilter;
              try {
                compiled.fromDocument(item, null);
              } catch (err) {
                cErrNoFilter = err;
              }
              if (cErrNoFilter) {
                continue;
              }
            }
            failures.push(
              `#${i}: throw mismatch (interpreted ${
                iErr ? `threw "${messageOf(iErr)}"` : "returned"
              }, compiled ${
                cErr ? `threw "${messageOf(cErr)}"` : "returned"
              }) attrs=${show(attributes)} item=${show(item)}`,
            );
            continue;
          }
          if (iErr) {
            continue;
          }
          const diffs: string[] = [];
          deepDiff({ a: cOut, b: iOut, at: "$", out: diffs, depth: 0 });
          if (diffs.length > 0) {
            failures.push(
              `#${i}: ${diffs.join("; ")} attrs=${show(attributes)} item=${show(
                item,
              )}`,
            );
          }
        }
        expect(
          failures,
          `filtered fuzz divergences (seed ${SEED}):\n  ${failures.join(
            "\n  ",
          )}`,
        ).to.deep.equal([]);
      });
    }
  });

  describe("M. compiled.source snapshots (test/snapshots/compile)", () => {
    const SNAP_DIR = path.resolve(__dirname, "snapshots", "compile");
    const SNAPSHOTS = [
      ["wide-flat", "orderRemapTorture"],
      ["nested-containers", "containerTorture"],
      ["sets-and-fixings", "setsAndFixings"],
      ["hidden-projection", "hiddenProjection"],
      ["getterless-watchers", "getterlessWatchers"],
    ];

    function headerLine(name: string): string {
      return `# compiled.source snapshot: ${name} — regenerate with UPDATE_SNAPSHOTS=1 npx mocha test/offline.compile.spec.ts, review the diff, commit`;
    }

    for (const [snapName, modelName] of SNAPSHOTS) {
      it(`${snapName}.txt matches compiled.source of ${modelName}`, () => {
        const compiled = getCompiled({
          entity: pair(modelName).jit,
          label: `snapshot:${snapName}`,
        });
        const file = path.join(SNAP_DIR, `${snapName}.txt`);
        if (process.env.UPDATE_SNAPSHOTS) {
          fs.writeFileSync(file, `${headerLine(snapName)}\n${compiled.source}`);
          return;
        }
        expect(
          fs.existsSync(file),
          `${file} missing — snapshot fixtures must be committed`,
        ).to.equal(true);
        const content = fs.readFileSync(file, "utf8");
        const nl = content.indexOf("\n");
        const body = nl === -1 ? "" : content.slice(nl + 1);
        expect(
          compiled.source,
          `${snapName}: generated source drifted from the committed snapshot — if intentional, regenerate with UPDATE_SNAPSHOTS=1 and review`,
        ).to.equal(body);
      });
    }
  });

  describe("N. mode semantics (config compile flag, CSP)", () => {
    const eligibleModel = registry.orderRemapTorture.model;
    const ineligibleModel = registry.getterWatcherTorture.model;

    it("compile:true compiles an eligible model", () => {
      getCompiled({
        entity: new Entity(eligibleModel, { table: TABLE, compile: true }),
        label: "config-on",
      });
    });

    it("compile omitted or false does not compile", () => {
      expectNotCompiled({
        entity: new Entity(eligibleModel, { table: TABLE }),
        label: "config-omitted",
      });
      expectNotCompiled({
        entity: new Entity(eligibleModel, { table: TABLE, compile: false }),
        label: "config-false",
      });
    });

    it("compile:true with an INELIGIBLE model: null, no throw (ineligibility is not failure)", () => {
      // construction itself must not throw
      const entity = new Entity(ineligibleModel, {
        table: TABLE,
        compile: true,
      });
      expectNotCompiled({ entity, label: "config-on-ineligible" });
    });

    function deepListModel(depth: number): ModelDefinition {
      let items: AttributeDefinition = { type: "string" };
      for (let i = 0; i < depth; i++) items = { type: "list", items };
      return {
        model: { entity: "deep", service: "compilespec", version: "1" },
        attributes: { id: { type: "string" }, d: items },
        indexes: {
          main: {
            pk: { field: "pk", composite: ["id"] },
            sk: { field: "sk", composite: [] },
          },
        },
      };
    }

    let codegenFailingDepth: number | null | undefined;
    function findCodegenFailingDepth(): number {
      if (codegenFailingDepth !== undefined && codegenFailingDepth !== null)
        return codegenFailingDepth;
      codegenFailingDepth = null;
      for (const depth of [700, 850, 1000, 1200]) {
        let entity;
        try {
          entity = new Entity(deepListModel(depth), {
            table: TABLE,
            compile: true,
          });
        } catch (err) {
          break;
        }
        if (entity.model.schema.compiled === null) {
          codegenFailingDepth = depth;
          break;
        }
      }
      if (codegenFailingDepth === null) {
        throw new Error(
          "could not find a depth where construction succeeds but codegen overflows — adjust the probe depths",
        );
      }
      const found: number = codegenFailingDepth;
      return found;
    }

    it("fix #6: graceful compile:true falls back to interpreted for the same codegen-failing model", () => {
      const depth = findCodegenFailingDepth();
      // construction itself must not throw
      const entity = new Entity(deepListModel(depth), {
        table: TABLE,
        compile: true,
      });
      expectNotCompiled({ entity, label: "deep-list graceful" });
      expect(
        entity.parse({ Attributes: { d: [] } }).data,
        "interpreted fallback formats",
      ).to.deep.equal({ d: [] });
    });

    it("fix #8: schema.compiled is non-enumerable — JSON.stringify(schema) has no generated source", () => {
      const entity = new Entity(eligibleModel, { table: TABLE, compile: true });
      const schema = entity.model.schema;
      getCompiled({ entity, label: "fix8" });
      expect(
        Object.prototype.propertyIsEnumerable.call(schema, "compiled"),
      ).to.equal(false);
      expect(Object.keys(schema)).to.not.include("compiled");
      const json = JSON.stringify(schema);
      expect(json).to.not.include("fromDocument");
      expect(json).to.not.include("sourceURL");
      expect(getCompiled({ entity, label: "fix8" }).source).to.be.a("string");
    });

    it("EC-51: environment without new Function (CSP-like): construct + fallback + supportsCompilation false", function () {
      this.timeout(20000);

      const script = `
        const path = ${JSON.stringify(
          path.resolve(__dirname, "../src/entity"),
        )};
        const fmtPath = ${JSON.stringify(FORMAT_PATH)};
        const { Entity } = require(path);
        let supports;
        try { supports = require(fmtPath).supportsCompilation(); } catch (e) { supports = "module-missing"; }
        let constructed = false, compiledIsNull = false, parsed = null, threw = null;
        try {
          const entity = new Entity(${JSON.stringify(
            eligibleModel,
          )}, { table: "t", compile: true });
          constructed = true;
          compiledIsNull = entity.model.schema.compiled === null;
          parsed = entity.parse({ Attributes: { s: "sv" } }).data;
        } catch (e) { threw = e.message; }
        console.log(JSON.stringify({ supports, constructed, compiledIsNull, parsed, threw }));
      `;
      const stdout = execFileSync(
        process.execPath,
        ["--disallow-code-generation-from-strings", "-e", script],
        {
          encoding: "utf8",
        },
      );
      const lines = stdout.trim().split("\n");
      const result = JSON.parse(lines[lines.length - 1]);
      expect(
        result.threw,
        `constructor must not throw in a no-codegen env (threw: ${result.threw})`,
      ).to.equal(null);
      expect(result.constructed).to.equal(true);
      expect(
        result.supports,
        "supportsCompilation() false when new Function banned",
      ).to.equal(false);
      expect(
        result.compiledIsNull,
        "compile:true silently falls back (compiled === null)",
      ).to.equal(true);
      expect(result.parsed).to.deep.equal({ s: "sv" });
    });
  });

  describe("O. setIdentifier after compile (EC-54)", () => {
    it("setIdentifier does not alter compiled formatting (identifiers are not baked in)", () => {
      const def = registry.containerTorture;
      const jit = new Entity(def.model, { table: TABLE, compile: true });
      const plain = new Entity(def.model, { table: TABLE });
      const compiled = getCompiled({ entity: jit, label: "EC-54" });
      const item = {
        s: "sv",
        n: 1,
        __edb_e__: "m2",
        __edb_v__: "1",
        custom_e: "x",
      };
      const before = compiled.fromDocument(item, null);
      jit.setIdentifier("entity", "custom_e");
      jit.setIdentifier("version", "custom_v");
      const after = compiled.fromDocument(item, null);
      expectSame({
        actual: after,
        expected: before,
        label: "EC-54 output unchanged after setIdentifier",
      });
      expectSame({
        actual: after,
        expected: interpret({ entity: plain, item, config: {} }),
        label: "EC-54 parity",
      });
      expect(
        hasOwn({ o: after, k: "custom_e" }),
        "unmodeled → dropped",
      ).to.equal(false);
    });

    it("identifier set to a MODELED field name: the attribute still formats (no compile-time pruning)", () => {
      const def = registry.containerTorture;
      const jit = new Entity(def.model, { table: TABLE, compile: true });
      const compiled = getCompiled({ entity: jit, label: "EC-54b" });
      jit.setIdentifier("entity", "s");
      const out = compiled.fromDocument({ s: "still-here" }, null);
      expect(out).to.deep.equal({ s: "still-here" });
    });
  });

  describe("P. interpreted invariants guarding codegen assumptions (pass today by design)", () => {
    function badModel(attributes: AttributeDefinitions): ModelDefinition {
      return {
        model: { entity: "bad", service: "compilespec", version: "1" },
        attributes,
        indexes: {
          main: {
            pk: { field: "pk", composite: ["id"] },
            sk: { field: "sk", composite: [] },
          },
        },
      };
    }

    type ExpectRejectedOptions = {
      model: ModelDefinition;
      label: string;
      expected?: string;
    };

    function expectRejected(options: ExpectRejectedOptions): ThrownError {
      const { model, label, expected } = options;
      const err = captureError(() => new Entity(model, { table: TABLE }));
      expect(err, `${label} must be rejected at construction`).to.not.equal(
        null,
      );
      const compiling = captureError(
        () => new Entity(model, { table: TABLE, compile: true }),
      );
      expect(compiling, `${label} with compile:true`).to.not.equal(null);
      if (err === null || compiling === null) {
        throw new Error(`${label} must be rejected in both modes`);
      }
      expect(
        compiling.message,
        `${label}: same error with compile:true`,
      ).to.equal(err.message);
      if (expected) {
        expect(err.code, label).to.equal(1008);
        expect(err.message, label).to.include(expected);
      }
      return err;
    }

    it("EC-13: attributes named/fielded as Object.prototype keys are rejected exactly as before", () => {
      for (const bad of [
        "constructor",
        "toString",
        "hasOwnProperty",
        "valueOf",
      ]) {
        const err = expectRejected({
          model: badModel({
            id: { type: "string" },
            [bad]: { type: "string" },
          }),
          label: `attribute named "${bad}"`,
        });
        expect(err).to.be.instanceOf(TypeError);
        expectRejected({
          model: badModel({
            id: { type: "string" },
            ok: { type: "string", field: bad },
          }),
          label: `field "${bad}"`,
          expected: "Unique field property",
        });
        expectRejected({
          model: badModel({
            id: { type: "string" },
            m: { type: "map", properties: { [bad]: { type: "string" } } },
          }),
          label: `nested attribute named "${bad}"`,
          expected: "Unique field property",
        });
      }

      const protoOk = new Entity(
        badModel({
          id: { type: "string" },
          prototype: { type: "string" },
        }),
        { table: TABLE, compile: true },
      );
      expect(protoOk.model.schema.compiled).to.not.equal(null);
      expect(
        getCompiled({ entity: protoOk, label: "prototype" }).fromDocument(
          { id: "a", prototype: "p1" },
          null,
        ),
      ).to.deep.equal({ id: "a", prototype: "p1" });
    });

    it("EC-13b: own-key __proto__ attribute (via defineProperty) and field:'__proto__' are rejected exactly as before", () => {
      const attributes = { id: { type: "string" } };
      Object.defineProperty(attributes, "__proto__", {
        value: { type: "string" },
        enumerable: true,
        configurable: true,
      });
      expectRejected({
        model: badModel(attributes),
        label: `own-key "__proto__" attribute`,
        expected: "Unique field property",
      });
      expectRejected({
        model: badModel({
          id: { type: "string" },
          ok: { type: "string", field: "__proto__" },
        }),
        label: `field "__proto__"`,
        expected: "Unique field property",
      });
    });

    it("adversarial models with weird-but-legal names construct (codegen input space)", () => {
      expect(() => pair("orderRemapTorture").plain).to.not.throw();
      expect(() => pair("collisionLegal").plain).to.not.throw();
    });
  });
});

// the own enumerable keys of a nested value in a formatted result
function keysOf(value: unknown): string[] {
  if (!isObject(value)) {
    throw new Error(`expected an object, got ${String(value)}`);
  }
  return Object.keys(value);
}

type HasOwnOptions = {
  o: unknown;
  k: PropertyKey;
};

function hasOwn(options: HasOwnOptions): boolean {
  return Object.prototype.hasOwnProperty.call(options.o, options.k);
}

// the same model as an interpreted entity and as a compiled one
type ModelPair = {
  def: RegisteredModel;
  plain: InternalEntity;
  jit: InternalEntity;
};

const pairCache = new Map<string, ModelPair>();
function pair(name: string): ModelPair {
  const def = registry[name];
  if (!def)
    throw new Error(
      `model "${name}" is not in test/models/compile.models.ts registry`,
    );
  let cached = pairCache.get(name);
  if (cached === undefined) {
    cached = {
      def,
      plain: new Entity(def.model, { table: TABLE }),
      jit: new Entity(def.model, { table: TABLE, compile: true }),
    };
    pairCache.set(name, cached);
  }
  return cached;
}

type GetCompiledOptions = {
  entity: InternalEntity;
  label: string;
};

function getCompiled(options: GetCompiledOptions): CompiledFormatter {
  const { entity, label } = options;
  const compiled = entity.model.schema.compiled;
  if (compiled === null) {
    throw new Error(
      `[${label}] schema.compiled is null — this eligible entity did NOT compile ` +
        `(silent fallback is forbidden; fix eligibility detection or codegen)`,
    );
  }
  expect(compiled.fromDocument, `[${label}] compiled.fromDocument`).to.be.a(
    "function",
  );
  expect(compiled.source, `[${label}] compiled.source`).to.be.a("string");
  return compiled;
}

type ExpectNotCompiledOptions = {
  entity: InternalEntity;
  label: string;
};

function expectNotCompiled(options: ExpectNotCompiledOptions): void {
  const { entity, label } = options;
  const compiled = entity.model.schema.compiled;
  expect(compiled, `[${label}] expected schema.compiled === null`).to.equal(
    null,
  );
}

type InterpretOptions = {
  entity: InternalEntity;
  item: Item;
  config?: RetrievalOptions;
};

function interpret(options: InterpretOptions): Item {
  const { entity, item } = options;
  const c = options.config || {};
  return entity.model.schema.formatItemForRetrieval(item, {
    ...c,
    _returnAttributesFilter: filterOf(c),
  });
}

function filterOf(config?: RetrievalOptions): AttributeFilter {
  if (!config || !config.attributes) return null;
  const attributes = [...config.attributes];
  if (attributes.length === 0) return null;
  return new Set(attributes);
}

function captureError(fn: () => unknown): ThrownError | null {
  try {
    fn();
  } catch (err) {
    if (isThrownError(err)) return err;
    throw new Error(`expected an Error to be thrown, got ${String(err)}`);
  }
  return null;
}

type TypedArray = ArrayBufferView & ArrayLike<unknown>;

function isTypedArray(v: unknown): v is TypedArray {
  return ArrayBuffer.isView(v);
}

function kindOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  const t = typeof v;
  if (t !== "object") return t;
  if (v instanceof Date) return "date";
  if (v instanceof Set) return "set";
  if (v instanceof Map) return "map";
  if (isTypedArray(v)) return "typedarray";
  return "object";
}

function show(v: unknown): string {
  try {
    if (typeof v === "bigint") return `${v}n`;
    if (v instanceof Set) return `Set(${JSON.stringify([...v])})`;
    return JSON.stringify(v, (k, x: unknown) =>
      x === undefined ? "«undefined»" : typeof x === "bigint" ? `${x}n` : x,
    );
  } catch (err) {
    return String(v);
  }
}

type DeepDiffOptions = {
  a: unknown;
  b: unknown;
  at: string;
  out: string[];
  depth: number;
};

function deepDiff(options: DeepDiffOptions): void {
  const { a, b, at, out, depth } = options;
  if (out.length >= 5 || depth > 25) return;
  if (Object.is(a, b)) return;
  const ka = kindOf(a);
  const kb = kindOf(b);
  if (ka !== kb) {
    out.push(`${at}: kind ${ka} !== ${kb} (${show(a)} vs ${show(b)})`);
    return;
  }
  // both sides are the same kind from here on
  if (Array.isArray(a) && Array.isArray(b)) {
    const left: unknown[] = a;
    const right: unknown[] = b;
    if (left.length !== right.length) {
      out.push(
        `${at}: array length ${left.length} !== ${right.length} (${show(
          a,
        )} vs ${show(b)})`,
      );
      return;
    }
    for (let i = 0; i < left.length; i++) {
      const ha = hasOwn({ o: left, k: i });
      const hb = hasOwn({ o: right, k: i });
      if (ha !== hb) {
        out.push(`${at}[${i}]: hole-ness differs (own ${ha} vs ${hb})`);
        continue;
      }
      deepDiff({
        a: left[i],
        b: right[i],
        at: `${at}[${i}]`,
        out,
        depth: depth + 1,
      });
    }
    return;
  }
  if (a instanceof Date && b instanceof Date) {
    if (a.getTime() !== b.getTime())
      out.push(`${at}: Date ${a.toISOString()} !== ${b.toISOString()}`);
    return;
  }
  if (a instanceof Set && b instanceof Set) {
    const left: Set<unknown> = a;
    const right: Set<unknown> = b;
    if (left.size !== right.size) {
      out.push(`${at}: Set size ${left.size} !== ${right.size}`);
      return;
    }

    const bs = [...right];
    for (const m of left) {
      const idx = bs.findIndex((x) => deepEquals({ a: m, b: x }));
      if (idx === -1) {
        out.push(`${at}: Set member ${show(m)} missing from other side`);
        return;
      }
      bs.splice(idx, 1);
    }
    return;
  }
  if (a instanceof Map && b instanceof Map) {
    const left: Map<unknown, unknown> = a;
    const right: Map<unknown, unknown> = b;
    if (left.size !== right.size) {
      out.push(`${at}: Map size ${left.size} !== ${right.size}`);
      return;
    }
    for (const [k, v] of left) {
      if (!right.has(k)) {
        out.push(`${at}: Map key ${show(k)} missing`);
        return;
      }
      deepDiff({
        a: v,
        b: right.get(k),
        at: `${at}.get(${show(k)})`,
        out,
        depth: depth + 1,
      });
    }
    return;
  }
  if (isTypedArray(a) && isTypedArray(b)) {
    if (
      Object.getPrototypeOf(a) !== Object.getPrototypeOf(b) ||
      a.length !== b.length
    ) {
      out.push(`${at}: typed array shape differs`);
      return;
    }
    for (let i = 0; i < a.length; i++) {
      if (!Object.is(a[i], b[i])) {
        out.push(`${at}[${i}]: ${a[i]} !== ${b[i]}`);
        return;
      }
    }
    return;
  }
  if (isObject(a) && isObject(b)) {
    const aKeys = Object.keys(a).sort();
    const bKeys = Object.keys(b).sort();
    if (JSON.stringify(aKeys) !== JSON.stringify(bKeys)) {
      const missing = bKeys.filter((k) => !aKeys.includes(k));
      const extra = aKeys.filter((k) => !bKeys.includes(k));
      out.push(
        `${at}: own-key sets differ (left-only: ${show(
          extra,
        )}, right-only: ${show(missing)})`,
      );
      return;
    }
    for (const k of aKeys)
      deepDiff({ a: a[k], b: b[k], at: `${at}.${k}`, out, depth: depth + 1 });
    return;
  }
  out.push(`${at}: ${show(a)} !== ${show(b)}`);
}

type DeepEqualsOptions = {
  a: unknown;
  b: unknown;
};

function deepEquals(options: DeepEqualsOptions): boolean {
  const out: string[] = [];
  deepDiff({ a: options.a, b: options.b, at: "$", out, depth: 0 });
  return out.length === 0;
}

type ExpectSameOptions = {
  actual: unknown;
  expected: unknown;
  label: string;
};

function expectSame(options: ExpectSameOptions): void {
  const { actual, expected, label } = options;
  const out: string[] = [];
  deepDiff({ a: actual, b: expected, at: "$", out, depth: 0 });
  expect(
    out,
    `[${label}] compiled vs expected diffs:\n  ${out.join("\n  ")}`,
  ).to.deep.equal([]);
}

type ExpectParityOptions = {
  name: string;
  item: Item;
  config?: RetrievalOptions;
  label: string;
};

type ExpectParityResult = {
  oracle: Item;
  actual: Item;
};

function expectParity(options: ExpectParityOptions): ExpectParityResult {
  const { name, item, config, label } = options;
  const p = pair(name);
  const compiled = getCompiled({ entity: p.jit, label });
  const oracle = interpret({ entity: p.plain, item, config });
  const actual = compiled.fromDocument(item, filterOf(config));
  expectSame({ actual, expected: oracle, label });
  return { oracle, actual };
}

type ExpectThrowParityOptions = {
  name: string;
  item: Item;
  label: string;
};

type ExpectThrowParityResult = {
  iErr: ThrownError;
  cErr: ThrownError;
};

function expectThrowParity(
  options: ExpectThrowParityOptions,
): ExpectThrowParityResult {
  const { name, item, label } = options;
  const p = pair(name);
  const compiled = getCompiled({ entity: p.jit, label });
  const iErr = captureError(() =>
    interpret({ entity: p.plain, item, config: {} }),
  );
  const cErr = captureError(() => compiled.fromDocument(item, null));
  if (iErr === null) {
    throw new Error(`[${label}] interpreted path was expected to throw`);
  }
  if (cErr === null) {
    throw new Error(
      `[${label}] compiled path was expected to throw (interpreted threw: ${iErr.message})`,
    );
  }
  expect(cErr.message, `[${label}] thrown message parity`).to.equal(
    iErr.message,
  );
  expect(
    cErr.constructor.name,
    `[${label}] thrown error class parity`,
  ).to.equal(iErr.constructor.name);
  return { iErr, cErr };
}

type ClientResponder = (params: Item) => Item;
type ClientCall = { method: ClientMethodName; params: Item };
type MockClient = { client: DocumentClientDouble; calls: ClientCall[] };

function mockClient(
  responses?: Partial<Record<ClientMethodName, ClientResponder>>,
): MockClient {
  const calls: ClientCall[] = [];
  const respond = (method: ClientMethodName) => (params: Item) => {
    calls.push({ method, params });
    const responder = responses && responses[method];
    const body = responder ? responder(params) : {};
    return { promise: () => Promise.resolve(body) };
  };
  const client: DocumentClientDouble = {
    get: respond("get"),
    put: respond("put"),
    update: respond("update"),
    delete: respond("delete"),
    batchWrite: respond("batchWrite"),
    batchGet: respond("batchGet"),
    scan: respond("scan"),
    query: respond("query"),
    transactWrite: respond("transactWrite"),
    transactGet: respond("transactGet"),
    createSet: (list: unknown) => {
      const arr: unknown[] = Array.isArray(list) ? list : [list];
      return new DynamoDBSet(arr, typeof arr[0]);
    },
  };
  return { client, calls };
}

type Random = () => number;

function mulberry32(seed: number): Random {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type PickOptions<T> = {
  rng: Random;
  arr: readonly T[];
};

function pick<T>(options: PickOptions<T>): T {
  const { rng, arr } = options;
  return arr[Math.floor(rng() * arr.length)];
}
