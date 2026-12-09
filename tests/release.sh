#!/usr/bin/env bash
# Exercise the contents of the release archives outside the build tree.
set -euo pipefail
packages=$(cd "${1:?directory containing the release archives required}" && pwd)
case $(uname -m) in
	x86_64) arch=x64 ;;
	aarch64) arch=arm64 ;;
	*) echo "Unsupported architecture" >&2; exit 1 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/full" "$work/split"
cd "$packages"
judge=(catsilicide-*-linux-"$arch".tar.gz)
library=(csitest-*.tar.gz)
[[ ${#judge[@]} == 1 && ${#library[@]} == 1 ]]
for archive in "waaa-linux-$arch.tar.gz" "waaa-oj-linux-$arch.tar.gz" "waaa-presentation-linux-$arch.tar.gz" "${judge[0]}" "${library[0]}"; do
	sha256sum -c "$archive.sha256"
done
tar -xf "waaa-linux-$arch.tar.gz" -C "$work/full"
tar -xf "waaa-oj-linux-$arch.tar.gz" -C "$work/split"
tar -xf "waaa-presentation-linux-$arch.tar.gz" -C "$work"
cd "$work/split/oj"
OJ_HOME="$work/state" bin/node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {app} from "./server/web.ts";
import {db} from "./server/store.ts";
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
try {
	const base = "http://127.0.0.1:" + server.address().port;
	const home = await fetch(base + "/api/");
	assert.equal((await home.json()).page, "home");
	const index = await (await fetch(base + "/")).text();
	const asset = index.match(/<script\b[^>]*\bsrc=["']([^"']+)["']/i);
	assert.ok(asset);
	assert.match((await fetch(new URL(asset[1], base))).headers.get("content-type"), /javascript/);
	assert.equal(db.prepare("PRAGMA user_version").get().user_version, 1);
	db.exec("INSERT INTO contests VALUES(1,'Package rehearsal',unixepoch()-60); INSERT INTO contest_settings(contest,ends_at,freeze_minutes) VALUES(1,unixepoch()+600,0)");
	const {cdsPassword}=await import("./server/presentation-api.ts");
	const root=process.env.OJ_HOME+"/../presentation";
	const display = spawn(root+"/bin/oj-presentation", [base+"/icpc/api/contests/1", process.env.OJ_HOME+"-display", root+"/dist", "0"], {
		env: {...process.env, OJ_API_USER:"studio-1", OJ_API_PASSWORD:cdsPassword(1,"studio"), OJ_SCREEN_PASSWORD:"test-screen", OJ_DIRECTOR_PASSWORD:"test-director"},
		stdio:["ignore","pipe","inherit"],
	});
	try {
		const [line] = await Promise.race([
			once(display.stdout,"data",{signal:AbortSignal.timeout(10000)}),
			once(display,"exit").then(()=>{throw Error("Packaged presentation service exited");}),
		]);
		const origin = String(line).trim().split(" ").at(-1);
		const headers = {Authorization:"Basic "+Buffer.from("screen:test-screen").toString("base64")};
		assert.match(await (await fetch(origin+"/screen/main",{headers})).text(), /id="app"/);
		assert.equal((await (await fetch(origin+"/api/screen/main",{headers})).json()).title,"Package rehearsal");
	} finally {
		if (display.exitCode === null && display.signalCode === null) {
			const stopped=once(display,"exit"); display.kill(); await stopped;
		}
	}
} finally {
	server.close();
	db.close();
}
JS
tar -xf "$packages/${library[0]}" -C "$work"
cmake -S "$work/csitest" -B "$work/library-build"
cmake --build "$work/library-build" --parallel 2
(cd "$work/library-build" && ctest --output-on-failure)
[[ ${library[0]} == "csitest-$(<"$work/library-build/project-version.txt").tar.gz" ]]
tar -xf "$packages/${judge[0]}" -C "$work/split"
diff -qr --no-dereference "$work/full" "$work/split"
mkdir "$work/judge-only"
mv "$work/split/judge" "$work/judge-only/"
cd "$work/judge-only"
printf '%s\n' '#include <stdio.h>' 'int main(void){int x; if(scanf("%d",&x)==1) printf("%d",x*x);}' > square.c
printf '7\n' > input
printf '%s\n' '{"mode":"selftest","language":"c","time":1,"memory":128,"source":"square.c","input":"input"}' > request.json
judge/bin/catsilicide request.json result > report.json
"$work/split/oj/bin/node" --input-type=module <<'JS'
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const report = JSON.parse(readFileSync("report.json","utf8"));
assert.equal(report.verdict, "OK");
assert.equal(readFileSync("result/" + report.outputFile, "utf8"), "49");
JS
echo "PASS 发行包校验、整包与分包内容一致、独立 OJ 建库启动、独立评测包真实编译运行"
