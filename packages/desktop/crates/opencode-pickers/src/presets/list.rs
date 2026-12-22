//! Favorites, then every model by account. Keep them together so the full catalog
//! is reachable without switching views (`packages/app/src/providers/models/preset-menu.tsx`).

use super::state::{
    Entry, Heading, Row, RowKind, ValidPreset, by_provider, catalog_row_with_prefix, group_rows,
    listed_models,
};
use super::Preset;
use crate::Pickers;

/// What starts the id of a row in the account groups. A favorite has a row there too, in its
/// place among its account's models, so starring one moves nothing below.
pub const CATALOG: &str = "all:";

/// The list with nothing typed: Favorites, then every model by account.
pub(super) fn entries<'a>(
    pk: &'a Pickers,
    _agent: &str,
    _now: Option<Preset>,
    valid: &[ValidPreset<'a>],
) -> Vec<Entry<'a>> {
    let favorites: Vec<Row<'a>> = valid
        .iter()
        .map(|entry| Row {
            kind: RowKind::Preset(entry.index),
            id: format!("preset:{}", entry.index),
            preset: entry.preset.clone(),
            model: entry.model,
        })
        .collect();

    let mut out = Vec::new();
    if !favorites.is_empty() {
        out.push(Entry::Section {
            heading: Heading::Favorites,
            label: opencode_i18n::t!("model.presets.view.presets").to_owned(),
            rows: favorites,
        });
    }

    // Keep account groups stable when starring a model. Offers appear on their own rows.
    let mut listed = by_provider(pk, &[], listed_models(pk));
    // OpenCode's free models last, as the model dialog lists them (`opencode#66847`): their
    // provider is the Console's own, whose first model by name would else decide which leads.
    listed.sort_by_key(|model| model.free());
    let models: Vec<Row<'a>> = listed
        .into_iter()
        .map(|model| catalog_row_with_prefix(pk, _agent, valid, model, None, CATALOG))
        .collect();
    out.extend(group_rows(pk, models));

    out
}
