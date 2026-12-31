// Types for the compiled-formatter tests.
//
// These tests construct entities from models built at runtime, feed them stored
// items that do not match the model, and reach into internals (`Schema`, the
// compiled formatter) that ElectroDB's public declarations do not describe. The
// interfaces below describe exactly the surface the tests use, so the tests can
// be type checked without `any`. The library itself is JavaScript: the
// `require` calls at the bottom of this file are the one place its untyped
// modules are given these types.

/** An item as stored in, or returned from, DynamoDB. */
export type Item = Record<string, unknown>;

/** The attributes a request asked for; `null` when it asked for all of them. */
export type AttributeFilter = Set<string> | null;

export type AttributeCallback = (value: unknown, item: Item) => unknown;

export interface AttributeDefinition {
  type?: string | readonly string[];
  field?: string;
  hidden?: boolean;
  required?: boolean;
  readOnly?: boolean;
  default?: unknown;
  watch?: "*" | string | string[];
  get?: AttributeCallback;
  set?: AttributeCallback;
  items?: string | readonly string[] | AttributeDefinition;
  properties?: AttributeDefinitions;
  // models that must be rejected carry options ElectroDB does not define
  [option: string]: unknown;
}

export type AttributeDefinitions = Record<string, AttributeDefinition>;

export interface KeyDefinition {
  field: string;
  composite: string[];
  template?: string;
  casing?: string;
  [option: string]: unknown;
}

export interface IndexDefinition {
  pk: KeyDefinition;
  sk?: KeyDefinition;
  index?: string;
  collection?: string | string[];
  type?: string;
  [option: string]: unknown;
}

export type IndexDefinitions = Record<string, IndexDefinition>;

export interface ModelDefinition {
  model: { entity: string; service: string; version: string };
  attributes: AttributeDefinitions;
  indexes: IndexDefinitions;
}

/** A DocumentClient double: every method resolves through `.promise()`. */
export type ClientMethodName =
  | "get"
  | "put"
  | "update"
  | "delete"
  | "batchWrite"
  | "batchGet"
  | "scan"
  | "query"
  | "transactGet"
  | "transactWrite";

export interface ClientRequest {
  promise(): Promise<Item>;
}

export type DocumentClientDouble = Record<
  ClientMethodName,
  (params: Item) => ClientRequest
> & {
  createSet(values: unknown, options?: unknown): unknown;
};

export interface EntityConfiguration {
  table?: string;
  client?: DocumentClientDouble;
  compile?: boolean;
  [option: string]: unknown;
}

/** Options of `parse()`, `formatResponse()` and `go()`; none are validated. */
export interface RetrievalOptions {
  // an array in the documented API; anything iterable is accepted in practice
  attributes?: Iterable<string>;
  data?: string;
  ignoreOwnership?: boolean;
  // set by Entity#_normalizeExecutionOptions, once per request
  _returnAttributesFilter?: AttributeFilter;
  [option: string]: unknown;
}

/** `Attribute` in src/schema.js, as far as the formatter reads it. */
export interface InternalAttribute {
  name: string;
  field: string;
  type: string;
  hidden: boolean;
  required: boolean;
  default: unknown;
  isRoot: boolean;
  isKeyField: boolean;
  items?: InternalAttribute;
  properties?: { attributes: Record<string, InternalAttribute> };
  hasMutationHandler(method: string): boolean;
}

/** What the formatter does with one modeled field of a stored item. */
export interface FormatOperation {
  field: string;
  name: string;
  // undefined when the traverser has no attribute for the name
  attribute: InternalAttribute | undefined;
  hidden: boolean;
}

export type SpecializedFormat = (
  item: Item,
  filter: AttributeFilter,
  mask: boolean[] | null,
) => Item;

export type GenericFormat = (
  item: Item,
  keys: string[],
  ops: number[],
  filter: AttributeFilter,
) => Item;

