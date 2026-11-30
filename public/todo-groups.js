// Pure grouping of TODO items by musician (no import/export: loaded by the
// browser and read by Node tests; sets globalThis.TodoGroups).
(function (g) {
  // One group per musician owning at least one item. Order: the server's
  // musician list first, then unknown musicians in first-seen order. Item
  // order inside each part is kept as received; inputs are never modified.
  function groupByMusician(items, names) {
    const known = [...new Set(names || [])];
    const seen = [...new Set(items.map(i => i.project))];
    const order = [...known, ...seen.filter(p => !known.includes(p))];
    return order
      .map(project => {
        const mine = items.filter(i => i.project === project);
        return {
          project,
          open: mine.filter(i => i.status !== "done"),
          done: mine.filter(i => i.status === "done"),
        };
      })
      .filter(grp => grp.open.length + grp.done.length > 0);
  }
  // Filter on one musician (empty string = all). empty tells the panel to show
  // the « vide » message (musician without any item, or nothing at all).
  function visibleGroups(groups, project) {
    const shown = project ? groups.filter(grp => grp.project === project) : [...groups];
    return { groups: shown, empty: shown.length === 0 };
  }
  // Markup of the groups: header (musician + open count), then the
  // « Non faits » and « Faits » sections with their counters. Same markup on
  // desktop and mobile (layout is CSS). itemHtml / esc come from the panel.
  function groupsHtml(groups, { itemHtml, esc }) {
    const sec = (key, label, list) =>
      `<section class="todo-sec" data-sec="${key}"><h3 class="todo-sec-h">${label} <span class="todo-n">${list.length}</span></h3><ul class="todo-list">${list.map(itemHtml).join("")}</ul></section>`;
    return groups.map(grp =>
      `<section class="todo-group" data-project="${esc(grp.project)}"><h2 class="todo-group-h">${esc(grp.project)} <span class="todo-n">${grp.open.length}</span></h2>${sec("open", "Non faits", grp.open)}${sec("done", "Faits", grp.done)}</section>`
    ).join("");
  }
  g.TodoGroups = Object.freeze({ groupByMusician, visibleGroups, groupsHtml });
})(typeof globalThis !== "undefined" ? globalThis : window);
