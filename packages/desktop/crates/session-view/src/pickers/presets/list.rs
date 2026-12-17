//! The preset menu as one list (Settings › Experimental › Model favorites in one list, Rune's own
//! and not Desktop's): Favorites, then every model by who it is paid to, with no Favorites and
//! All views to switch between, and no Recent section. Desktop's menu (`preset-menu.tsx`, `opencode#69456`)
//! opens on a Favorites view that holds one or two rows for most people and whose heading stops
//! being true once anything else is shown under it. Here each heading says what is under it, and
//! nothing is a view away. A search lists what it finds as Desktop's does (`super::state`).

use super::state::{
    Entry, Row, RowKind, ValidPreset, by_provider, catalog_offers_speeds, catalog_row, group_rows,
    integration_of, listed_models, model_account, model_account_name, renumber_search,
};
use super::provider_display_name;
use crate::pickers::PickerHost;

/// What starts the id of a row in the account groups. A favorite has a row there too, in its
/// place among its account's models, so starring one moves nothing below.
pub const CATALOG: &str = "all:";

/// The list with nothing typed: Favorites, then every model by account.
pub(super) fn entries<'a, S: PickerHost>(s: &'a S, valid: &[ValidPreset<'a>]) -> Vec<Entry<'a>> {
    let pk = s.pickers();
    let agent = s.selection().agent;

    let favorites: Vec<Row<'a>> = valid
        .iter()
        .map(|entry| Row {
            kind: RowKind::Preset(entry.index),
            id: format!("preset:{}", entry.index),
            preset: entry.preset.clone(),
            model: entry.model,
        })
        .collect();

    // Favorites carry no account headings, so two rows there that share a model's name say what
    // tells them apart: who is paid, or who serves it when that is the same.
    let apart = |row: &Row<'a>| -> Option<String> {
        let twin = favorites.iter().find(|other| other.id != row.id && other.model.name == row.model.name)?;
        Some(if model_account(pk, twin.model) != model_account(pk, row.model) {
            model_account_name(pk, row.model)
        } else {
            provider_display_name(&row.model.group, integration_of(pk, row.model))
        })
    };
    let favorite_hosts: Vec<Option<String>> = favorites.iter().map(apart).collect();

    let mut out: Vec<Entry<'a>> = Vec::new();
    if !favorites.is_empty() {
        out.push(Entry::Heading { label: opencode_i18n::t!("model.presets.view.presets").to_owned(), count: None });
        for (row, host) in favorites.into_iter().zip(favorite_hosts) {
            out.push(Entry::Row { row, number: None, host });
        }
    }

    if catalog_offers_speeds(pk) && !pk.presets_store.speeds_noted() {
        out.push(Entry::Moved);
    }
    // Every model in its account's own order (no favorite leads its group, as one does in
    // Desktop's All view), so the groups stay as they are when a model is starred. An offer shows
    // as the tag on its row: an "On offer" group here would stand between a person's own models
    // and the rest.
    let mut listed = by_provider(pk, &[], listed_models(pk));
    // OpenCode's free models last, as the model dialog lists them (`opencode#66847`): their
    // provider is the Console's own, whose first model by name would else decide which leads.
    listed.sort_by_key(|model| model.free());
    let models: Vec<Row<'a>> = listed
        .into_iter()
        .map(|model| {
            let mut row = catalog_row(pk, &agent, valid, model, None);
            row.id = format!("{CATALOG}{}", row.id);
            row
        })
        .collect();
    out.extend(group_rows(pk, valid, models, true));

    // ⌘1 to ⌘9 are the first nine rows, whatever they are, as in a search.
    renumber_search(out)
}