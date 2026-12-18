/**
 * A plain page that shows every published picture by collection, with its
 * credit, so the catalog can be reviewed in a browser.
 */
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[char]
  )

function card(item) {
  const { attribution: credit } = item
  return `<figure>
  <a href="${escape(item.files.full)}"><img src="${escape(item.files.thumb)}" alt="${escape(item.name)}" loading="lazy" width="480" style="background:${escape(item.color)}"></a>
  <figcaption><strong>${escape(item.name)}</strong><br>
  <a href="${escape(credit.source)}">${escape(credit.credit)}</a> · <a href="${escape(credit.licenseUrl)}">${escape(credit.license)}</a></figcaption>
</figure>`
}

export function renderPreview(catalog) {
  const sections = catalog.collections
    .map((collection) => {
      const items = catalog.items.filter(
        (item) => item.collection === collection.id
      )
      return items.length
        ? `<section><h2>${escape(collection.name)} <small>${items.length}</small></h2>
<div class="grid">${items.map(card).join("\n")}</div></section>`
        : ""
    })
    .join("\n")
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mithu wallpapers</title>
<style>
  body { margin: 0 auto; max-width: 1200px; padding: 24px; font: 15px/1.5 system-ui, sans-serif; background: #fff4e6; color: #1b1f3b; }
  h2 small { font-weight: normal; color: #5a5f7a; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; }
  figure { margin: 0; }
  img { width: 100%; height: auto; aspect-ratio: 3 / 2; object-fit: cover; border-radius: 8px; display: block; }
  figcaption { font-size: 13px; margin-top: 6px; }
  a { color: inherit; }
</style>
</head>
<body>
<h1>Mithu wallpapers</h1>
<p>${catalog.items.length} pictures · updated ${escape(catalog.generatedAt.slice(0, 10))} · <a href="catalog.json">catalog.json</a> · each picture keeps its own license, shown under it.</p>
${sections}
</body>
</html>
`
}