/** One remembered key order of a stored item. */
export interface FormatterLayout {
  keys: string[];
  // `ops[i]` is the index of the operation for `keys[i]`, or -1 when unmodeled
  ops: number[];
  uses: number;
  // formatted by the interpreted formatter instead of generated code
  interpreted: boolean;
  // never specialized: always formatted by the generic function
  generic: boolean;
  format: SpecializedFormat | null;
  source: string | null;
  // the attributes `format` returns, in order
  names: string[] | null;
  // the filter `mask` was built for
  filter: AttributeFilter;
  mask: boolean[] | null;
}

/** A node of the trie in which `CompiledFormatter` remembers layouts. */
export interface LayoutNode {
  key: string | null;
  child: LayoutNode | null;
  alt: LayoutNode | null;
  layout: FormatterLayout | null;
}

/** `CompiledFormatter` in src/format.js. */
export interface CompiledFormatter {
  schema: InternalSchema;
  label: string;
  source: string;
  generic: GenericFormat;
  operations: FormatOperation[];
  operationByField: Map<string, number>;
  specializeAfter: number;
  maxSpecialized: number;
  maxLayouts: number;
  layouts: LayoutNode;
  layoutCount: number;
  specializedCount: number;
  // the layout of the item formatted last
  recent: FormatterLayout | null;
  resolve(keys: string[]): FormatterLayout;
  layout(keys: string[]): FormatterLayout;
  specialize(layout: FormatterLayout): boolean;
  fromDocument(item: Item | undefined, filter: AttributeFilter): Item;
}

export interface CompiledFormatterConstructor {
  new (schema: InternalSchema, label?: string): CompiledFormatter;
}

export interface EmittedValue {
  expr: string;
  maybeUndefined: boolean;
}

export interface CompiledSource<Format> {
  source: string;
  format: Format;
}

/** `Emitter` in src/format.js: collects generated statements and helpers. */
export interface Emitter {
  helpers: unknown[];
  lines: string[];
  counter: number;
  next(prefix: string): string;
  push(indent: number, text: string): void;
  helper(value: unknown): string;
  value(
    attribute: InternalAttribute,
    source: string,
    indent: number,
    defined: boolean,
  ): EmittedValue;
  root(
    operation: FormatOperation,
    source: string,
    indent: number,
  ): string | null;
  compile(
    parameters: string,
    label: string,
  ): CompiledSource<(...values: unknown[]) => unknown>;
}

export interface EmitterConstructor {
  new (): Emitter;
}

/** `Schema` in src/schema.js. */
export interface InternalSchema {
  compiled: CompiledFormatter | null;
  compileRetrievalFormatters(label: string): CompiledFormatter;
  formatItemForRetrieval(item: Item, config: RetrievalOptions): Item;
  attributes: Record<string, InternalAttribute>;
  // stored field name -> attribute name
  translationForRetrieval: Record<string, string>;
  hiddenAttributes: Set<string>;
  getAttribute(path: string): InternalAttribute | undefined;
  traverser: { getAll(): Iterator<unknown> };
  _formatItemForRetrievalInterpreted(
    item: Item,
    config: RetrievalOptions,
  ): Item;
}

export interface SchemaConstructor {
  prototype: InternalSchema;
}

/** `ElectroError` in src/errors.js. */
export interface ElectroErrorConstructor {
  new (code: unknown, message: string, cause?: unknown): Error;
}

/** `DataOptions` in src/types.js. */
export interface DataOptionValues {
  attributes: string;
  includeKeys: string;
  raw: string;
}

export interface OperationResult {
  data: unknown;
  cursor?: string | null;
  unprocessed?: unknown;
  canceled?: boolean;
}

/** The chain returned by `get`, `put`, `query.<index>` and friends. */
export interface Operation {
  go(options?: RetrievalOptions): Promise<OperationResult>;
  params<T = Item>(options?: RetrievalOptions): T;
  commit(options?: RetrievalOptions): unknown;
  set(values: Item): Operation;
  where(callback: (...operands: never[]) => string): Operation;
}

