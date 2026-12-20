const { expect } = require("chai");
const { removeFixings } = require("../src/util");

describe("removeFixings", () => {
  it("should remove only a prefix", () => {
    const prefix = "prefix_";
    const input = "abc";
    const value = `${prefix}${input}`;
    const output = removeFixings({ prefix, value });
    expect(output).to.equal(input);
  });

  it("should remove only a postfix", () => {
    const postfix = "_postfix";
    const input = "abc";
    const value = `${input}${postfix}`;
    const output = removeFixings({ postfix, value });
    expect(output).to.equal(input);
  });

  it("should remove prefixes and postfixes", () => {
    const prefix = "prefix_";
    const postfix = "_postfix";
    const input = "abc";
    const value = `${prefix}${input}${postfix}`;
    const output = removeFixings({ prefix, value, postfix });
    expect(output).to.equal(input);
  });

  it("should return the original string", () => {
    const input = "abc";
    const value = `${input}`;
    const output = removeFixings({ value });
    expect(output).to.equal(input);
  });

  it("should ignore non-relevant prefixes", () => {
    const prefix = "prefix_";
    const postfix = "_postfix";
    const input = "abc";
    const value = `${input}${postfix}`;
    const output = removeFixings({ prefix, value, postfix });
    expect(output).to.equal(input);
  });

  it("should ignore non-relevant postfixes", () => {
    const prefix = "prefix_";
    const postfix = "_postfix";
    const input = "abc";
    const value = `${prefix}${input}`;
    const output = removeFixings({ prefix, value, postfix });
    expect(output).to.equal(input);
  });

  it("should ignore all non-relevant fixings", () => {
    const prefix = "prefix_";
    const postfix = "_postfix";
    const input = "abc";
    const value = `${input}`;
    const output = removeFixings({ prefix, value, postfix });
    expect(output).to.equal(input);
  });
});

describe("getInstanceType", () => {
  const { getInstanceType } = require("../src/util");
  const { Entity } = require("../src/entity");
  const { Service } = require("../src/service");
  const { ElectroInstanceTypes } = require("../src/types");
  const model = {
    model: {
      service: "instanceTypeService",
      entity: "instanceTypeEntity",
      version: "1",
    },
    attributes: {
      id: { type: "string" },
    },
    indexes: {
      record: {
        pk: { field: "pk", composite: ["id"] },
        sk: { field: "sk", composite: [] },
      },
    },
  };

  it("should identify models, entities and services", () => {
    const entity = new Entity(model, { table: "electro" });
    const service = new Service({ entity }, { table: "electro" });
    expect(getInstanceType(model)).to.equal(ElectroInstanceTypes.model);
    expect(getInstanceType(entity)).to.equal(ElectroInstanceTypes.entity);
    expect(getInstanceType(service)).to.equal(ElectroInstanceTypes.service);
  });

  it("should return an empty string for anything else", () => {
    expect(getInstanceType({})).to.equal("");
    expect(getInstanceType(undefined)).to.equal("");
    expect(getInstanceType({ not: "a model" })).to.equal("");
  });
});
