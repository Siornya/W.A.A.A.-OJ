#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -s) == Linux ]]
case $(uname -m) in
	x86_64) arch=x64 ;;
	aarch64) arch=arm64 ;;
	*) echo "Unsupported architecture" >&2; exit 1 ;;
esac
out=${1:?output directory required}
mkdir -p "$out"
out=$(cd "$out" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
oj="$work/oj"
judge="$work/judge"
node deploy/stage-presentation.mjs "$work/presentation"
mkdir -p "$oj/bin" "$oj/judge" "$judge/bin"
cp -R dist server shared judge/presets "$oj/"
mv "$oj/presets" "$oj/judge/"
cp package.json pnpm-workspace.yaml pnpm-lock.yaml "$oj/"
(cd "$oj" && pnpm install --prod --frozen-lockfile --ignore-scripts)
nodebin=$(node -p 'process.execPath')
cp "$nodebin" "$oj/bin/node"
cp "$(dirname "$nodebin")/../LICENSE" "$oj/bin/NODE-LICENSE"
cp judge/build/catsilicide "$judge/bin/"
cp presentation/build/oj-presentation "$oj/bin/"
cp presentation/NOTICE "$oj/bin/presentation-NOTICE"
cp -R csitest/include csitest/checkers judge/presets "$judge/"
cp judge/install*toolchains.sh "$judge/"
cp docs/releases.md "$oj/README.md"
cp docs/releases.md "$judge/README.md"

# Exercise each entry point from the staged package, outside the source tree.
(cd "$oj" && PORT=18923 OJ_HOME="$work/state" exec bin/node server/web.ts) &
web=$!
trap 'kill "$web" 2>/dev/null || true; rm -rf "$work"' EXIT
curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http://127.0.0.1:18923/api/ | node -e '
	let raw = ""; process.stdin.on("data", c => raw += c);
	process.stdin.on("end", () => { if (JSON.parse(raw).page !== "home") process.exit(1); });'
"$judge/bin/catsilicide" worker-once "$work/state"
kill "$web"
wait "$web" || true
trap 'rm -rf "$work"' EXIT
tar -C "$work" -czf "$out/waaa-presentation-linux-$arch.tar.gz" presentation
tar -C "$work" -czf "$out/waaa-linux-$arch.tar.gz" oj judge
tar -C "$work" -czf "$out/waaa-oj-linux-$arch.tar.gz" oj
judge_version=$(<judge/build/project-version.txt)
library_version=$(<judge/build/csitest/project-version.txt)
tar -C "$work" -czf "$out/catsilicide-$judge_version-linux-$arch.tar.gz" judge
library="csitest-$library_version.tar.gz"
tar -czf "$out/$library" csitest/{CMakeLists.txt,README.md,include,checkers,tests}
tar -xzf "$out/$library" -C "$work"
cmake -S "$work/csitest" -B "$work/library-build"
cmake --build "$work/library-build" --parallel 2
(cd "$work/library-build" && ctest --output-on-failure)
(cd "$out" && for file in *.tar.gz; do sha256sum "$file" > "$file.sha256"; done)
