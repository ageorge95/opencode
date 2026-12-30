// Pure helpers for the models overview: merging the server's model, provider and config answers into
// provider groups, and filtering them.

const model = {};

// What the config documents say about each model (`name`, `disabled`) and provider name, later documents
// (higher priority) winning. Keys are `provider/model`.
model.readConfig = function readConfig(entries) {
    const models = {};
    const providers = {};
    for (const entry of Array.isArray(entries) ? entries : []) {
        const info = entry && entry.type === "document" ? entry.info : null;
        const configured = info && info.providers && typeof info.providers === "object" ? info.providers : null;
        if (!configured) {
            continue;
        }
        for (const pid of Object.keys(configured)) {
            const provider = configured[pid] || {};
            if (typeof provider.name === "string") {
                providers[pid] = provider.name;
            }
            const list = provider.models && typeof provider.models === "object" ? provider.models : {};
            for (const mid of Object.keys(list)) {
                const key = model.key(pid, mid);
                const cur = Object.assign({}, models[key]);
                const m = list[mid] || {};
                if (typeof m.name === "string") {
                    cur.name = m.name;
                }
                if (typeof m.disabled === "boolean") {
                    cur.disabled = m.disabled;
                }
                models[key] = cur;
            }
        }
    }
    return { models, providers };
};

model.key = function key(providerId, modelId) {
    return `${providerId}/${modelId}`;
};

// Provider groups: every model the server lists, plus the ones the config disables (the server leaves
// those out of its list, so only the config still knows them).
model.build = function build(apiModels, apiProviders, config) {
    const names = Object.assign({}, config.providers);
    for (const p of Array.isArray(apiProviders) ? apiProviders : []) {
        if (p && typeof p.id === "string") {
            names[p.id] = typeof p.name === "string" ? p.name : p.id;
        }
    }
    const groups = new Map();
    const group = (pid) => {
        if (!groups.has(pid)) {
            groups.set(pid, { id: pid, name: names[pid] || pid, models: [] });
        }
        return groups.get(pid);
    };
    const seen = new Set();
    for (const m of Array.isArray(apiModels) ? apiModels : []) {
        const mid = typeof m.id === "string" ? m.id : m.modelID;
        if (typeof m.providerID !== "string" || typeof mid !== "string") {
            continue;
        }
        const key = model.key(m.providerID, mid);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const cfg = config.models[key] || {};
        group(m.providerID).models.push({
            key,
            providerId: m.providerID,
            id: mid,
            name: typeof m.name === "string" && m.name.length > 0 ? m.name : mid,
            enabled: m.enabled !== false && cfg.disabled !== true,
            renamed: typeof cfg.name === "string",
        });
    }
    for (const key of Object.keys(config.models)) {
        const cfg = config.models[key];
        if (seen.has(key) || cfg.disabled !== true) {
            continue;
        }
        const at = key.indexOf("/");
        const pid = key.slice(0, at);
        const mid = key.slice(at + 1);
        group(pid).models.push({
            key,
            providerId: pid,
            id: mid,
            name: typeof cfg.name === "string" ? cfg.name : mid,
            enabled: false,
            renamed: typeof cfg.name === "string",
        });
    }
    const out = [...groups.values()];
    for (const g of out) {
        g.models.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
    }
    out.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
    return out;
};

model.matches = function matches(query, ...texts) {
    const q = query.trim().toLowerCase();
    if (q.length === 0) {
        return true;
    }
    return texts.some((t) => String(t || "").toLowerCase().includes(q));
};

module.exports = model;
