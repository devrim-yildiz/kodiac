import type { Page } from "@playwright/test";

/** The button of one of Kodiac's own selects; its name is "Label: chosen option". */
export const select = (page: Page, label: string) =>
  page.getByRole("button", { name: new RegExp(`^${label}: `) });
export async function choose(page: Page, label: string, option: string) {
  await select(page, label).click();
  await page.getByRole("menuitemradio", { name: option, exact: true }).click();
}
