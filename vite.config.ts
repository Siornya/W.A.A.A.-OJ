import { defineConfig } from "vite-plus";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./", import.meta.url));
const apiOrigin = "http://127.0.0.1:" + (process.env.PORT || "8080");
export default defineConfig({
	plugins: [vue()],
	server: {
		host: "127.0.0.1",
		fs: {
			allow: [
				root + "index.html",
				root + "src",
				root + "shared/sample.ts",
				root + "shared/standings.ts",
				root + "shared/problem.ts",
				root + "shared/account.ts",
				root + "public",
				root + "node_modules",
			],
		},
		proxy: { "/api": apiOrigin, "/icpc/api": apiOrigin },
	},
	test: {
		root,
		include: ["tests/**/*.test.ts"],
		unstubEnvs: true,
		tags: [
			{ name: "integration", timeout: 180_000 },
			{ name: "judge", timeout: 900_000 },
		],
	},
	build: {
		minify: "oxc",
		manifest: true,
		rolldownOptions: { input: { site: root + "index.html", presentation: root + "presentation.html" } },
	},
	run: {
		// Server processes, database writes and live sandbox runs must execute on every invocation.
		cache: false,
		tasks: {
			start: "vpx ./server/web.ts",
			worker: "vpx ./server/launch-worker.ts",
			admin: "vpx ./server/admin.ts",
			"api:dev": "vpx --watch ./server/web.ts",
			types: "vue-tsc --build",
			acceptance: "vp test run tests/acceptance.test.ts",
			browser: "vp test run tests/browser.test.ts",
			"browser:serve": "vpx ./tests/browser.ts --serve",
			"test:recovery": "vp test run tests/recovery.test.ts",
			"test:studio": "vp test run tests/studio.test.ts",
			verify: [
				"vp check",
				"vp run types",
				"vp test run --tags-filter '!integration && !judge'",
				"vp build",
			],
		},
	},
	lint: {
		plugins: ["unicorn", "typescript", "oxc", "vue"],
		options: { typeAware: true, typeCheck: true },
	},
	fmt: {
		useTabs: true,
		tabWidth: 4,
		printWidth: 110,
		ignorePatterns: ["pnpm-lock.yaml", "dist/**", "instance/**", "**/*.html"],
	},
});
