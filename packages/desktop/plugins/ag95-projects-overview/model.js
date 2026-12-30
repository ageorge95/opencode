// Pure helpers for the overview: project lists, paths, avatars, session date groups and filters.

const AVATARS = [
    "avatar-orange",
    "avatar-yellow",
    "avatar-cyan",
    "avatar-green",
    "avatar-red",
    "avatar-pink",
    "avatar-blue",
    "avatar-purple",
];

const DAY_MS = 86400000;

const model = {};

function segments(path) {
    return String(path || "").split(/[\\/]+/).filter((p) => p.length > 0);
}

model.pathKey = function pathKey(path, windows) {
    let key = String(path || "").replace(/\\/g, "/");
    while (key.length > 1 && key.endsWith("/")) {
        key = key.slice(0, -1);
    }
    return windows ? key.toLowerCase() : key;
};

model.baseName = function baseName(path) {
    const parts = segments(path);
    return parts.length > 0 ? parts[parts.length - 1] : String(path || "");
};

const ROOT_NAME = "Root";
const DEFAULT_PROJECT_NAME = "default project";

// The server's root project: its `global` record (created by the V1 migration), whose path is the
// filesystem root (`/` or `C:\`).
model.isRoot = function isRoot(project) {
    const root = segments(project.canonical);
    return project.id === "global" || root.length === 0 || (root.length === 1 && /^[A-Za-z]:$/.test(root[0]));
};

// A project is named after the last folder of its path. The server's stored names are left out: a
// name given once stays when the project's folder later moves (`C:\git_repos\my_personal_repo`
// reading "git_repos"). The root project is named "Root" instead of the drive or slash.
model.projectName = function projectName(project) {
    return model.isRoot(project) ? ROOT_NAME : model.baseName(project.canonical);
};

// The onboarding folder (`Documents/Default Project`): pinned at the top of the live list.
model.isDefault = function isDefault(project) {
    return model.projectName(project).toLowerCase() === DEFAULT_PROJECT_NAME;
};

model.avatarColor = function avatarColor(project) {
    const color = project.icon && typeof project.icon.color === "string" ? `avatar-${project.icon.color}` : "";
    if (AVATARS.includes(color)) {
        return color;
    }
    const name = model.projectName(project);
    let h = 0;
    for (let i = 0; i < name.length; i++) {
        h = (h * 31 + name.charCodeAt(i)) % 2147483647;
    }
    return AVATARS[h % AVATARS.length];
};

model.initial = function initial(name) {
    const trimmed = String(name || "").trim();
    return trimmed.length > 0 ? trimmed[0].toUpperCase() : "?";
};

function activity(project) {
    const t = project.time || {};
    return Number(t.active || t.updated || t.created || 0);
}

