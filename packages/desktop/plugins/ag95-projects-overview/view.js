// The overview's drawing: the full-window layer under the titlebar, the projects column and the
// sessions column side by side in a resizable split, and the session menu popover.

const ui = require("@opencode/ui");
const model = require("./model.js");

const view = {};

// The titlebar row the layer leaves uncovered: Windows' and Rune-framed Linux's 44, the 36 top
// tabs keep elsewhere.
function topInset(platform) {
    return platform === "windows" || platform === "linux" ? 44 : 36;
}

function noop() {}

function compact(list) {
    return list.filter((n) => n !== null && n !== undefined && n !== false);
}

function avatar(project, size) {
    if (project.id === model.NO_PROJECT) {
        return ui.box({ w: size, h: size, radius: Math.round(size / 4), fill: "surface-3", center: true }, [
            ui.icon("sessions-stack", { size: Math.round(size * 0.7), color: "icon-weak" }),
        ]);
    }
    return ui.box({ w: size, h: size, radius: Math.round(size / 4), fill: project.color, center: true }, [
        ui.text(model.initial(project.name), {
            size: Math.round(size * 0.5),
            weight: "semibold",
            color: "avatar-text",
            noWrap: true,
        }),
    ]);
}

view.overlay = function overlay(env, v) {
    const st = env.st;
    if (st.overlay.kind !== "open") {
        return null;
    }
    const version = [
        env.changed.Version(),
        env.projectSearch.Version(),
        env.sessionSearch.Version(),
        v.dark ? 1 : 0,
        env.I18n.Locale().id || "",
    ].join("|");
    return v.Memo("ag95-projects-overview", version, () =>
        ui.frame(
            {
                key: "ag95-projects-overview-root",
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
                ui.row({ key: "ag95-body", w: "full", grow: 1, minH: 0, justify: "center", px: 24, pt: 20 }, [
                    ui.row({ key: "ag95-grid", w: "full", maxW: 1240, h: "full", minH: 0 }, [
                        ui.splitPane(
                            {
                                key: "ag95-split",
                                size: env.st.width,
                                minSize: env.widthMin,
                                maxSize: env.widthMax,
                                onResize: (event) => env.onResize(event.size),
                            },
                            [projectsColumn(env), sessionsColumn(env, v)]
                        ),
                    ]),
                ]),
            ]
        )
    );
};

// --- Projects ------------------------------------------------------------------------------------

