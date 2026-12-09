import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cdsPassword } from "./presentation-api.ts";
import { contestEvent } from "./contests.ts";

const native = process.argv[2] === "--native";
const [number, origin, directory, remoteArchive] = process.argv.slice(native ? 3 : 2);
if (!/^[1-9]\d*$/.test(number ?? "") || !origin || !directory)
	throw Error(
		"用法：node server/setup-presentations.ts [--native] 比赛ID OJ地址 新配置目录 [CDS上的比赛数据目录]",
	);
const contest = contestEvent(Number(number));
const url = new URL(origin);
if (
	url.username ||
	url.password ||
	url.search ||
	url.hash ||
	url.pathname !== "/" ||
	!(
		url.protocol === "https:" ||
		(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
	)
)
	throw Error("请填写 OJ 的 HTTPS 站点地址，或同机部署的回环 HTTP 地址");
url.pathname = "/icpc/api/contests/" + contest.id;
const output = path.resolve(directory);
const archive = remoteArchive ?? path.join(output, "contest");
if (!path.isAbsolute(archive)) throw Error("比赛数据目录须为绝对路径");
const xml = (s: string) =>
	s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
mkdirSync(output, { mode: 0o700 });
if (native) {
	const env = [
		["OJ_CONTEST_URL", url.href],
		["OJ_API_USER", "studio-" + contest.id],
		["OJ_API_PASSWORD", cdsPassword(contest.id, "studio")],
		["OJ_SCREEN_PASSWORD", randomBytes(24).toString("hex")],
		["OJ_DIRECTOR_PASSWORD", randomBytes(24).toString("hex")],
	].map(([key, value]) => key + "='" + value.replaceAll("'", "'\\''") + "'");
	writeFileSync(path.join(output, "presentation.env"), env.join("\n") + "\n", { mode: 0o600 });
	console.log("已生成比赛 %d 的独立展示服务配置：%s", contest.id, output);
	process.exit(0);
}
if (!remoteArchive) mkdirSync(archive, { mode: 0o700 });
writeFileSync(
	path.join(output, "cdsConfig.xml"),
	`<cds>
	<contest id="${contest.id}" path="${xml(archive)}" recordReactions="false">
		<ccs url="${xml(url.href)}" user="cds-${contest.id}" password="${cdsPassword(contest.id)}"/>
	</contest>
	<domain>
		<user name="director"/>
		<user name="screen"/>
	</domain>
</cds>
`,
	{ mode: 0o600 },
);
const accounts = [
	["director", "presAdmin"],
	["screen", "public"],
].map(
	([username, type]) =>
		`- username: ${username}\n  type: ${type}\n  password: "${randomBytes(24).toString("hex")}"\n`,
);
writeFileSync(path.join(output, "accounts.yaml"), accounts.join(""), { mode: 0o600 });
console.log("已生成比赛 %d 的 CDS 配置：%s", contest.id, output);
