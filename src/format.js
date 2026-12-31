"use strict";

// Compiled read formatter (`new Entity(model, { compile: true })`).
//
// The interpreted formatter (`Schema#_formatItemForRetrievalInterpreted`) is
// the specification. For schemas without user-defined getters this module
// generates code that returns exactly what the interpreted formatter returns,
// including key order, explicit `undefined` values and thrown errors, and
// reads the stored item the same way.
//
// The result's key order is the stored item's key order, so formatting starts
// from the item's "layout": its ordered list of own enumerable keys. There are
// two generated tiers:
//
//  - generic:     one function per schema, driven by a per-layout array of
//                 operations. Handles every layout.
//  - specialized: one straight-line function per frequently seen layout, with
//                 every key a constant.
//
// Anything the generated code does not reproduce is handed to the interpreted
// formatter, never approximated.
//
// One assumption is made about the stored item: reading one of its properties
// does not add, remove or redefine its other properties. An item whose accessor
// properties do that while it is being formatted can format differently here.

const { AttributeTypes } = require("./types");

// times a layout is formatted by the generic function before it is specialized
const SPECIALIZE_AFTER = 8;
// specialized functions kept per schema
const MAX_SPECIALIZED = 64;
// layouts remembered per schema; layouts beyond this are resolved per item
const MAX_LAYOUTS = 2048;

const UNMODELED = -1;

function supportsCompilation() {
  try {
    new Function("");
    return true;
  } catch (err) {
    return false;
  }
}

// Walks the attribute definitions themselves; the traverser's path map can lose
// an attribute when another attribute's field shares its path.
function isCompilable(schema) {
  const pending = Object.values(schema.attributes);
  while (pending.length > 0) {
    const attribute = pending.pop();
    if (attribute.hasMutationHandler("get")) {
      return false;
    }
    if (attribute.type === AttributeTypes.map) {
      pending.push(...Object.values(attribute.properties.attributes));
    } else if (attribute.items) {
      pending.push(attribute.items);
    }
  }
  return true;
}

// string and enum attributes stored in a key field have the key's labels removed
function isUnformatted(attribute) {
  return (
    attribute.isKeyField &&
    (attribute.type === AttributeTypes.string ||
      attribute.type === AttributeTypes.enum)
  );
}

function isPassthrough(attribute) {
  return (
    attribute.type !== AttributeTypes.map &&
    attribute.type !== AttributeTypes.list &&
    attribute.type !== AttributeTypes.set &&
    !isUnformatted(attribute)
  );
}

// `ListAttribute#get` for a list of scalars: iterate the stored value and keep
// every element that is not undefined.
function copyList(values) {
  if (Array.isArray(values)) {
    // spreading iterates exactly like for...of, without the per-element cost
    const copy = [...values];
    if (!copy.includes(undefined)) {
      return copy;
    }
    values = copy;
  }
  const data = [];
  for (const value of values) {
    if (value !== undefined) {
      data.push(value);
    }
  }
  return data;
}

