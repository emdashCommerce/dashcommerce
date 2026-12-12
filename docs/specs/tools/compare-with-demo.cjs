// Compare each reference skin with the demo store's own template layer.
// Loads the same server HTML twice: once as served (html[data-template]) and once with the
// attribute renamed to data-skin and the ported skin.css injected (with the base theme's
// :not([data-template]) rules renamed to :not([data-skin]), as a real store would ship them).
// Full-page screenshots at 1440px and 390px after every image loads, then a pixel diff.
// Needs Playwright: npm i -D playwright. Usage: node docs/specs/tools/compare-with-demo.cjs
const { chromium } = require("playwright");
const fs = require("node:fs");
const SK = `${require("node:path").resolve(__dirname, "../skins")}/`;
(async () => {
	const b = await chromium.launch(
		process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {},
	);
	const DEMO = process.env.DEMO_URL || "https://demo.dashcommerce.dev";
	const PAGES = (
		process.env.PAGES || "/,/shop,/category/physical-goods,/shop/enamel-mug,/cart"
	).split(",");
	for (const id of ["calm", "bold", "precision"])
		for (const path of PAGES)
			for (const w of [1440, 390]) {
				const ctx = await b.newContext({
					viewport: { width: w, height: 900 },
					reducedMotion: "reduce",
				});
				// Serve the same server HTML to both, so slider state and lazy images start identical; only the CSS layer differs.
				const live = await ctx.newPage();
				await live.goto(`${DEMO}${path}?template=${id}`, { waitUntil: "load", timeout: 60000 });
				const raw = await (await ctx.request.get(`${DEMO}${path}?template=${id}`)).text();
				const mk = (html) => html.replace("<head>", `<head><base href="${DEMO}/">`);
				const liveHtml = mk(raw);
				const portHtml = mk(raw)
					.replace(`data-template="${id}"`, `data-skin="${id}"`)
					.replace(
						"</head>",
						`<style>${fs.readFileSync(`${SK + id}/skin.css`, "utf8")}</style></head>`,
					);
				const shots = [];
				for (const [name, html] of [
					["live", liveHtml],
					["port", portHtml],
				]) {
					const p = await ctx.newPage();
					if (name === "port")
						await p.route(/\/_astro\/.*\.css$/, async (r) => {
							const res = await r.fetch();
							const body = (await res.text()).replaceAll(
								":not([data-template])",
								":not([data-skin])",
							);
							r.fulfill({ response: res, body });
						});
					await p.route(`${DEMO}/__x__`, (r) =>
						r.fulfill({ status: 200, contentType: "text/html", body: html }),
					);
					await p.goto(`${DEMO}/__x__`, { waitUntil: "load", timeout: 60000 });
					await p.evaluate(() => {
						const d = document.querySelector('.hero-dot[data-slide="0"]');
						d?.click();
						for (const i of document.querySelectorAll("img")) i.loading = "eager";
					});
					for (let y = 0; y < 12000; y += 400) {
						await p.evaluate((v) => scrollTo(0, v), y);
						await p.waitForTimeout(120);
					}
					await p.evaluate(() =>
						Promise.all(
							[...document.images]
								.filter((i) => !i.complete)
								.map(
									(i) =>
										new Promise((r) => {
											i.onload = i.onerror = r;
											setTimeout(r, 8000);
										}),
								),
						),
					);
					await p.evaluate(() => scrollTo(0, 0));
					await p.waitForTimeout(1500);
					shots.push(await p.screenshot({ fullPage: true }));
				}
				const diffPage = await ctx.newPage();
				const pct = await diffPage.evaluate(
					async ([A, C]) => {
						const load = (s) =>
							new Promise((r) => {
								const i = new Image();
								i.onload = () => r(i);
								i.src = `data:image/png;base64,${s}`;
							});
						const [ia, ic] = await Promise.all([load(A), load(C)]);
						if (ia.width !== ic.width || ia.height !== ic.height)
							return `size ${ia.width}x${ia.height} vs ${ic.width}x${ic.height}`;
						const cv = (i) => {
							const k = document.createElement("canvas");
							k.width = i.width;
							k.height = i.height;
							const x = k.getContext("2d");
							x.drawImage(i, 0, 0);
							return x.getImageData(0, 0, i.width, i.height).data;
						};
						const da = cv(ia);
						const dc = cv(ic);
						let diff = 0;
						for (let p = 0; p < da.length; p += 4)
							if (
								Math.abs(da[p] - dc[p]) +
									Math.abs(da[p + 1] - dc[p + 1]) +
									Math.abs(da[p + 2] - dc[p + 2]) >
								40
							)
								diff++;
						return `${((100 * diff) / (da.length / 4)).toFixed(3)}%`;
					},
					[shots[0].toString("base64"), shots[1].toString("base64")],
				);
				console.log(`${id} ${path} ${w}px: ${pct} of pixels differ`);
				await ctx.close();
			}
	await b.close();
})();
