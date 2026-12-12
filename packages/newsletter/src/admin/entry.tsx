import type { ComponentType } from "react";
import { NewsletterSettingsPage } from "./NewsletterSettingsPage";

export const pages: Record<string, ComponentType> = {
	"/settings": NewsletterSettingsPage,
};

export const widgets: Record<string, ComponentType> = {};
