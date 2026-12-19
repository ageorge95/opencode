// ag95-projects-overview: a Home-style overview drawn over the window below the titlebar, toggled by a
// titlebar pill. Projects of every listed server on the left (search, a resizable column, a
// Missing section for projects whose folder is gone), the picked project's sessions on the right
// (search, date groups, rename and delete). It owns all of its state and talks to the servers
// only through the plugin API.

const plugin = require("@opencode/plugin");
const model = require("./model.js");
const view = require("./view.js");

const WIDTH_DEFAULT = 256;
const WIDTH_MIN = 220;
const WIDTH_MAX = 600;
const PAGE = 200;
// How far the No project entry reads the server's sessions before offering "Load more".
const ORPHANS_WANTED = 200;
const ORPHANS_SCAN = 2000;
// The app restores and focuses its tabs while it starts: that is not the user picking a tab.
const STARTUP_GRACE_MS = 4000;
// Session events that change what the list shows; streaming deltas are left out.
const SESSION_EVENTS = [
    "session.created",
    "session.deleted",
    "session.renamed",
    "session.archived",
    "session.unarchived",
    "session.moved",
    "session.forked",
    "session.idle",
];

module.exports = plugin.defineWindow((ctx) => {
    const Servers = ctx.GetService("Servers");
    const Server = ctx.GetService("Server");
    const Tabs = ctx.GetService("Tabs");
    const Layout = ctx.GetService("Layout");
    const Store = ctx.GetService("Store");
    const I18n = ctx.GetService("I18n");
    const System = ctx.GetService("System");
    const Popover = ctx.GetService("Popover");
    const Toast = ctx.GetService("Toast");
    const App = ctx.GetService("App");

    const windows = App.Platform === "windows";
    const changed = ctx.CreateSignal();
    const projectSearch = ctx.CreateEditor("");
    const sessionSearch = ctx.CreateEditor("");
    const renameEditor = ctx.CreateEditor("");

    const widthStore = Store.Value("width", WIDTH_DEFAULT);
    const selectionStore = Store.Value("selection", null);
    const collapsedStore = Store.Value("collapsed", {});
    const missingStore = Store.Value("missingOpen", false);
    const hiddenStore = Store.Value("hidden", {});
    const hiddenOpenStore = Store.Value("hiddenOpen", false);

    // overlay: { kind: "closed" } | { kind: "open", activeTab, until }
    // projects[server]: { kind: "loading", data } | { kind: "ready", data } | { kind: "failed", error, data }
    // sessions: { kind: "idle" } | { kind: "loading", key, items, next } | { kind: "ready", key, items, next }
    //         | { kind: "failed", key, error }   (next: { [projectId]: cursor } | null)
    // menu: { kind: "closed" } | { kind: "menu", target } | { kind: "rename", target }
    //     | { kind: "confirm", target } | { kind: "busy", target }
    //     | { kind: "project-menu", target: { server, id, hidden } }
    const st = {
        /** @type {{ kind: "closed" } | { kind: "open", activeTab: string | null, until: number }} */
        overlay: { kind: "open", activeTab: activeTabId(), until: System.Now() + STARTUP_GRACE_MS },
        projects: {},
        // Per server, the live projects whose folders the last check found gone.
        gone: {},
        sessions: { kind: "idle" },
        menu: { kind: "closed" },
        width: clampWidth(widthStore.Get()),
        listVersion: 0,
    };
    const seq = { projects: {}, sessions: 0 };
    let sessionsDirty = false;
    let refreshTask = null;

    ctx.BindHotState(
        () => ({ open: st.overlay.kind === "open" }),
        (saved) => {
            if (saved && saved.open === false) {
                st.overlay = { kind: "closed" };
            }
        }
    );

    function clampWidth(w) {
        const n = Number(w);
        return Number.isFinite(n) ? Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(n))) : WIDTH_DEFAULT;
    }

    function activeTabId() {
        const active = Tabs.List().find((t) => t.active);
        return active ? active.id : null;
    }

    function redraw() {
        changed.Fire();
    }

    function selection() {
        const sel = selectionStore.Get();
        return sel && typeof sel.server === "string" && typeof sel.id === "string" ? sel : null;
    }

    function selKey(sel) {
        return sel ? `${sel.server}|${sel.id}` : "";
    }

    // --- Overlay -------------------------------------------------------------------------------

    function open() {
        if (st.overlay.kind === "open") {
            return;
        }
        st.overlay = { kind: "open", activeTab: activeTabId(), until: 0 };
        refreshProjects();
        if (sessionsDirty || st.sessions.kind === "idle") {
            loadSessions(false);
        }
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

    // A tab the user picks elsewhere (the tab strip, a new tab) shows that tab.
    Tabs.Changed.Connect(() => {
        if (st.overlay.kind !== "open") {
            return;
        }
        const now = activeTabId();
        if (now === st.overlay.activeTab) {
            return;
        }
        if (System.Now() < st.overlay.until) {
            st.overlay = Object.assign({}, st.overlay, { activeTab: now });
            return;
        }
        close();
    });

    // --- Projects ------------------------------------------------------------------------------

    async function loadProjects(server) {
        const token = (seq.projects[server] || 0) + 1;
        seq.projects[server] = token;
        const prev = st.projects[server];
        st.projects[server] = { kind: "loading", data: prev && prev.data ? prev.data : null };
        redraw();
        const res = await Server.RequestAsync("GET", "/api/project?archived=true", undefined, { server });
        if (seq.projects[server] !== token) {
            return;
        }
        const data = st.projects[server].data;
        if (res.ok && Array.isArray(res.json)) {
            const split = model.splitProjects(res.json, windows);
            st.projects[server] = { kind: "ready", data: model.withGone(split, st.gone[server] || new Set()) };
            redraw();
            ensureSelection();
            checkFolders(server, token, split);
            return;
        }
        st.projects[server] = { kind: "failed", error: res.error || `HTTP ${res.status}`, data };
        redraw();
        ensureSelection();
    }

    // The server archives a project whose folders are gone only in an hourly sweep, and only
    // once the project has been idle for an hour, so a folder deleted since stays listed. Ask
    // the server for each live project's folders and list the ones with none left as missing.
    // Only a 404 counts as gone: a failure or a timeout keeps the project, as the sweep does.
    async function folderExists(server, dir) {
        const res = await Server.RequestAsync("GET", `/api/fs/list?path=${Server.EncodeUri(dir)}`, undefined, { server, timeout: 15 });
        return res.status !== 404;
    }

    async function checkFolders(server, token, split) {
        const queue = split.live.slice();
        const gone = new Set();
        const worker = async () => {
            while (queue.length > 0 && seq.projects[server] === token) {
                const p = queue.shift();
                let present = false;
                for (const dir of p.folders) {
                    if (await folderExists(server, dir)) {
                        present = true;
                        break;
                    }
                }
                if (!present) {
                    gone.add(p.id);
                }
            }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        const state = st.projects[server];
        if (seq.projects[server] !== token || !state || state.kind !== "ready") {
            return;
        }
        const before = st.gone[server] || new Set();
        st.gone[server] = gone;
        if (gone.size === before.size && [...gone].every((id) => before.has(id))) {
            return;
        }
        st.projects[server] = { kind: "ready", data: model.withGone(split, gone) };
        redraw();
        ensureSelection();
    }

    function refreshProjects() {
        for (const s of Servers.List()) {
            if (s.state === "ready") {
                loadProjects(s.key);
            }
        }
    }

    function hiddenPaths(server) {
        const hidden = hiddenStore.Get();
        return hidden && Array.isArray(hidden[server]) ? hidden[server] : [];
    }

    function findProject(sel) {
        const state = sel ? st.projects[sel.server] : null;
        if (!state || !state.data) {
            return null;
        }
        if (sel.id === model.NO_PROJECT) {
            return { project: model.noProject(I18n.T("noProject.name")), missing: false, none: true };
        }
        // A row is its path; a selection saved before carries a server project id instead.
        const owns = (p) => p.id === sel.id || p.ids.includes(sel.id);
        const split = model.splitHidden(state.data, hiddenPaths(sel.server));
        const hidden = split.hidden.find((row) => owns(row.project));
        if (hidden) {
            return { project: hidden.project, missing: hidden.missing, none: false, hidden: true };
        }
        const live = split.live.find(owns);
        if (live) {
            return { project: live, missing: false, none: false };
        }
        const missing = split.missing.find(owns);
        return missing ? { project: missing, missing: true, none: false } : null;
    }

    // Every project id a server's list holds, merged and archived records included.
    function knownIds(server) {
        const state = st.projects[server];
        const ids = new Set();
        if (state && state.data) {
            for (const p of state.data.live.concat(state.data.missing)) {
                for (const id of p.ids) {
                    ids.add(id);
                }
            }
        }
        return ids;
    }

    // Keep a selection once its server answered: the saved one while it still exists, else the
    // most recently active project of the first server that has one.
    function ensureSelection() {
        const sel = selection();
        if (sel && st.projects[sel.server] && st.projects[sel.server].kind !== "ready") {
            return;
        }
        const found = sel ? findProject(sel) : null;
        if (found) {
            // Keep the selection by path from now on.
            if (found.project.id !== sel.id) {
                selectionStore.Set({ server: sel.server, id: found.project.id });
            }
            if (st.sessions.kind === "idle" || st.sessions.key !== selKey(selection())) {
                loadSessions(false);
            }
            return;
        }
        for (const s of Servers.List()) {
            const state = st.projects[s.key];
            if (!state || !state.data) {
                continue;
            }
            const hidden = new Set(hiddenPaths(s.key));
            const first = state.data.live.find((p) => !hidden.has(p.id));
            if (first) {
                select(s.key, first.id);
                return;
            }
        }
    }

    function select(server, id) {
        const sel = selection();
        const current = sel && sel.server === server ? findProject(sel) : null;
        if (current && current.project.id === id) {
            return;
        }
        selectionStore.Set({ server, id });
        sessionSearch.SetText("");
        st.sessions = { kind: "idle" };
        loadSessions(false);
        redraw();
    }

    function toggleServer(server) {
        const collapsed = Object.assign({}, collapsedStore.Get());
        if (collapsed[server]) {
            delete collapsed[server];
        } else {
            collapsed[server] = true;
        }
        collapsedStore.Set(collapsed);
        redraw();
    }

    function toggleMissing() {
        missingStore.Set(!missingStore.Get());
        redraw();
    }

    function toggleHiddenOpen() {
        hiddenOpenStore.Set(!hiddenOpenStore.Get());
        redraw();
    }

    function setHidden(server, id, hide) {
        const current = hiddenStore.Get();
        const next = Object.assign({}, current);
        const list = Array.isArray(next[server]) ? next[server].slice() : [];
        const filtered = list.filter((key) => key !== id);
        if (hide) {
            filtered.push(id);
        }
        if (filtered.length > 0) {
            next[server] = filtered;
        } else {
            delete next[server];
        }
        hiddenStore.Set(next);
        closeMenu();
        ensureSelection();
        redraw();
    }

    function addProject(server) {
        close();
        Layout.OpenProject(server);
    }

    // --- Sessions ------------------------------------------------------------------------------

    async function loadSessions(more) {
        const sel = selection();
        if (!sel) {
            st.sessions = { kind: "idle" };
            redraw();
            return;
        }
        if (st.overlay.kind !== "open") {
            sessionsDirty = true;
            return;
        }
        sessionsDirty = false;
        const key = selKey(sel);
        const token = ++seq.sessions;
        const prev = (st.sessions.kind === "ready" || st.sessions.kind === "loading") && st.sessions.key === key ? st.sessions : null;
        if (more && !(prev && prev.next)) {
            return;
        }
        const items = prev ? prev.items : [];
        st.sessions = { kind: "loading", key, items, next: prev ? prev.next : null };
        redraw();
        if (sel.id === model.NO_PROJECT) {
            await loadOrphans(sel.server, key, token, more ? prev.next.all : null, items);
            return;
        }
        // A row merged from several records lists each one's sessions; "Load more" follows each
        // record's own cursor.
        const found = findProject(sel);
        const ids = found ? found.project.ids : [sel.id];
        const pages = more
            ? Object.keys(prev.next).map((id) => ({ id, path: `/api/session?cursor=${Server.EncodeUri(prev.next[id])}&limit=${PAGE}` }))
            : ids.map((id) => ({
                  id,
                  path: `/api/session?project=${Server.EncodeUri(id)}&parentID=null&archived=false&order=desc&limit=${PAGE}`,
              }));
        const answers = await Promise.all(pages.map((p) => Server.RequestAsync("GET", p.path, undefined, { server: sel.server })));
        if (seq.sessions !== token) {
            return;
        }
        const failed = answers.find((res) => !(res.ok && res.json && Array.isArray(res.json.data)));
        if (failed) {
            st.sessions = { kind: "failed", key, error: failed.error || `HTTP ${failed.status}` };
        } else {
            const merged = more ? items.slice() : [];
            const next = {};
            answers.forEach((res, i) => {
                const page = res.json.data.map(model.session);
                for (const s of page) {
                    if (!merged.some((m) => m.id === s.id)) {
                        merged.push(s);
                    }
                }
                const cursor = res.json.cursor && res.json.cursor.next;
                if (typeof cursor === "string" && page.length >= PAGE) {
                    next[pages[i].id] = cursor;
                }
            });
            merged.sort((a, b) => b.updated - a.updated);
            st.sessions = { kind: "ready", key, items: merged, next: Object.keys(next).length > 0 ? next : null };
        }
        st.listVersion++;
        redraw();
    }

    // No project: sessions started without choosing a project (the server gives each a hidden
    // `scratch-*` project that its project list leaves out) and sessions whose project the list no
    // longer holds. The server can't filter for them, so read its whole list newest first and keep
    // those, stopping at ORPHANS_WANTED found or ORPHANS_SCAN read; "Load more" goes on from there.
    async function loadOrphans(server, key, token, cursor, items) {
        const known = knownIds(server);
        const found = cursor ? items.slice() : [];
        const start = found.length;
        let next = cursor;
        let scanned = 0;
        do {
            const path = next
                ? `/api/session?cursor=${Server.EncodeUri(next)}&limit=${PAGE}`
                : `/api/session?parentID=null&archived=false&order=desc&limit=${PAGE}`;
            const res = await Server.RequestAsync("GET", path, undefined, { server });
            if (seq.sessions !== token) {
                return;
            }
            if (!(res.ok && res.json && Array.isArray(res.json.data))) {
                st.sessions = { kind: "failed", key, error: res.error || `HTTP ${res.status}` };
                st.listVersion++;
                redraw();
                return;
            }
            const page = res.json.data.map(model.session);
            scanned += page.length;
            for (const s of page) {
                if (!known.has(s.projectId) && !found.some((f) => f.id === s.id)) {
                    found.push(s);
                }
            }
            const c = res.json.cursor && res.json.cursor.next;
            next = typeof c === "string" && page.length >= PAGE ? c : null;
        } while (next && found.length - start < ORPHANS_WANTED && scanned < ORPHANS_SCAN);
        found.sort((a, b) => b.updated - a.updated);
        st.sessions = { kind: "ready", key, items: found, next: next ? { all: next } : null };
        st.listVersion++;
        redraw();
    }

    // Server events coalesce into one reload a second later.
    function scheduleSessions() {
        if (st.overlay.kind !== "open") {
            sessionsDirty = true;
            return;
        }
        if (refreshTask !== null) {
            return;
        }
        refreshTask = task.delay(1, () => {
            refreshTask = null;
            loadSessions(false);
        });
    }

    for (const type of SESSION_EVENTS) {
        Server.OnEvent(type, { server: "*" }).Connect((event) => {
            const sel = selection();
            if (sel && event.serverId === sel.server) {
                scheduleSessions();
            }
        });
    }
    Server.OnEvent("project.updated", { server: "*" }).Connect((event) => {
        if (st.overlay.kind === "open") {
            loadProjects(event.serverId);
        }
    });
    Servers.Changed.Connect(() => {
        for (const s of Servers.List()) {
            if (s.state === "ready" && !st.projects[s.key]) {
                loadProjects(s.key);
            }
        }
        redraw();
    });

    function openSession(id, focus) {
        const sel = selection();
        if (!sel) {
            return;
        }
        if (focus) {
            close();
        }
        Tabs.Open({ server: sel.server, sessionId: id, focus });
    }

    function newSession() {
        const sel = selection();
        const found = findProject(sel);
        if (!found || found.missing) {
            return;
        }
        close();
        // No project starts a draft wherever the app starts one (a fresh scratch folder when it
        // is set to).
        Tabs.Open(found.none ? { server: sel.server } : { server: sel.server, directory: found.project.canonical });
    }

    // --- Session menu ----------------------------------------------------------------------------

    function openMenu(target, anchorKey) {
        st.menu = { kind: "menu", target };
        Popover.Open({ id: "session-menu", anchorKey, triggerKey: anchorKey, side: "bottom", align: "end", gap: 4 });
        redraw();
    }

    function openProjectMenu(server, id, hidden, anchorKey) {
        st.menu = { kind: "project-menu", target: { server, id, hidden } };
        Popover.Open({ id: "session-menu", anchorKey, triggerKey: anchorKey, side: "bottom", align: "end", gap: 4 });
        redraw();
    }

    function menuTo(kind) {
        if (st.menu.kind === "closed") {
            return;
        }
        st.menu = { kind, target: st.menu.target };
        if (kind === "rename") {
            renameEditor.SetText(st.menu.target.title);
            task.defer(() => {
                renameEditor.Focus();
                renameEditor.SelectAll();
            });
        }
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
        const title = renameEditor.Text().trim();
        if (title.length === 0 || title === target.title) {
            closeMenu();
            return;
        }
        st.menu = { kind: "busy", target };
        redraw();
        const res = await Server.RequestAsync("PATCH", `/api/session/${Server.EncodeUri(target.id)}`, { title }, { server: target.server });
        closeMenu();
        if (!res.ok) {
            Toast.Error(I18n.T("error.rename"), res.error || `HTTP ${res.status}`);
            return;
        }
        patchSession(target.id, (s) => Object.assign({}, s, { title }));
    }

    async function remove() {
        if (st.menu.kind !== "confirm") {
            return;
        }
        const target = st.menu.target;
        st.menu = { kind: "busy", target };
        redraw();
        const res = await Server.RequestAsync("DELETE", `/api/session/${Server.EncodeUri(target.id)}`, undefined, { server: target.server });
        closeMenu();
        if (!res.ok) {
            Toast.Error(I18n.T("error.delete"), res.error || `HTTP ${res.status}`);
            return;
        }
        patchSession(target.id, () => null);
    }

    function patchSession(id, update) {
        if (st.sessions.kind !== "ready") {
            return;
        }
        const items = st.sessions.items.map((s) => (s.id === id ? update(s) : s)).filter((s) => s !== null);
        st.sessions = Object.assign({}, st.sessions, { items });
        st.listVersion++;
        redraw();
    }

    // --- Projects column width ---------------------------------------------------------------------

    // The split pane moves its divider itself; this only records where it ends up. No redraw:
    // rebuilding the overview mid-drag would end the drag.
    function onResize(size) {
        const next = clampWidth(size);
        if (next === st.width) {
            return;
        }
        st.width = next;
        widthStore.Set(next);
    }

    // Another window's change is drawn here too.
    widthStore.Changed.Connect((w) => {
        const next = clampWidth(w);
        if (next !== st.width) {
            st.width = next;
            redraw();
        }
    });
    hiddenStore.Changed.Connect(() => {
        ensureSelection();
        redraw();
    });
    hiddenOpenStore.Changed.Connect(redraw);

    // --- Contributions -------------------------------------------------------------------------

    const env = {
        I18n,
        System,
        Servers,
        st,
        platform: App.Platform,
        projectSearch,
        sessionSearch,
        renameEditor,
        changed,
        collapsed: () => collapsedStore.Get(),
        missingOpen: () => missingStore.Get(),
        hidden: () => hiddenStore.Get(),
        hiddenOpen: () => hiddenOpenStore.Get(),
        toggleHiddenOpen,
        setHidden,
        openProjectMenu,
        selection,
        findProject,
        select,
        toggleServer,
        toggleMissing,
        addProject,
        loadProjects,
        loadSessions,
        openSession,
        newSession,
        openMenu,
        menuTo,
        closeMenu,
        rename,
        remove,
        onResize,
        widthMin: WIDTH_MIN,
        widthMax: WIDTH_MAX,
        close,
    };

    ctx.AddTitlebarItem({
        id: "toggle",
        show: () => ({
            label: I18n.T("button.label"),
            title: I18n.T("button.title"),
            icon: "overview",
            pressed: st.overlay.kind === "open",
        }),
        run: toggle,
    });

    // Side tabs keep no titlebar items, so the palette offers the same toggle.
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
        id: "session-menu",
        width: 240,
        render: (v) => view.sessionMenu(env, v),
    });

    projectSearch.Changed.Connect(redraw);
    sessionSearch.Changed.Connect(redraw);

    refreshProjects();
});
