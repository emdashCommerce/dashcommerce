/**
 * EmDash permission for admin routes that Editors may call.
 *
 * EmDash refuses a private plugin route to anyone without the route's
 * `permission`. A route that declares none needs `plugins:manage`, which only
 * Admins have. `plugins:read` (Editors and up) is the permission EmDash's
 * admin uses to show plugins and their pages, so an Editor who can open a
 * DashCommerce page can also load it.
 *
 * EmDash checks one permission per route, not per method. Handlers still
 * decide who may do what: refunds, payment settings, vendor payouts and
 * subscription changes check for an Admin themselves.
 *
 * Routes that are for Admins only declare no permission and keep EmDash's
 * `plugins:manage` default.
 */
export const EDITOR_ROUTE_PERMISSION = "plugins:read";
