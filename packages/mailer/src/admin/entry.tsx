/**
 * React admin entry. EmDash mounts `pages` at
 * `/_emdash/admin/plugins/dashcommerce-mailer/*`.
 */

import type { ComponentType } from "react";
import { MailerSettingsPage } from "./MailerSettingsPage";

export const pages: Record<string, ComponentType> = {
	"/settings": MailerSettingsPage,
};

export const widgets: Record<string, ComponentType> = {};
