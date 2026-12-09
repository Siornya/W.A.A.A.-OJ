// Stage only the Vue display/console entry and the chunks it actually imports.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const output = process.argv[2];
const manifest = JSON.parse(readFileSync("dist/.vite/manifest.json", "utf8"));
const files = new Set(["presentation.html"]);
const visited = new Set();
function include(entry) {
	if (visited.has(entry)) return;
	visited.add(entry);
	const chunk = manifest[entry];
	for (const file of [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])]) files.add(file);
	for (const key of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) include(key);
}
include("presentation.html");
for (const file of files) {
	const destination = path.join(output, "dist", file);
	mkdirSync(path.dirname(destination), { recursive: true });
	copyFileSync(path.join("dist", file), destination);
}
mkdirSync(path.join(output, "bin"), { recursive: true });
copyFileSync("presentation/build/oj-presentation", path.join(output, "bin/oj-presentation"));
copyFileSync("presentation/NOTICE", path.join(output, "NOTICE"));
copyFileSync("presentation/README.md", path.join(output, "README.md"));
