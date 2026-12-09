// scripts/generate-types.js on invented OpenAPI files: what it writes, and
// every schema shape it can't type exactly stops it instead of a looser type.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { generate } from "../scripts/generate-types.js";

const dir = mkdtempSync(join(tmpdir(), "ubik-generate-"));
let count = 0;
after(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the generator on these schemas; returns the types file's text. */
function run(schemas, options = {}) {
  const openapi = join(dir, `${++count}.yaml`);
  writeFileSync(openapi, stringify({ openapi: "3.0.3", components: { schemas } }));
  const outputs = generate({ openapi, types: "types.ts", skip: [], enums: {}, ...options });
  return outputs[0].text;
}

const item = (properties, extra = {}) => ({ type: "object", properties, ...extra });

test("required, optional, nullable, arrays, refs and open objects", () => {
  const text = run({
    Item: item(
      {
        id: { type: "string", description: "Its id." },
        count: { type: "integer" },
        tags: { type: "array", items: { type: "string" } },
        other: { allOf: [{ $ref: "#/components/schemas/Other" }], nullable: true },
        facts: { type: "object", additionalProperties: true },
      },
      { required: ["id", "tags"] },
    ),
    Other: item({ name: { type: "string" } }, { additionalProperties: true }),
  });
  assert.match(text, / {2}\/\*\*\n {3}\* Its id\.\n {3}\*\/\n {2}id: string;/);
  assert.match(text, /count\?: number;/);
  assert.match(text, /tags: string\[\];/);
  assert.match(text, /other\?: Other \| null;/);
  assert.match(text, /facts\?: \{ \[key: string\]: unknown \};/);
  assert.match(text, /export interface Other \{[\s\S]*\[key: string\]: unknown;\n\}/);
});

test("a response enum is open, a request enum closed", () => {
  const text = run(
    {
      Item: item({ state: { type: "string", enum: ["A", "B"] } }),
      Request: item({ field: { type: "string", enum: ["x", "y"] } }),
    },
    {
      skip: ["Request"],
      enums: { "Item.state": { name: "State" }, "Request.field": { name: "Field", request: true } },
    },
  );
  assert.match(text, /export type State = "A" \| "B" \| \(string & \{\}\);/);
  assert.match(text, /export type Field = "x" \| "y";/);
  assert.match(text, /state\?: State;/);
  assert.doesNotMatch(text, /interface Request/);
});

test("a named enum schema keeps its name and description, open as a response enum", () => {
  const text = run(
    {
      Item: item({ state: { $ref: "#/components/schemas/State" } }, { required: ["state"] }),
      State: { type: "string", description: "Where it stands.", enum: ["A", "B"] },
    },
    { enums: { State: { name: "State" } } },
  );
  assert.match(
    text,
    /\/\*\*\n \* Where it stands\.\n \*\n \* The values known to this library; new values can come, as they are\.\n \*\/\nexport type State = "A" \| "B" \| \(string & \{\}\);/,
  );
  assert.match(text, /state: State;/);
  assert.equal(text.match(/export type State/g).length, 1);
});

test("a named array schema is a type alias of its items", () => {
  const text = run({
    Day: { type: "array", description: "A day.", items: { $ref: "#/components/schemas/Slot" } },
    Slot: item({ start: { type: "integer" } }),
  });
  assert.match(text, /\/\*\*\n \* A day\.\n \*\/\nexport type Day = Slot\[\];/);
});

test("allow: values the named enum leaves out, which must be in the file", () => {
  const text = run(
    {
      Op: item({ f: { type: "string", enum: ["a", "b"] } }),
      Sort: item({ f: { type: "string", enum: ["", "a", "b"] } }),
    },
    {
      skip: ["Op", "Sort"],
      enums: {
        "Op.f": { name: "Field", request: true },
        "Sort.f": { name: "Field", request: true, allow: [""] },
      },
    },
  );
  assert.match(text, /export type Field = "a" \| "b";/);
  assert.throws(
    () =>
      run(
        { Sort: item({ f: { type: "string", enum: ["a"] } }) },
        { skip: ["Sort"], enums: { "Sort.f": { name: "Field", request: true, allow: [""] } } },
      ),
    /allows "", which isn't in the file/,
  );
});

const stops = [
  [
    "an enum without a name",
    { Item: item({ s: { type: "string", enum: ["A"] } }) },
    {},
    /enum without a name/,
  ],
  [
    "a named enum schema without its name",
    { Kind: { type: "string", enum: ["A"] } },
    {},
    /named enum schema without its name/,
  ],
  [
    "a named enum schema under another name",
    { Kind: { type: "string", enum: ["A"] } },
    { enums: { Kind: { name: "Other" } } },
    /keeps its own name, not Other/,
  ],
  [
    "a named enum schema made plain",
    { Kind: { type: "string", enum: ["A"] } },
    { enums: { Kind: { name: "Kind", plain: true } } },
    /written under its name, never plain or core/,
  ],
  [
    "an anyOf outside the snapshot field",
    { Item: item({ s: { anyOf: [{ type: "string" }, { type: "integer" }] } }) },
    {},
    /anyOf\/oneOf/,
  ],
  [
    "an anyOf in items",
    { Item: item({ s: { type: "array", items: { oneOf: [{ type: "string" }] } } }) },
    {},
    /anyOf\/oneOf/,
  ],
  [
    "additionalProperties as a schema",
    { Item: item({ m: { type: "object", additionalProperties: { type: "string" } } }) },
    {},
    /additionalProperties/,
  ],
  ["a const", { Item: item({ k: { type: "string", const: "X" } }) }, {}, /const/],
  [
    "a null enum value",
    { Item: item({ s: { type: "string", enum: ["A", null] } }) },
    { enums: { "Item.s": { name: "S" } } },
    /string enum values/,
  ],
  ["a type list", { Item: item({ s: { type: ["string", "null"] } }) }, {}, /unknown type/],
  [
    "an unnamed enum deep in a skipped request schema",
    { Request: item({ sort: item({ field_name: { type: "string", enum: ["a"] } }) }) },
    { skip: ["Request"] },
    /Request\.sort\.field_name: enum without a name/,
  ],
  [
    "core values that aren't src/list.ts's",
    { Request: item({ op: { type: "string", enum: ["=", "LIKE"] } }) },
    { skip: ["Request"], enums: { "Request.op": { core: "Operator" } } },
    /aren't src\/list\.ts's Operator/,
  ],
  [
    "a MODULES enum that isn't in the file",
    { Item: item({ s: { type: "string" } }) },
    { enums: { "Item.s": { name: "S" } } },
    /isn't an enum/,
  ],
];

for (const [name, schemas, options, error] of stops) {
  test(`stops on ${name}`, () => {
    assert.throws(() => run(schemas, options), error);
  });
}

test("core values in another order than src/list.ts's are accepted", () => {
  run(
    { Request: item({ op: { type: "string", enum: ["<=", "<", ">=", ">", "!=", "="] } }) },
    { skip: ["Request"], enums: { "Request.op": { core: "Operator" } } },
  );
});

test("a core enum outside a skipped schema stops it", () => {
  assert.throws(
    () =>
      run(
        { Item: item({ op: { type: "string", enum: ["=", "!=", ">", ">=", "<", "<="] } }) },
        { enums: { "Item.op": { core: "Operator" } } },
      ),
    /only handled in a skipped schema/,
  );
});

test("run as a command, also through a symlinked path, --check checks the files", () => {
  const repo = fileURLToPath(new URL("..", import.meta.url));
  const link = join(dir, "repo-link");
  symlinkSync(repo, link);
  for (const script of [
    join(repo, "scripts/generate-types.js"),
    join(link, "scripts/generate-types.js"),
  ]) {
    const output = execFileSync(process.execPath, [script, "--check"], { encoding: "utf8" });
    assert.match(output, /generated files are up to date/, script);
  }
});

/** A class file with the namespace markers, and its generator outputs. */
function runWithNamespace(source) {
  const file = join(dir, `${++count}-class.ts`);
  writeFileSync(file, source);
  const openapi = join(dir, `${++count}.yaml`);
  writeFileSync(
    openapi,
    stringify({
      openapi: "3.0.3",
      components: {
        schemas: {
          Holiday: item({ type: { type: "string", enum: ["FIXED"] } }, { required: ["type"] }),
          Holidays: item({
            holiday_list: { type: "array", items: { $ref: "#/components/schemas/Holiday" } },
          }),
        },
      },
    }),
  );
  return generate({
    openapi,
    types: "types.ts",
    namespace: { file, name: "Things" },
    skip: [],
    enums: { "Holiday.type": { name: "HolidayType" } },
  });
}

const CLASS = `import type * as Types from "./types.js";

export class Things {}

// generate-types:namespace:start
export declare namespace Things {
  export type Old = Types.Old;
}
// generate-types:namespace:end
`;

test("namespace: every type of the module, under the class's name, between the markers", () => {
  const outputs = runWithNamespace(CLASS);
  const types = outputs.find((o) => o.path === "types.ts").text;
  assert.match(types, /^export interface Holiday \{/m);
  assert.match(types, /^export type HolidayType = /m);
  const classFile = outputs.find((o) => o.path.endsWith("-class.ts")).text;
  assert.ok(
    classFile.startsWith('import type * as Types from "./types.js";\n\nexport class Things {}\n\n'),
  );
  assert.match(
    classFile,
    /export declare namespace Things \{\n {2}export type HolidayType = Types\.HolidayType;\n {2}export type Holiday = Types\.Holiday;\n {2}export type Holidays = Types\.Holidays;\n\}\n\/\/ generate-types:namespace:end\n$/,
  );
  assert.doesNotMatch(classFile, /Types\.Old/);
});

test("namespace: a class file without the markers, with two blocks, or without the Types import, stops it", () => {
  assert.throws(
    () => runWithNamespace(CLASS.replace("// generate-types:namespace:end\n", "")),
    /markers/,
  );
  assert.throws(
    () => runWithNamespace(CLASS.replace('import type * as Types from "./types.js";', "")),
    /import type \* as Types/,
  );
  assert.throws(
    () =>
      runWithNamespace(
        `${CLASS}\n// generate-types:namespace:start\n// generate-types:namespace:end\n`,
      ),
    /more than one/,
  );
});