function byActivity(a, b) {
    return activity(b) - activity(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// The server's answer to `GET /api/project?archived=true`, split into the projects whose folders
// are there and the ones it archived because their folders are gone. A row is a path: its `id` is
// the path's key, and every server record of that path (it can hold several: a plain folder that
// later became a git repository, or one path written in another case or with other slashes on
// Windows) adds its project id to `ids`, so their sessions show together. A missing project is
// listed once per path, and not at all once a live project holds its path again.
model.splitProjects = function splitProjects(all, windows) {
    const live = merge(all.filter((p) => !(p.time && p.time.archived)).sort(byActivity), windows);
    // The default project always leads the list.
    live.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
    const held = new Set();
    for (const p of live) {
        for (const dir of p.folders) {
            held.add(model.pathKey(dir, windows));
        }
    }
    const archived = merge(all.filter((p) => p.time && p.time.archived).sort(byActivity), windows);
    const missing = [];
    for (const row of archived) {
        const key = model.pathKey(row.canonical, windows);
        const holder = held.has(key) ? live.find((p) => p.folders.some((d) => model.pathKey(d, windows) === key)) : null;
        if (!holder) {
            missing.push(row);
            continue;
        }
        // An archived record of a folder a live project holds again: its sessions join that row.
        for (const id of row.ids) {
            if (!holder.ids.includes(id)) {
                holder.ids.push(id);
            }
        }
    }
    return withHints({ live, missing });
};

// One row per folder, most recently active record first.
function merge(records, windows) {
    const rows = new Map();
    for (const raw of records) {
        const key = model.pathKey(raw.canonical, windows);
        const row = rows.get(key);
        if (!row) {
            rows.set(key, slim(raw, key));
            continue;
        }
        if (!row.ids.includes(raw.id)) {
            row.ids.push(raw.id);
        }
        for (const dir of model.folders(raw)) {
            if (!row.folders.some((d) => model.pathKey(d, windows) === model.pathKey(dir, windows))) {
                row.folders.push(dir);
            }
        }
    }
    return [...rows.values()];
}

// Paths that end in the same folder read apart by the end of their parent folder's path: as few of
// its last folders as it takes for each to differ (`__personal` vs `work`).
function withHints(data) {
    const all = data.live.concat(data.missing);
    const byName = new Map();
    for (const p of all) {
        const key = p.name.toLowerCase();
        byName.set(key, (byName.get(key) || []).concat([p]));
    }
    for (const group of byName.values()) {
        if (group.length < 2) {
            continue;
        }
        const parents = group.map((p) => String(p.canonical || "").split(/[\\/]+/).filter((s) => s.length > 0).slice(0, -1));
        const longest = Math.max(...parents.map((segs) => segs.length));
        for (let k = 1; k <= Math.max(1, longest); k++) {
            const hints = parents.map((segs) => segs.slice(-k).join("/"));
            if (new Set(hints).size === hints.length || k >= longest) {
                group.forEach((p, i) => {
                    p.hint = hints[i];
                });
                break;
            }
        }
    }
    return data;
}

// Moves the live projects whose folders this client found gone (`gone`, by path key) under
// Missing, as the server does once its hourly sweep archives them.
model.withGone = function withGone(data, gone) {
    if (gone.size === 0) {
        return data;
    }
    const isGone = (p) => gone.has(p.id);
    return {
        live: data.live.filter((p) => !isGone(p)),
        missing: data.live.filter(isGone).concat(data.missing),
    };
};

// Splits rows the user hid from the live and Missing lists into their own list. Hidden wins over
// Missing: a hidden project whose folder is gone stays in Hidden (with `missing: true`).
model.splitHidden = function splitHidden(data, hidden) {
    const set = new Set(Array.isArray(hidden) ? hidden : []);
    const hiddenRows = [];
    const keep = (row, missing) => {
        if (set.has(row.id)) {
            hiddenRows.push({ project: row, missing });
            return false;
        }
        return true;
    };
    return {
        live: data.live.filter((row) => keep(row, false)),
        missing: data.missing.filter((row) => keep(row, true)),
        hidden: hiddenRows,
    };
};

// Every folder a live project has: its canonical checkout first, then the others.
model.folders = function folders(raw) {
    const out = [raw.canonical];
    for (const dir of raw.sandboxes || []) {
        if (typeof dir === "string" && dir.length > 0 && !out.includes(dir)) {
            out.push(dir);
        }
    }
    return out;
};

function slim(p, key) {
    return {
        id: key,
        isDefault: model.isDefault(p),
        ids: [p.id],
        canonical: p.canonical,
        folders: model.folders(p),
        name: model.projectName(p),
        color: model.avatarColor(p),
        hint: "",
    };
}

model.matches = function matches(query, ...texts) {
    const q = query.trim().toLowerCase();
    if (q.length === 0) {
        return true;
    }
    return texts.some((t) => String(t || "").toLowerCase().includes(q));
};

model.session = function session(raw) {
    const t = raw.time || {};
    return {
        id: raw.id,
        projectId: typeof raw.projectID === "string" ? raw.projectID : "",
        title: typeof raw.title === "string" ? raw.title : "",
        updated: Number(t.updated || t.created || 0),
    };
};

// The No project entry's selection id; no project record can take it (theirs are hashes,
// `global` or `scratch-*`).
model.NO_PROJECT = "ag95:no-project";

model.noProject = function noProject(name) {
    return { id: model.NO_PROJECT, ids: [model.NO_PROJECT], canonical: "", folders: [], name, color: "surface-3", hint: "" };
};

function localDay(ms, offsetSeconds) {
    return Math.floor((ms + offsetSeconds * 1000) / DAY_MS);
}

function groupOf(days) {
    if (days <= 0) {
        return "today";
    }
    if (days === 1) {
        return "yesterday";
    }
    if (days < 7) {
        return "week";
    }
    if (days < 30) {
        return "month";
    }
    return "older";
}

// The list's rows: a header before each date group, then its sessions, newest first.
model.sessionRows = function sessionRows(items, now, offsetOf) {
    const today = localDay(now, offsetOf(now));
    const rows = [];
    let current = null;
    for (const s of items) {
        const group = groupOf(today - localDay(s.updated, offsetOf(s.updated)));
        if (group !== current) {
            current = group;
            rows.push({ kind: "header", key: `group-${group}`, group });
        }
        rows.push({ kind: "session", key: `session-${s.id}`, session: s });
    }
    return rows;
};

model.relative = function relative(I18n, ms, now) {
    const seconds = Math.max(0, Math.round((now - ms) / 1000));
    if (seconds < 60) {
        return I18n.RelativeTime(-Math.max(1, seconds), "second");
    }
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) {
        return I18n.RelativeTime(-minutes, "minute");
    }
    const hours = Math.round(minutes / 60);
    if (hours < 24) {
        return I18n.RelativeTime(-hours, "hour");
    }
    const days = Math.round(hours / 24);
    if (days < 30) {
        return I18n.RelativeTime(-days, "day");
    }
    return I18n.Date(ms, "monthDayYear");
};

module.exports = model;
