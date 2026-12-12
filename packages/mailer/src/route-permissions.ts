/**
 * EmDash permission for admin routes that Editors may call.
 *
 * A private plugin route with no `permission` needs `plugins:manage`
 * (Admins). `plugins:read` is what EmDash uses to show plugin pages, so an
 * Editor who can open Mailer can load GET /settings. PUT and POST /test
 * still check Admin in the handler.
 */
export const EDITOR_ROUTE_PERMISSION = "plugins:read";
