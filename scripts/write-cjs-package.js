// Marks dist/cjs as CommonJS: the package itself is "type": "module", so
// without this file Node would read the CommonJS build as ES modules.
import { writeFileSync } from "node:fs";

writeFileSync(new URL("../dist/cjs/package.json", import.meta.url), '{\n  "type": "commonjs"\n}\n');
