import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/index.ts", "src/plugin.ts", "src/sandbox-entry.ts", "src/admin/entry.tsx"],
	format: ["esm"],
	dts: true,
	clean: true,
	sourcemap: true,
	platform: "neutral",
	external: ["nodemailer", "emdash", "react", "react-dom", "@emdash-cms/admin"],
});