export interface ParseResult {
  // an item, a list of items, the raw response, or null
  data: unknown;
}

/** `Entity` in src/entity.js, as far as these tests use it. */
export interface InternalEntity {
  model: { entity: string; schema: InternalSchema };
  config: EntityConfiguration;
  parse(response: Item, options?: RetrievalOptions): ParseResult;
  // no response, no result
  parse(response: null, options?: RetrievalOptions): null;
  formatResponse(
    response: Item,
    index: string | undefined,
    config: RetrievalOptions,
  ): OperationResult;
  get(key: Item | Item[]): Operation;
  put(item: Item | Item[]): Operation;
  create(item: Item): Operation;
  upsert(item: Item): Operation;
  update(key: Item): Operation;
  patch(key: Item): Operation;
  delete(key: Item | Item[]): Operation;
  remove(key: Item): Operation;
  scan: Operation;
  setIdentifier(type: string, identifier: string): void;
  query: Record<string, (key: Item) => Operation>;
}

export interface EntityConstructor {
  new (model: ModelDefinition, config?: EntityConfiguration): InternalEntity;
}

export interface TransactionBuilder {
  get(
    callback: (entities: Record<string, InternalEntity>) => unknown[],
  ): Operation;
  write(
    callback: (entities: Record<string, InternalEntity>) => unknown[],
  ): Operation;
}

/** `Service` in src/service.js, as far as these tests use it. */
export interface InternalService {
  entities: Record<string, InternalEntity>;
  collections: Record<string, (key: Item) => Operation>;
  transaction: TransactionBuilder;
}

export interface ServiceConstructor {
  new (
    entities: Record<string, InternalEntity | ModelDefinition>,
    config?: EntityConfiguration,
  ): InternalService;
}

/** src/format.js */
export interface FormatModule {
  supportsCompilation(): boolean;
  isCompilable(schema: InternalSchema): boolean;
  compileDocumentFormatter(
    schema: InternalSchema,
    label?: string,
  ): CompiledFormatter | null;
  CompiledFormatter: CompiledFormatterConstructor;
  Emitter: EmitterConstructor;
  copyList(values: unknown): unknown[];
  sameKeys(a: readonly string[], b: readonly string[]): boolean;
  isUnformatted(attribute: InternalAttribute): boolean;
  isPassthrough(attribute: InternalAttribute): boolean;
  generateGeneric(
    operations: FormatOperation[],
    label: string,
  ): CompiledSource<GenericFormat>;
  generateSpecialized(
    operations: FormatOperation[],
    layout: Pick<FormatterLayout, "keys" | "ops">,
    label: string,
  ): CompiledSource<SpecializedFormat> & { names: string[] };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function messageOf(error: unknown): unknown {
  return isObject(error) ? error.message : undefined;
}

export type ReadOptions = {
  from: unknown;
  path: ReadonlyArray<string | number>;
};

/** Follows `path` into a formatted result; fails if a step is not an object. */
export function read(options: ReadOptions): unknown {
  let value = options.from;
  for (const step of options.path) {
    if (!isObject(value)) {
      throw new Error(`cannot read "${String(step)}" of ${String(value)}`);
    }
    value = value[step];
  }
  return value;
}

/** What a test may read off an error thrown by ElectroDB. */
export type ThrownError = Error & { code?: number; cause?: Error };

export function isThrownError(value: unknown): value is ThrownError {
  return (
    value instanceof Error &&
    (value.cause === undefined || value.cause instanceof Error)
  );
}

export const Entity: EntityConstructor = require("../../src/entity").Entity;
export const Service: ServiceConstructor = require("../../src/service").Service;
export const Schema: SchemaConstructor = require("../../src/schema").Schema;
export const ElectroError: ElectroErrorConstructor =
  require("../../src/errors").ElectroError;
export const DataOptions: DataOptionValues =
  require("../../src/types").DataOptions;
