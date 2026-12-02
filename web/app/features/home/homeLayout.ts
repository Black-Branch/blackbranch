import { installValue } from "@/app/lib/installValues";
import { siteName } from "@/app/lib/siteName";

// Home's fixed lines. The widgets — which, in what order, how big — are widgetLayout.ts.

/** The signed-out header's two lines: the install's own (site.homeHeading / site.homeIntro,
 *  install values) or neutral copy. */
export function homeHeader(): { heading: string; intro: string } {
  return {
    heading: installValue("site.homeHeading") || siteName(),
    intro: installValue("site.homeIntro") || "A live stream and its community, backed by Matrix.",
  };
}