function projectsColumn(env) {
    const I18n = env.I18n;
    const query = env.projectSearch.Text();
    const servers = env.Servers.List();
    const ready = servers.filter((s) => s.state === "ready");
    const many = servers.length > 1;
    const sel = env.selection();
    const hiddenStore = env.hidden();
    const groups = [];
    const missing = [];
    const hiddenRows = [];
    let shown = 0;
    for (const server of servers) {
        const state = env.st.projects[server.key];
        const rawData = state && state.data ? state.data : null;
        const data = rawData ? model.splitHidden(rawData, hiddenStore[server.key]) : null;
        const live = data ? data.live.filter((p) => model.matches(query, p.name, p.canonical)) : [];
        if (data) {
            for (const p of data.missing) {
                if (model.matches(query, p.name, p.canonical)) {
                    missing.push({ server, project: p });
                }
            }
            for (const row of data.hidden) {
                if (model.matches(query, row.project.name, row.project.canonical)) {
                    hiddenRows.push({ server, project: row.project, missing: row.missing });
                }
            }
        }
        if (query.trim().length > 0 && live.length === 0) {
            continue;
        }
        shown += live.length;
        const collapsed = query.trim().length === 0 && many && env.collapsed()[server.key] === true;
        if (many) {
            groups.push(serverHeader(env, server, state, collapsed, data ? data.live.length : 0));
        }
        if (!collapsed) {
            if (!data) {
                groups.push(serverStatus(env, server, state));
            } else {
                const none = model.noProject(I18n.T("noProject.name"));
                if (model.matches(query, none.name)) {
                    groups.push(projectRow(env, server, none, false, sel, false, false));
                }
                for (const p of live) {
                    groups.push(projectRow(env, server, p, false, sel, false, false));
                }
                if (state.kind === "failed") {
                    groups.push(serverStatus(env, server, state));
                }
            }
        }
    }
    if (missing.length > 0) {
        const searching = query.trim().length > 0;
        const openMissing = searching || env.missingOpen();
        groups.push(missingHeader(env, missing.length, openMissing, searching));
        if (openMissing) {
            for (const m of missing) {
                groups.push(projectRow(env, m.server, m.project, true, sel, many, false));
            }
        }
    }
    if (hiddenRows.length > 0) {
        const searching = query.trim().length > 0;
        const openHidden = searching || env.hiddenOpen();
        groups.push(hiddenHeader(env, hiddenRows.length, openHidden, searching));
        if (openHidden) {
            for (const m of hiddenRows) {
                groups.push(projectRow(env, m.server, m.project, m.missing, sel, many, true));
            }
        }
    }
    if (shown === 0 && missing.length === 0 && hiddenRows.length === 0 && ready.every((s) => env.st.projects[s.key] && env.st.projects[s.key].kind !== "loading")) {
        groups.push(
            ui.text(I18n.T(query.trim().length > 0 ? "projects.noMatch" : "projects.empty"), {
                size: 13,
                color: "text-weaker",
                px: 8,
                py: 12,
            })
        );
    }
    const addable = ready.length > 0;
    return ui.col({ key: "ag95-projects", w: "full", h: "full", minH: 0, gap: 10, pb: 16, pr: 6 }, [
        ui.row({ w: "full", h: 28, align: "center", gap: 8, px: 4 }, [
            ui.text(I18n.T("projects.title"), { size: 13, weight: "medium", color: "text-strong", grow: 1 }),
            ui.iconButton({
                key: "ag95-add-project",
                icon: "folder-add-left",
                size: "small",
                variant: "ghost-muted",
                label: I18n.T("projects.add"),
                help: I18n.T("projects.add"),
                disabled: !addable,
                onPress: () => {
                    const current = ready.find((s) => s.current) || ready[0];
                    env.addProject(sel && ready.some((s) => s.key === sel.server) ? sel.server : current.key);
                },
            }),
        ]),
        ui.field({
            key: "ag95-project-search",
            editor: env.projectSearch,
            placeholder: I18n.T("projects.search"),
            icon: "magnifying-glass",
            clearable: query.length > 0,
            size: "small",
        }),
        ui.col({ key: "ag95-project-list", w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, gap: 2 }, groups),
    ]);
}

function serverHeader(env, server, state, collapsed, count) {
    const loading = state && state.kind === "loading";
    return ui.row(
        {
            key: `ag95-server-${server.key}`,
            w: "full",
            h: 28,
            px: 6,
            gap: 6,
            align: "center",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: server.name,
            onPress: () => env.toggleServer(server.key),
            mt: 6,
        },
        compact([
            ui.icon(collapsed ? "chevron-right" : "chevron-down", { size: 14, color: "icon-weak" }),
            ui.text(server.name, { size: 12, weight: "medium", color: "text-weak", truncate: true, shrink: true, minW: 0, grow: 1 }),
            loading ? ui.loader({ size: 12 }) : null,
            !loading && count > 0 ? ui.text(String(count), { size: 12, color: "text-weaker" }) : null,
        ])
    );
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
            onPress: () => env.loadProjects(server.key),
        }),
    ]);
}

