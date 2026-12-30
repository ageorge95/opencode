// The overview's drawing: the full-window layer under the titlebar with a search field and, per server,
// each provider's models (a switch to enable or disable, a menu to rename), and the model menu popover.
// The header also holds a non-persisted switch to hide or show disabled models (hidden at startup).

const ui = require("@opencode/ui");
const model = require("./model.js");

const view = {};

function topInset(platform) {
    return platform === "windows" || platform === "linux" ? 44 : 36;
}

function noop() {}

function compact(list) {
    return list.filter((n) => n !== null && n !== undefined && n !== false);
}

view.overlay = function overlay(env, v) {
    if (env.st.overlay.kind !== "open") {
        return null;
    }
    const version = [env.st.version, env.search.Version(), v.dark ? 1 : 0, env.I18n.Locale().id || ""].join("|");
    return v.Memo("ag95-models-overview", version, () =>
        ui.frame(
            {
                key: "ag95-models-root",
                pin: { left: 0, top: topInset(env.platform), right: 0, bottom: 0 },
                direction: "col",
                fill: "bg-base",
                role: "region",
                label: env.I18n.T("button.label"),
                onPress: noop,
                keys: ["Escape"],
                onKey: (event) => {
                    if (event.keyName === "Escape") {
                        env.close();
                    }
                },
            },
            [
                ui.divider({ w: "full" }),
                ui.row({ key: "ag95-models-body", w: "full", grow: 1, minH: 0, justify: "center", px: 24, pt: 20 }, [
                    ui.col({ key: "ag95-models-column", w: "full", maxW: 900, h: "full", minH: 0, gap: 10, pb: 16 }, content(env)),
                ]),
            ]
        )
    );
};

function content(env) {
    const I18n = env.I18n;
    const query = env.search.Text();
    const searching = query.trim().length > 0;
    const servers = env.Servers.List();
    const many = servers.length > 1;
    const rows = [];
    let shown = 0;
    for (const server of servers) {
        const state = env.st.servers[server.key];
        const groups = state && state.groups ? state.groups : null;
        const visible = [];
        for (const g of groups || []) {
            const candidates = env.st.hideDisabled ? g.models.filter((m) => m.enabled !== false) : g.models;
            const models = candidates.filter((m) => model.matches(query, m.name, m.id, g.name, g.id));
            if (models.length > 0) {
                visible.push({ group: g, models });
            }
        }
        if (searching && visible.length === 0) {
            continue;
        }
        if (many) {
            rows.push(serverHeader(env, server, state));
        }
        if (!groups) {
            rows.push(serverStatus(env, server, state));
            continue;
        }
        for (const { group, models } of visible) {
            shown += models.length;
            const id = `${server.key}|${group.id}`;
            const open = searching || env.isOpen()[id] === true;
            rows.push(providerHeader(env, server, group, id, open, searching));
            if (open) {
                for (const m of models) {
                    rows.push(modelRow(env, server, m));
                }
            }
        }
        if (state.kind === "failed") {
            rows.push(serverStatus(env, server, state));
        }
    }
    const loading = servers.some((s) => env.st.servers[s.key] && env.st.servers[s.key].kind === "loading" && !env.st.servers[s.key].groups);
    if (shown === 0 && !loading && rows.length === 0) {
        const emptyKey = searching ? "noMatch" : env.st.hideDisabled ? "noEnabled" : "empty";
        rows.push(ui.text(I18n.T(emptyKey), { size: 13, color: "text-weaker", px: 8, py: 12 }));
    }
    return [
        ui.row({ w: "full", h: 28, align: "center", gap: 8, px: 4 }, [
            ui.text(I18n.T("title"), { size: 14, weight: "semibold", color: "text-strong", grow: 1 }),
            ui.text(I18n.T("hideDisabled"), { size: 12, color: "text-weak", noWrap: true }),
            ui.switch({
                key: "ag95-models-hide-disabled",
                checked: env.st.hideDisabled,
                label: I18n.T("hideDisabled"),
                onChange: (event) => env.setHideDisabled(event.checked === true),
            }),
            ui.iconButton({
                key: "ag95-models-refresh",
                icon: "refresh",
                size: "small",
                variant: "ghost-muted",
                label: I18n.T("refresh"),
                help: I18n.T("refresh"),
                onPress: () => env.refresh(),
            }),
        ]),
        ui.field({
            key: "ag95-models-search",
            editor: env.search,
            placeholder: I18n.T("search"),
            icon: "magnifying-glass",
            clearable: query.length > 0,
            size: "small",
        }),
        ui.col({ key: "ag95-models-list", w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, gap: 2 }, rows),
    ];
}

function serverHeader(env, server, state) {
    return ui.row({ key: `ag95-server-${server.key}`, w: "full", h: 28, px: 6, gap: 6, align: "center", mt: 6 }, [
        ui.text(server.name, { size: 12, weight: "medium", color: "text-weak", truncate: true, shrink: true, minW: 0, grow: 1 }),
        state && state.kind === "loading" ? ui.loader({ size: 12 }) : null,
    ].filter((n) => n !== null));
}

