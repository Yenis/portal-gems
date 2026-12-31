pragma Singleton
import QtQuick 2.12

/*
 * The design tokens of packages/core/src/tokens.ts, in pixels: five themes,
 * light or dark as the system is.
 */
QtObject {
    id: theme

    readonly property var names: App.core.THEME_NAMES
    property string name: names.indexOf(App.core.setting("theme")) >= 0 ? App.core.setting("theme") : names[0]
    readonly property var palette: App.core.themes[name][host.dark ? "dark" : "light"]

    function choose(id) {
        name = id;
        App.core.changeSetting("theme", id);
    }

    // The color a theme is known by, in the settings.
    function swatch(id) { return App.core.themes[id].light.primary; }

    readonly property color background: palette.background
    readonly property color surface: palette.surface
    readonly property color text: palette.text
    readonly property color textMuted: palette.textMuted
    readonly property color primary: palette.primary
    readonly property color primaryText: palette.onPrimary
    readonly property color border: palette.border
    readonly property color success: palette.success
    readonly property color danger: palette.danger
    readonly property color codeBg: palette.codeBg

    // Android's dp.
    function u(n) { return n * host.unit; }
    // The tokens' step of four.
    function spacing(n) { return Math.round(u(App.core.spacing(n))); }

    readonly property real radius: u(App.core.radius.md)
    readonly property real radiusLarge: u(App.core.radius.lg)
    readonly property int fontTitle: Math.round(u(App.core.fontSize.title))
    readonly property int fontSubtitle: Math.round(u(App.core.fontSize.subtitle))
    readonly property int fontBody: Math.round(u(App.core.fontSize.body))
    readonly property int fontSmall: Math.round(u(App.core.fontSize.small))
    readonly property int fontCode: Math.round(u(App.core.fontSize.code))
    readonly property string mono: "Ubuntu Mono"
    readonly property int line: Math.max(1, Math.round(u(1)))
}