function missingHeader(env, count, open, searching) {
    return ui.row(
        {
            key: "ag95-missing",
            w: "full",
            h: 28,
            px: 6,
            gap: 6,
            align: "center",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: env.I18n.T("projects.missing"),
            help: env.I18n.T("projects.missingHelp"),
            disabled: searching,
            onPress: () => env.toggleMissing(),
            mt: 10,
        },
        [
            ui.icon(open ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" }),
            ui.text(env.I18n.T("projects.missing"), { size: 12, weight: "medium", color: "text-weak", grow: 1 }),
            ui.text(String(count), { size: 12, color: "text-weaker" }),
        ]
    );
}

function hiddenHeader(env, count, open, searching) {
    return ui.row(
        {
            key: "ag95-hidden",
            w: "full",
            h: 28,
            px: 6,
            gap: 6,
            align: "center",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: env.I18n.T("projects.hidden"),
            help: env.I18n.T("projects.hiddenHelp"),
            disabled: searching,
            onPress: () => env.toggleHiddenOpen(),
            mt: 10,
        },
        [
            ui.icon(open ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" }),
            ui.text(env.I18n.T("projects.hidden"), { size: 12, weight: "medium", color: "text-weak", grow: 1 }),
            ui.text(String(count), { size: 12, color: "text-weaker" }),
        ]
    );
}

function projectRow(env, server, project, missing, sel, showServer, hidden) {
    const selected = !!sel && sel.server === server.key && (project.id === sel.id || project.ids.includes(sel.id));
    const menu = env.st.menu;
    const menuTarget = menu.kind === "project-menu" ? menu.target : null;
    const menuOpen = !!menuTarget && menuTarget.server === server.key && menuTarget.id === project.id;
    const canToggleHidden = project.id !== model.NO_PROJECT && (hidden || !missing);
    const anchor = `ag95-project-menu-${server.key}-${project.id}`;
    return ui.row(
        {
            key: `ag95-project-${server.key}-${project.id}`,
            w: "full",
            h: 32,
            px: 8,
            gap: 8,
            align: "center",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            selected,
            role: "button",
            label: project.name,
            help: project.canonical || env.I18n.T("noProject.help"),
            helpSide: "right",
            opacity: missing ? 0.6 : hidden ? 0.75 : 1,
            onPress: () => env.select(server.key, project.id),
        },
        compact([
            avatar(project, 20),
            // One text, so the hint never squeezes the name out: the line truncates at its end.
            ui.rich(
                compact([
                    { text: project.name, weight: selected ? "medium" : "regular", color: selected ? "text-strong" : "text-base" },
                    project.hint ? { text: `  ${project.hint}`, size: 12, color: "text-weaker" } : null,
                ]),
                { size: 13, truncate: true, shrink: true, minW: 0, grow: 1 }
            ),
            (missing || hidden) && showServer ? ui.text(server.name, { size: 11, color: "text-weaker", noWrap: true }) : null,
            hidden ? ui.badge({ text: env.I18n.T("projects.hidden") }) : null,
            missing ? ui.badge({ text: env.I18n.T("projects.missing") }) : null,
            canToggleHidden
                ? ui.box({ revealOnHover: !menuOpen }, [
                      ui.iconButton({
                          key: anchor,
                          icon: "outline-dots",
                          size: "small",
                          variant: "ghost-muted",
                          label: env.I18n.T("projects.options"),
                          menuTrigger: true,
                          onPress: () => env.openProjectMenu(server.key, project.id, hidden, anchor),
                      }),
                  ])
                : null,
        ])
    );
}

// --- Sessions ------------------------------------------------------------------------------------

function sessionsColumn(env, v) {
    const I18n = env.I18n;
    const sel = env.selection();
    const found = env.findProject(sel);
    /** @type {UiBoxProps} */
    const props = { key: "ag95-sessions", w: "full", maxW: 760, h: "full", minH: 0, pl: 12, gap: 10, pb: 16 };
    if (!found) {
        return ui.col(Object.assign({}, props, { center: true }), [
            ui.text(I18n.T("sessions.pick"), { size: 13, color: "text-weaker" }),
        ]);
    }
    const project = found.project;
    const header = ui.row({ w: "full", minH: 28, align: "center", gap: 10 }, [
        avatar(project, 24),
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
            ui.text(project.name, { size: 14, weight: "semibold", color: "text-strong", truncate: true }),
            ui.text(found.none ? I18n.T("noProject.help") : project.canonical, { size: 12, color: "text-weaker", truncate: true, selectable: !found.none }),
        ]),
        ui.button({
            key: "ag95-new-session",
            text: I18n.T("sessions.new"),
            icon: "new-session",
            size: "small",
            variant: "primary",
            disabled: found.missing,
            help: found.missing ? I18n.T("projects.missingHelp") : undefined,
            onPress: () => env.newSession(),
        }),
    ]);
    const query = env.sessionSearch.Text();
    const search = ui.field({
        key: "ag95-session-search",
        editor: env.sessionSearch,
        placeholder: I18n.T("sessions.search"),
        icon: "magnifying-glass",
        clearable: query.length > 0,
        size: "small",
    });
    return ui.col(props, [header, search, sessionList(env, v, sel, query)]);
}

