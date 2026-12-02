// The home feature's PUBLIC API. HomeTab is the only entry point: the desktop
// dock and the phone chat pane both render it (registry tab "home"). HomeLayoutSeed is the
// page's hand-off of the layout the server drew Home in (app/(main)/page.tsx).
// Internal: HomeView (pure page), the widgets, Edit layout, SignInColumn, useHomeData.
export { HomeTab } from "./HomeTab";
export { HomeLayoutSeed } from "./HomeLayoutSeed";
// The choices (Active threads' order and forum, News' source) the page's first Home body asks for.
export { homeChoicesFor } from "./widgetLayout";
