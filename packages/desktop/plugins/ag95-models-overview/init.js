// ag95-models-overview: an overview drawn over the window below the titlebar, toggled by a titlebar pill.
// Every listed server's providers and models, with a search, a switch to enable or disable each model and
// a menu to rename it or reset its name. Names and the disabled flag live in the server's global config
// (`providers.<id>.models.<id>.name` / `.disabled`), written through PATCH /api/experimental/config.
// A disabled model drops out of the server's model list, so the config is read too to keep listing it.
// The header has a non-persisted "Hide disabled models" switch; it starts ON and the choice is not stored.

const plugin = require("@opencode/plugin");
const model = require("./model.js");
const view = require("./view.js");

module.exports = plugin.defineWindow((ctx) => {
    const Servers = ctx.GetService("Servers");
    const Server = ctx.GetService("Server");
    const Tabs = ctx.GetService("Tabs");
    const Store = ctx.GetService("Store");
    const I18n = ctx.GetService("I18n");
    const Popover = ctx.GetService("Popover");
    const Toast = ctx.GetService("Toast");
    const App = ctx.GetService("App");

    const changed = ctx.CreateSignal();
    const search = ctx.CreateEditor("");
    const renameEditor = ctx.CreateEditor("");
    const openStore = Store.Value("open", {});

    // overlay: { kind: "closed" } | { kind: "open", activeTab }
    // servers[key]: { kind: "loading" | "ready" | "failed", groups, error }
    // menu: { kind: "closed" } | { kind: "menu", target } | { kind: "rename", target } | { kind: "busy", target }
    const st = {
        overlay: { kind: "closed" },
        servers: {},
        menu: { kind: "closed" },
        version: 0,
        hideDisabled: true,
    };
    const seq = {};

    ctx.BindHotState(
        () => ({ open: st.overlay.kind === "open" }),
        (saved) => {
            if (saved && saved.open === true) {
                st.overlay = { kind: "open", activeTab: activeTabId() };
            }
        }
    );

    function activeTabId() {
        const active = Tabs.List().find((t) => t.active);
        return active ? active.id : null;
    }

    function redraw() {
        st.version++;
        changed.Fire();
    }

    // --- Overlay -------------------------------------------------------------------------------

    function open() {
        if (st.overlay.kind === "open") {
            return;
        }
        st.overlay = { kind: "open", activeTab: activeTabId() };
        refresh();
        redraw();
    }

    function close() {
        if (st.overlay.kind === "closed") {
            return;
        }
        st.overlay = { kind: "closed" };
        st.menu = { kind: "closed" };
        Popover.Close();
        redraw();
    }

    function toggle() {
        if (st.overlay.kind === "open") {
            close();
        } else {
            open();
        }
    }

    // A tab the user picks elsewhere shows that tab.
    Tabs.Changed.Connect(() => {
        if (st.overlay.kind === "open" && activeTabId() !== st.overlay.activeTab) {
            close();
        }
    });

    // --- Data ----------------------------------------------------------------------------------

    async function load(server) {
        const token = (seq[server] || 0) + 1;
        seq[server] = token;
        const prev = st.servers[server];
        st.servers[server] = { kind: "loading", groups: prev ? prev.groups : null, error: "" };
        redraw();
        const opts = { server };
        const [models, providers, config] = await Promise.all([
            Server.RequestAsync("GET", "/api/model", undefined, opts),
            Server.RequestAsync("GET", "/api/provider", undefined, opts),
            Server.RequestAsync("GET", "/api/config", undefined, opts),
        ]);
        if (seq[server] !== token) {
            return;
        }
        const failed = [models, config].find((r) => !(r.ok && r.json));
        if (failed || !Array.isArray(models.json.data)) {
            const bad = failed || models;
            st.servers[server] = { kind: "failed", groups: prev ? prev.groups : null, error: bad.error || `HTTP ${bad.status}` };
            redraw();
            return;
        }
        const names = providers.ok && providers.json && Array.isArray(providers.json.data) ? providers.json.data : [];
        const groups = model.build(models.json.data, names, model.readConfig(config.json));
        st.servers[server] = { kind: "ready", groups, error: "" };
        redraw();
    }

    function refresh() {
        for (const s of Servers.List()) {
            if (s.state === "ready") {
                load(s.key);
            }
        }
    }

    Servers.Changed.Connect(() => {
        if (st.overlay.kind !== "open") {
            return;
        }
        for (const s of Servers.List()) {
            if (s.state === "ready" && !st.servers[s.key]) {
                load(s.key);
            }
        }
        redraw();
    });

    // --- Changes -------------------------------------------------------------------------------

    // Applies edits to the drawn list at once; the reload that follows a write confirms them.
    function applyLocal(server, edits) {
        const state = st.servers[server];
        if (!state || !state.groups) {
            return;
        }
        for (const e of edits) {
            const g = state.groups.find((x) => x.id === e.providerId);
            const m = g ? g.models.find((x) => x.id === e.modelId) : null;
            if (!m) {
                continue;
            }
            if (e.disabled !== undefined) {
                m.enabled = e.disabled === null || e.disabled === false;
            }
            if (typeof e.name === "string") {
                m.name = e.name;
                m.renamed = true;
            } else if (e.name === null) {
                m.renamed = false;
            }
        }
    }

    // edits: [{ providerId, modelId, name?, disabled? }], a field of null removes it from the config.
    async function write(server, edits, errorKey) {
        const providers = {};
        for (const e of edits) {
            const p = providers[e.providerId] || (providers[e.providerId] = { models: {} });
            const m = p.models[e.modelId] || (p.models[e.modelId] = {});
            if (e.name !== undefined) {
                m.name = e.name;
            }
            if (e.disabled !== undefined) {
                m.disabled = e.disabled;
            }
        }
        const res = await Server.RequestAsync("PATCH", "/api/experimental/config", { providers }, { server });
        if (!res.ok) {
            Toast.Error(I18n.T(errorKey), res.error || `HTTP ${res.status}`);
            load(server);
            return false;
        }
        applyLocal(server, edits);
        redraw();
        load(server);
        return true;
    }

    function setEnabled(server, m, enabled) {
        applyLocal(server, [{ providerId: m.providerId, modelId: m.id, disabled: enabled ? null : true }]);
        redraw();
        return write(server, [{ providerId: m.providerId, modelId: m.id, disabled: enabled ? null : true }], "error.toggle");
    }

    function setProviderEnabled(server, group, enabled) {
        const edits = group.models
            .filter((m) => m.enabled !== enabled)
            .map((m) => ({ providerId: m.providerId, modelId: m.id, disabled: enabled ? null : true }));
        if (edits.length === 0) {
            return;
        }
        applyLocal(server, edits);
        redraw();
        write(server, edits, "error.toggle");
    }

    function setHideDisabled(value) {
        st.hideDisabled = value === true;
        redraw();
    }

    // --- Model menu ------------------------------------------------------------------------------

    function openMenu(target, anchorKey) {
        st.menu = { kind: "menu", target };
        Popover.Open({ id: "model-menu", anchorKey, triggerKey: anchorKey, side: "bottom", align: "end", gap: 4 });
        redraw();
    }

    function startRename() {
        if (st.menu.kind !== "menu") {
            return;
        }
        st.menu = { kind: "rename", target: st.menu.target };
        renameEditor.SetText(st.menu.target.name);
        task.defer(() => {
            renameEditor.Focus();
            renameEditor.SelectAll();
        });
        redraw();
    }

    function closeMenu() {
        st.menu = { kind: "closed" };
        Popover.Close();
        redraw();
    }

    async function rename() {
        if (st.menu.kind !== "rename") {
            return;
        }
        const target = st.menu.target;
        const name = renameEditor.Text().trim();
        if (name.length === 0 || name === target.name) {
            closeMenu();
            return;
        }
        st.menu = { kind: "busy", target };
        redraw();
        await write(target.server, [{ providerId: target.providerId, modelId: target.id, name }], "error.rename");
        closeMenu();
    }

    async function resetName() {
        if (st.menu.kind !== "menu") {
            return;
        }
        const target = st.menu.target;
        st.menu = { kind: "busy", target };
        redraw();
        await write(target.server, [{ providerId: target.providerId, modelId: target.id, name: null }], "error.reset");
        closeMenu();
    }

    function toggleOpen(id) {
        const open = Object.assign({}, openStore.Get());
        if (open[id]) {
            delete open[id];
        } else {
            open[id] = true;
        }
        openStore.Set(open);
        redraw();
    }

    // --- Contributions -------------------------------------------------------------------------

    const env = {
        I18n,
        Servers,
        st,
        platform: App.Platform,
        search,
        renameEditor,
        changed,
        isOpen: () => openStore.Get(),
        toggleOpen,
        load,
        refresh,
        setEnabled,
        setProviderEnabled,
        setHideDisabled,
        openMenu,
        startRename,
        resetName,
        closeMenu,
        rename,
        close,
    };

    ctx.AddTitlebarItem({
        id: "toggle",
        show: () => ({
            label: I18n.T("button.label"),
            title: I18n.T("button.title"),
            icon: "models",
            pressed: st.overlay.kind === "open",
        }),
        run: toggle,
    });

    ctx.AddCommand({
        id: "toggle",
        title: I18n.T("command.toggle"),
        run: () => {
            toggle();
            return null;
        },
    });

    ctx.AddSlot({
        id: "overview",
        at: "window.overlay",
        render: (v) => view.overlay(env, v),
    });

    ctx.AddPopover({
        id: "model-menu",
        width: 240,
        render: (v) => view.modelMenu(env, v),
    });

    search.Changed.Connect(redraw);

    if (st.overlay.kind === "open") {
        refresh();
    }
});