function sessionList(env, v, sel, query) {
    const I18n = env.I18n;
    const state = env.st.sessions;
    if (state.kind === "failed") {
        return ui.row({ w: "full", gap: 8, align: "center", py: 8 }, [
            ui.text(I18n.T("sessions.failed"), { size: 13, color: "status-danger", grow: 1, help: state.error }),
            ui.button({ key: "ag95-sessions-retry", text: I18n.T("server.retry"), size: "small", variant: "ghost", onPress: () => env.loadSessions(false) }),
        ]);
    }
    const items = state.kind === "ready" || state.kind === "loading" ? state.items : [];
    if (items.length === 0) {
        if (state.kind !== "ready") {
            return ui.row({ w: "full", py: 12, justify: "center" }, [ui.loader({ size: 16 })]);
        }
        return ui.text(I18n.T("sessions.empty"), { size: 13, color: "text-weaker", px: 8, py: 12 });
    }
    const filtered = items.filter((s) => model.matches(query, s.title || I18n.T("sessions.untitled")));
    if (filtered.length === 0) {
        return ui.text(I18n.T("sessions.noMatch"), { size: 13, color: "text-weaker", px: 8, py: 12 });
    }
    const now = env.System.Now();
    const rows = model.sessionRows(filtered, now, (ms) => env.System.UtcOffset(ms));
    const more = state.next ? 1 : 0;
    const menuTarget = env.st.menu.kind !== "closed" ? env.st.menu.target.id : null;
    return ui.virtualList({
        key: "ag95-session-list",
        w: "full",
        grow: 1,
        minH: 0,
        count: rows.length + more,
        estimatedRowHeight: 34,
        version: `${env.st.listVersion}|${query}|${menuTarget || ""}|${Math.floor(now / 60000)}|${state.kind}`,
        rowKey: (i) => (i < rows.length ? rows[i].key : "more"),
        renderRow: (i) => {
            if (i >= rows.length) {
                return ui.row({ key: "ag95-more", w: "full", py: 8, justify: "center" }, [
                    ui.button({
                        key: "ag95-more-button",
                        text: I18n.T("sessions.more"),
                        size: "small",
                        variant: "ghost",
                        loading: state.kind === "loading",
                        onPress: () => env.loadSessions(true),
                    }),
                ]);
            }
            const row = rows[i];
            if (row.kind === "header") {
                return ui.text(I18n.T(`group.${row.group}`), {
                    key: row.key,
                    size: 12,
                    weight: "medium",
                    color: "text-weak",
                    px: 8,
                    pt: i === 0 ? 4 : 14,
                    pb: 4,
                });
            }
            return sessionRow(env, sel, row.session, now, menuTarget === row.session.id);
        },
    });
}