function serverStatus(env, server, state) {
    const I18n = env.I18n;
    if (server.state !== "ready") {
        const label = server.state === "starting" ? "server.connecting" : "server.unavailable";
        return ui.text(I18n.T(label), { key: `ag95-status-${server.key}`, size: 12, color: "text-weaker", px: 8, py: 6 });
    }
    if (!state || state.kind === "loading") {
        return ui.row({ key: `ag95-status-${server.key}`, px: 8, py: 8 }, [ui.loader({ size: 14 })]);
    }
    return ui.row({ key: `ag95-status-${server.key}`, w: "full", px: 8, py: 4, gap: 8, align: "center" }, [
        ui.text(I18n.T("server.failed"), { size: 12, color: "status-danger", grow: 1, shrink: true, minW: 0, truncate: true, help: state.error }),
        ui.button({
            key: `ag95-retry-${server.key}`,
            text: I18n.T("server.retry"),
            size: "small",
            variant: "ghost",
            onPress: () => env.load(server.key),
        }),
    ]);
}

function providerHeader(env, server, group, id, open, searching) {
    const I18n = env.I18n;
    const enabled = group.models.filter((m) => m.enabled).length;
    const allOn = enabled === group.models.length;
    return ui.row(
        {
            key: `ag95-provider-${id}`,
            w: "full",
            h: 32,
            px: 6,
            gap: 8,
            align: "center",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: group.name,
            mt: 8,
            disabled: searching,
            onPress: () => env.toggleOpen(id),
        },
        [
            ui.icon(open ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" }),
            ui.text(group.name, { size: 13, weight: "medium", color: "text-strong", truncate: true, shrink: true, minW: 0, grow: 1 }),
            ui.text(I18n.T("provider.count", { enabled: String(enabled), total: String(group.models.length) }), {
                size: 12,
                color: "text-weaker",
                noWrap: true,
            }),
            ui.button({
                key: `ag95-provider-all-${id}`,
                text: I18n.T(allOn ? "provider.disableAll" : "provider.enableAll"),
                size: "small",
                variant: "ghost",
                onPress: () => env.setProviderEnabled(server.key, group, !allOn),
            }),
        ]
    );
}

function modelRow(env, server, m) {
    const I18n = env.I18n;
    const anchor = `ag95-model-menu-${server.key}-${m.key}`;
    const menu = env.st.menu;
    const menuOpen = menu.kind !== "closed" && menu.target.server === server.key && menu.target.providerId === m.providerId && menu.target.id === m.id;
    return ui.row(
        {
            key: `ag95-model-${server.key}-${m.key}`,
            w: "full",
            h: 34,
            pl: 28,
            pr: 8,
            gap: 8,
            align: "center",
            radius: 6,
            hover: "surface-hover",
            selected: menuOpen,
            hoverGroup: true,
            opacity: m.enabled ? 1 : 0.6,
            help: m.enabled ? undefined : I18n.T("model.disabledHelp"),
        },
        compact([
            ui.rich(
                compact([
                    { text: m.name, color: "text-base" },
                    m.name !== m.id ? { text: `  ${m.id}`, size: 12, color: "text-weaker" } : null,
                ]),
                { size: 13, truncate: true, shrink: true, minW: 0, grow: 1 }
            ),
            m.renamed ? ui.badge({ text: I18n.T("model.renamed") }) : null,
            ui.box({ revealOnHover: !menuOpen }, [
                ui.iconButton({
                    key: anchor,
                    icon: "outline-dots",
                    size: "small",
                    variant: "ghost-muted",
                    label: I18n.T("model.options"),
                    menuTrigger: true,
                    onPress: () =>
                        env.openMenu({ server: server.key, providerId: m.providerId, id: m.id, name: m.name, renamed: m.renamed }, anchor),
                }),
            ]),
            ui.switch({
                key: `ag95-model-switch-${server.key}-${m.key}`,
                checked: m.enabled,
                label: m.name,
                onChange: (event) => env.setEnabled(server.key, m, event.checked),
            }),
        ])
    );
}

// --- Model menu ----------------------------------------------------------------------------------

function menuItem(key, icon, text, onPress) {
    return ui.row(
        {
            key,
            w: "full",
            h: 30,
            px: 8,
            gap: 8,
            align: "center",
            radius: 4,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: text,
            focusable: true,
            onPress,
        },
        [ui.icon(icon, { size: 16, color: "icon-base" }), ui.text(text, { size: 13, color: "text-chrome", grow: 1 })]
    );
}

view.modelMenu = function modelMenu(env, v) {
    const I18n = env.I18n;
    const menu = env.st.menu;
    if (menu.kind === "closed") {
        return null;
    }
    const card = { key: "ag95-menu-card", w: 240, pad: 4, gap: 2, radius: 8, fill: "surface-1", shadow: "floating" };
    if (menu.kind === "busy") {
        return ui.col(card, [ui.row({ w: "full", py: 10, justify: "center" }, [ui.loader({ size: 16 })])]);
    }
    if (menu.kind === "rename") {
        return ui.col(Object.assign({}, card, { pad: 8, gap: 8 }), [
            ui.field({ key: "ag95-rename", editor: env.renameEditor, size: "small", onSubmit: () => env.rename() }),
            ui.row({ w: "full", gap: 6, justify: "end" }, [
                ui.button({ key: "ag95-rename-cancel", text: I18n.T("menu.cancel"), size: "small", variant: "ghost", onPress: () => env.closeMenu() }),
                ui.button({ key: "ag95-rename-save", text: I18n.T("menu.save"), size: "small", variant: "primary", onPress: () => env.rename() }),
            ]),
        ]);
    }
    return ui.col(
        card,
        compact([
            menuItem("ag95-menu-rename", "pencil-line", I18n.T("menu.rename"), () => env.startRename()),
            menu.target.renamed ? menuItem("ag95-menu-reset", "refresh", I18n.T("menu.reset"), () => env.resetName()) : null,
        ])
    );
};

module.exports = view;
