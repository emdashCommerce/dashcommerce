/**
 * DashCommerce — site-side component registry.
 *
 * Exported via `"./astro"` and consumed by the host at build time via
 * the plugin descriptor's `componentsEntry`. The host's Astro compiler
 * resolves the `.astro` imports below and wires each block type into
 * its <PortableText> renderer.
 *
 * This module must ship as source (not bundled) because rolldown/tsdown
 * can't compile `.astro` files — Astro's compiler lives in the consumer
 * project, not in our build pipeline.
 */

export {
	STOREFRONT_CURRENCY_COOKIE,
	type ShopSettingReader,
	shopperCurrency,
	storefrontCurrency,
} from "./currency";
export {
	ACCOUNT_COOKIE,
	type AccountAddress,
	type AccountMe,
	accountCookieOptions,
	accountsEnabledForPage,
	fetchAccountMe,
	isOwnOriginPost,
	signOutSession,
	storeOrigin,
	verifySignIn,
} from "./account";
export { COUNTRY_TABLE, type CountryInfo } from "./countries";
export { stockCardId } from "./live-sold-out";
export { minorUnitsFactor } from "./minor-units";
export {
	type ActiveSkin,
	type SkinRequest,
	SKIN_PREVIEW_COOKIE,
	SKIN_PREVIEW_PARAM,
	getActiveSkin,
	hasSkinPreviewParam,
	resolveStorefrontSkin,
	withoutSkinParam,
} from "./skins";
export {
	type ContrastWarning,
	type SkinColorRole,
	type SkinColorSchemeDef,
	type SkinColorSelection,
	type SkinColorToken,
	buildSkinColorCss,
	contrastRatio,
	contrastWarnings,
	defaultScheme,
	parseColorSelection,
	resolveColorValues,
	sanitizeCssColor,
	toColorInputValue,
	tokenRole,
} from "./skin-colors";
export {
	type SkinOptionChoice,
	type SkinOptionDef,
	type SkinOptionValues,
	type StorefrontSkinOptions,
	buildSkinOptionCss,
	optionHtmlAttrsFrom,
	parseSkinOptionsSetting,
	resolveSkinOptionValues,
	sanitizeOptionValue,
	skinOptionHtmlAttrs,
} from "./skin-options";
export { BUILTIN_SKINS, type BuiltinSkin } from "./skins-builtin.generated";
export {
	STOREFRONT_TEXT_DEFAULTS,
	STOREFRONT_TEXT_GROUPS,
	STOREFRONT_TEXT_KEYS,
	createT,
	interpolate,
	parseStorefrontText,
	scriptJson,
	t,
	validateStorefrontText,
	type StorefrontTextMap,
	type StorefrontTextVars,
} from "./storefront-text";
export {
	clearStorefrontTextCache,
	loadStorefrontTextOverrides,
	storefrontT,
} from "./storefront-text-load";
export { default as LiveSoldOut } from "./components/LiveSoldOut.astro";
export { default as SkinHead } from "./components/SkinHead.astro";
export { startingCurrency, visitorCountry } from "./starting-currency";
import ProductEmbedBlock from "./components/ProductEmbedBlock.astro";
import ProductGridBlock from "./components/ProductGridBlock.astro";
import ReviewQuoteBlock from "./components/ReviewQuoteBlock.astro";

export const blockComponents = {
	"product-embed": ProductEmbedBlock,
	"product-grid": ProductGridBlock,
	"review-quote": ReviewQuoteBlock,
};