function sessionRow(env, sel, session, now, menuOpen) {
    const I18n = env.I18n;
    const title = session.title.trim().length > 0 ? session.title : I18n.T("sessions.untitled");
    const anchor = `ag95-session-menu-${session.id}`;
    return ui.row(
        {
            key: `ag95-session-${session.id}`,
            w: "full",
            h: 34,
            px: 8,
            gap: 8,
            align: "center",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            selected: menuOpen,
            hoverGroup: true,
            role: "button",
            label: title,
            onPress: () => env.openSession(session.id, true),
            onMiddlePress: () => env.openSession(session.id, false),
        },
        [
            ui.text(title, { size: 13, color: "text-base", truncate: true, shrink: true, minW: 0, grow: 1 }),
            ui.text(model.relative(I18n, session.updated, now), { size: 12, color: "text-weaker", noWrap: true }),
            ui.box({ revealOnHover: !menuOpen }, [
                ui.iconButton({
                    key: anchor,
                    icon: "outline-dots",
                    size: "small",
                    variant: "ghost-muted",
                    label: I18n.T("sessions.options"),
                    menuTrigger: true,
                    onPress: () => env.openMenu({ server: sel.server, id: session.id, title: session.title }, anchor),
                }),
            ]),
        ]
    );
}

// --- Session menu --------------------------------------------------------------------------------

function menuItem(key, icon, text, danger, onPress) {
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
        [
            ui.icon(icon, { size: 16, color: danger ? "status-danger" : "icon-base" }),
            ui.text(text, { size: 13, color: danger ? "status-danger" : "text-chrome", grow: 1 }),
        ]
    );
}

view.sessionMenu = function sessionMenu(env, v) {
    const I18n = env.I18n;
    const menu = env.st.menu;
    if (menu.kind === "closed") {
        return null;
    }
    /** @type {UiBoxProps} */
    const card = { key: "ag95-menu-card", w: 240, pad: 4, gap: 2, radius: 8, fill: "surface-1", shadow: "floating" };
    if (menu.kind === "project-menu") {
        const target = menu.target;
        return ui.col(card, [
            menuItem(
                "ag95-menu-toggle-hidden",
                target.hidden ? "eye" : "outline-eye-slash",
                I18n.T(target.hidden ? "projects.unhide" : "projects.hide"),
                false,
                () => env.setHidden(target.server, target.id, !target.hidden)
            ),
        ]);
    }
    if (menu.kind === "busy") {
        return ui.col(card, [ui.row({ w: "full", py: 10, justify: "center" }, [ui.loader({ size: 16 })])]);
    }
    if (menu.kind === "rename") {
        return ui.col(Object.assign({}, card, { pad: 8, gap: 8 }), [
            ui.field({
                key: "ag95-rename",
                editor: env.renameEditor,
                size: "small",
                onSubmit: () => env.rename(),
            }),
            ui.row({ w: "full", gap: 6, justify: "end" }, [
                ui.button({ key: "ag95-rename-cancel", text: I18n.T("menu.cancel"), size: "small", variant: "ghost", onPress: () => env.closeMenu() }),
                ui.button({ key: "ag95-rename-save", text: I18n.T("menu.save"), size: "small", variant: "primary", onPress: () => env.rename() }),
            ]),
        ]);
    }
    if (menu.kind === "confirm") {
        const title = menu.target.title.trim().length > 0 ? menu.target.title : I18n.T("sessions.untitled");
        return ui.col(Object.assign({}, card, { pad: 10, gap: 10 }), [
            ui.text(I18n.T("menu.deleteConfirm", { title }), { size: 13, color: "text-base", wrap: true }),
            ui.row({ w: "full", gap: 6, justify: "end" }, [
                ui.button({ key: "ag95-delete-cancel", text: I18n.T("menu.cancel"), size: "small", variant: "ghost", autofocus: true, onPress: () => env.closeMenu() }),
                ui.button({ key: "ag95-delete-confirm", text: I18n.T("menu.delete"), size: "small", variant: "danger", onPress: () => env.remove() }),
            ]),
        ]);
    }
    return ui.col(card, [
        menuItem("ag95-menu-rename", "pencil-line", I18n.T("menu.rename"), false, () => env.menuTo("rename")),
        menuItem("ag95-menu-delete", "trash", I18n.T("menu.delete"), true, () => env.menuTo("confirm")),
    ]);
};

module.exports = view;