function sameKeys(a, b) {
  const length = a.length;
  if (length !== b.length) {
    return false;
  }
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

const quote = JSON.stringify;

// Emits the statements that format one stored value the way `attribute.get`
// does for an attribute tree without user getters.
class Emitter {
  constructor() {
    this.helpers = [];
    this.lines = [];
    this.counter = 0;
  }

  next(prefix) {
    return `${prefix}${this.counter++}`;
  }

  push(indent, text) {
    this.lines.push("  ".repeat(indent) + text);
  }

  helper(fn) {
    let index = this.helpers.indexOf(fn);
    if (index === -1) {
      index = this.helpers.push(fn) - 1;
    }
    return `h[${index}]`;
  }

  // `source` is known to not be undefined. Like `MapAttribute#get`, each child
  // field is read once to test it and, when it is not undefined, once more to
  // format it. That holds for hidden children too, which format to nothing.
  map(attribute, source, indent) {
    const target = this.next("m");
    this.push(indent, `var ${target} = {};`);
    const children = attribute.properties.attributes;
    for (const name of Object.keys(children)) {
      const child = children[name];
      const field = quote(child.field);
      if (child.hidden) {
        this.push(
          indent,
          `if (${source}[${field}] !== undefined) ${source}[${field}];`,
        );
        continue;
      }
      this.push(indent, `if (${source}[${field}] !== undefined) {`);
      const value = this.next("c");
      this.push(indent + 1, `var ${value} = ${source}[${field}];`);
      const result = this.value(child, value, indent + 1, true);
      this.push(
        indent + 1,
        result.maybeUndefined
          ? `if (${result.expr} !== undefined) ${target}[${quote(name)}] = ${
              result.expr
            };`
          : `${target}[${quote(name)}] = ${result.expr};`,
      );
      this.push(indent, `}`);
    }
    return target;
  }

  // `source` is known to not be undefined.
  list(attribute, source, indent) {
    const target = this.next("l");
    const items = attribute.items;
    if (!items.hidden && isPassthrough(items)) {
      this.push(indent, `var ${target} = ${this.helper(copyList)}(${source});`);
      return target;
    }
    const element = this.next("e");
    this.push(indent, `var ${target} = [];`);
    // `values` is the interpreted formatter's name for this value and is part
    // of the TypeError thrown when it is not iterable
    this.push(indent, `{`);
    this.push(indent + 1, `const values = ${source};`);
    this.push(indent + 1, `for (const ${element} of values) {`);
    if (!items.hidden) {
      const result = this.value(items, element, indent + 2, false);
      this.push(
        indent + 2,
        result.maybeUndefined
          ? `if (${result.expr} !== undefined) ${target}.push(${result.expr});`
          : `${target}.push(${result.expr});`,
      );
    }
    this.push(indent + 1, `}`);
    this.push(indent, `}`);
    return target;
  }

  // Returns the expression holding `attribute.get(source)`. `defined` says the
  // caller has established that `source` is not undefined.
  value(attribute, source, indent, defined) {
    if (attribute.hidden) {
      return { expr: "undefined", maybeUndefined: true };
    }
    switch (attribute.type) {
      case AttributeTypes.map: {
        // a root map that formats to nothing is omitted unless it is required
        // or has a default
        const emptyIsUndefined =
          attribute.isRoot &&
          !attribute.required &&
          attribute.default === undefined;
        if (defined && !emptyIsUndefined) {
          return {
            expr: this.map(attribute, source, indent),
            maybeUndefined: false,
          };
        }
        const result = this.next("r");
        this.push(indent, `var ${result} = undefined;`);
        this.push(indent, `if (${source} !== undefined) {`);
        const target = this.map(attribute, source, indent + 1);
        this.push(
          indent + 1,
          emptyIsUndefined
            ? `if (Object.keys(${target}).length > 0) ${result} = ${target};`
            : `${result} = ${target};`,
        );
        this.push(indent, `}`);
        return { expr: result, maybeUndefined: true };
      }
      case AttributeTypes.list: {
        if (defined) {
          return {
            expr: this.list(attribute, source, indent),
            maybeUndefined: false,
          };
        }
        const result = this.next("r");
        this.push(indent, `var ${result};`);
        this.push(indent, `if (${source} === undefined) {`);
        this.push(indent + 1, `${result} = [];`);
        this.push(indent, `} else {`);
        const target = this.list(attribute, source, indent + 1);
        this.push(indent + 1, `${result} = ${target};`);
        this.push(indent, `}`);
        return { expr: result, maybeUndefined: false };
      }
      case AttributeTypes.set: {
        const result = this.next("s");
        this.push(
          indent,
          `var ${result} = ${this.helper(attribute.fromDDBSet)}(${source});`,
        );
        return { expr: result, maybeUndefined: true };
      }
      default: {
        if (isUnformatted(attribute)) {
          const result = this.next("u");
          this.push(
            indent,
            `var ${result} = ${this.helper(attribute.unformat)}(${source});`,
          );
          return { expr: result, maybeUndefined: true };
        }
        return { expr: source, maybeUndefined: !defined };
      }
    }
  }

  // Formats the stored value of a root field and returns the expression to
  // assign, or null when the attribute is never returned. A value is formatted
  // even when it will not be returned, because formatting can throw.
  root(operation, source, indent) {
    const result =
      operation.attribute === undefined
        ? { expr: source }
        : this.value(operation.attribute, source, indent, false);
    return operation.hidden ? null : result.expr;
  }

  compile(parameters, label) {
    const source =
      '"use strict";\n' +
      `return function format(${parameters}) {\n` +
      this.lines.join("\n") +
      "\n};\n" +
      `//# sourceURL=electrodb-compiled-format-${label}.js\n`;
    return { source, format: new Function("h", source)(this.helpers) };
  }
}

// format(item, keys, ops, filter): `ops[i]` is the operation for `keys[i]`.
//
// Every attribute is written to the result by one shared `out[name] = value`.
// A function that formats many layouts builds result objects of many shapes,
// and one keyed store handles that far better than a store per attribute.
function generateGeneric(operations, label) {
  const emitter = new Emitter();
  const names = operations.map((operation) => operation.name);
  emitter.push(1, `var names = ${emitter.helper(names)};`);
  emitter.push(1, `var length = keys.length;`);
  emitter.push(1, `var stored = new Array(length);`);
  // every root field is read, in order, before any value is formatted
  emitter.push(
    1,
    `for (var i = 0; i < length; i++) stored[i] = item[keys[i]];`,
  );
  emitter.push(1, `var out = {};`);
  emitter.push(1, `for (i = 0; i < length; i++) {`);
  emitter.push(2, `var op = ops[i];`);
  emitter.push(2, `if (op === ${UNMODELED}) continue;`);
  emitter.push(2, `var value = stored[i];`);
  emitter.push(2, `switch (op) {`);
  operations.forEach((operation, index) => {
    const start = emitter.lines.length;
    emitter.push(3, `case ${index}: {`);
    const body = emitter.lines.length;
    const expr = emitter.root(operation, "value", 4);
    if (expr === "value" && emitter.lines.length === body) {
      // returned as stored: no case needed
      emitter.lines.length = start;
      return;
    }
    emitter.push(4, expr === null ? `continue;` : `value = ${expr};`);
    if (expr !== null) {
      emitter.push(4, `break;`);
    }
    emitter.push(3, `}`);
  });
  emitter.push(2, `}`);
  emitter.push(2, `var name = names[op];`);
  emitter.push(
    2,
    `if (filter === null || filter.has(name)) out[name] = value;`,
  );
  emitter.push(1, `}`);
  emitter.push(1, `return out;`);
  return emitter.compile("item, keys, ops, filter", `${label}-generic`);
}

// format(item, filter, mask): `mask[i]` says whether the i-th returned
// attribute passes `filter`.
function generateSpecialized(operations, layout, label) {
  const emitter = new Emitter();
  const fields = [];
  layout.keys.forEach((key, index) => {
    const op = layout.ops[index];
    if (op === UNMODELED) {
      // read like every other field, then ignored
      emitter.push(1, `item[${quote(key)}];`);
      return;
    }
    const value = emitter.next("v");
    emitter.push(1, `var ${value} = item[${quote(key)}];`);
    fields.push({ operation: operations[op], value });
  });
  const results = [];
  for (const { operation, value } of fields) {
    const expr = emitter.root(operation, value, 1);
    if (expr !== null) {
      results.push({ name: operation.name, expr });
    }
  }
  emitter.push(1, `if (filter === null) {`);
  emitter.push(2, `return {`);
  for (const { name, expr } of results) {
    emitter.push(3, `${quote(name)}: ${expr},`);
  }
  emitter.push(2, `};`);
  emitter.push(1, `}`);
  emitter.push(1, `var out = {};`);
  results.forEach(({ name, expr }, index) => {
    emitter.push(1, `if (mask[${index}]) out[${quote(name)}] = ${expr};`);
  });
  emitter.push(1, `return out;`);
  return {
    names: results.map((result) => result.name),
    ...emitter.compile("item, filter, mask", `${label}-layout`),
  };
}

class CompiledFormatter {
  constructor(schema, label) {
    this.schema = schema;
    this.label = String(label || "entity").replace(/[^\w.-]/g, "_");
    this.specializeAfter = SPECIALIZE_AFTER;
    this.maxSpecialized = MAX_SPECIALIZED;
    this.maxLayouts = MAX_LAYOUTS;

    // one operation per modeled field
    this.operations = [];
    this.operationByField = new Map();
    const translation = schema.translationForRetrieval;
    for (const field of Object.keys(translation)) {
      const name = translation[field];
      if (!name) {
        // the interpreted formatter ignores fields without an attribute name
        continue;
      }
      this.operationByField.set(field, this.operations.length);
      this.operations.push({
        field,
        name,
        // the traverser resolves the name; when another attribute's field
        // shares the name this is not `schema.attributes[name]`
        attribute: schema.getAttribute(name),
        hidden: schema.hiddenAttributes.has(name),
      });
    }

    const generic = generateGeneric(this.operations, this.label);
    this.generic = generic.format;
    this.source = generic.source;

    // Remembered layouts, as a trie over their keys: `child` is the first node
    // for the next key, `alt` the next candidate for the same position. Keys
    // are property names, which compare by identity, so finding a layout
    // never reads the contents of a string.
    this.layouts = { key: null, child: null, alt: null, layout: null };
    this.layoutCount = 0;
    this.specializedCount = 0;
    this.recent = null;
  }

  resolve(keys) {
    const translation = this.schema.translationForRetrieval;
    const ops = new Array(keys.length);
    let interpreted = false;
    for (let i = 0; i < keys.length; i++) {
      const op = this.operationByField.get(keys[i]);
      if (op !== undefined) {
        ops[i] = op;
      } else {
        ops[i] = UNMODELED;
        if (translation[keys[i]]) {
          // an unmodeled key named like an Object.prototype member, which the
          // interpreted formatter does not ignore
          interpreted = true;
        }
      }
    }
    return {
      keys,
      ops,
      interpreted,
      uses: 0,
      generic: false,
      format: null,
      source: null,
      names: null,
      filter: null,
      mask: null,
    };
  }

  layout(keys) {
    let node = this.layouts;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      let next = node.child;
      while (next !== null && next.key !== key) {
        next = next.alt;
      }
      if (next === null) {
        if (this.layoutCount >= this.maxLayouts) {
          node = null;
          break;
        }
        next = { key, child: null, alt: node.child, layout: null };
        node.child = next;
      }
      node = next;
    }
    if (
      node === null ||
      (node.layout === null && this.layoutCount >= this.maxLayouts)
    ) {
      const layout = this.resolve(keys);
      layout.generic = true;
      return layout;
    }
    if (node.layout === null) {
      node.layout = this.resolve(keys);
      this.layoutCount++;
    }
    this.recent = node.layout;
    return node.layout;
  }

  specialize(layout) {
    if (this.specializedCount < this.maxSpecialized) {
      try {
        const specialized = generateSpecialized(
          this.operations,
          layout,
          this.label,
        );
        layout.format = specialized.format;
        layout.source = specialized.source;
        layout.names = specialized.names;
        this.specializedCount++;
        return true;
      } catch (err) {
        // stays on the generic function
      }
    }
    layout.generic = true;
    return false;
  }

  // `filter` is the Set of attribute names to return, or null for all of them
  fromDocument(item, filter) {
    if (item === undefined) {
      item = {};
    }
    const keys = Object.keys(item);
    let layout = this.recent;
    if (layout === null || !sameKeys(layout.keys, keys)) {
      layout = this.layout(keys);
    }
    if (layout.interpreted) {
      return this.schema._formatItemForRetrievalInterpreted(item, {
        attributes: filter === null ? undefined : filter,
      });
    }
    if (
      layout.format === null &&
      (layout.generic ||
        layout.uses++ < this.specializeAfter ||
        !this.specialize(layout))
    ) {
      return this.generic(item, keys, layout.ops, filter);
    }
    if (filter === null) {
      return layout.format(item, null, null);
    }
    if (layout.filter !== filter) {
      // one request formats many items with one filter
      const mask = new Array(layout.names.length);
      for (let i = 0; i < mask.length; i++) {
        mask[i] = filter.has(layout.names[i]);
      }
      layout.mask = mask;
      layout.filter = filter;
    }
    return layout.format(item, filter, layout.mask);
  }
}

function compileDocumentFormatter(schema, label) {
  try {
    if (!supportsCompilation() || !isCompilable(schema)) {
      return null;
    }
    return new CompiledFormatter(schema, label);
  } catch (err) {
    return null;
  }
}

module.exports = {
  supportsCompilation,
  isCompilable,
  compileDocumentFormatter,
  // the parts of the formatter, exported for unit tests
  CompiledFormatter,
  Emitter,
  copyList,
  generateGeneric,
  generateSpecialized,
  isPassthrough,
  isUnformatted,
  sameKeys,
};
