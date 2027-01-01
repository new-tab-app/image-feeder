# image-feeder

The wallpaper catalog for the Mithu new tab extension: a slowly growing,
hand-approved gallery of rich background pictures.

The catalog is published to GitHub Pages:

- **https://new-tab-app.github.io/image-feeder/** shows every picture with its credit
- **https://new-tab-app.github.io/image-feeder/catalog.json** is what the extension reads

The extension fetches `catalog.json` about once a day and keeps the last good
copy, so new pictures reach users without a new extension release. If the
catalog can't be reached, the extension uses the list it was built with.

## How it works

```
catalog/items.json ──► src/build.mjs ──► gh-pages branch ──► GitHub Pages ──► extension
  (hand-curated)        download, resize,   catalog.json
                        measure, credit     images/<id>/{full,medium,thumb}.webp
```

1. `catalog/collections.json` lists the collections, in gallery order.
2. `catalog/items.json` lists every picture: where to download it, who made it
   and its license.
3. The **Publish** workflow runs on every change to `main` (and weekly to
   retry failed downloads). It downloads each new picture once, makes three
   WebP sizes, measures its average colour and brightness, and publishes the
   result to the `gh-pages` branch as a single commit, so old pictures don't
   pile up in the history.

Pictures are copied, not linked, so they load fast, never break when the
source moves, and are the same size and format every time.

## Adding a picture

Add an entry to `catalog/items.json`, check it, and open a pull request:

```json
{
  "id": "commons-79884745",
  "kind": "still",
  "name": "Mist in Thung Salaeng Luang",
  "collection": "landscape",
  "tags": ["mist", "morning"],
  "downloads": [
    "https://upload.wikimedia.org/wikipedia/commons/8/8f/Foggy_day_Thung_Salaeng_Luang.jpg"
  ],
  "credit": "BerryJ",
  "license": "CC BY-SA 4.0",
  "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
  "source": "https://commons.wikimedia.org/wiki/File:Foggy_day_Thung_Salaeng_Luang.jpg",
  "addedOn": "2026-12-18"
}
```

| Field        | Meaning                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------- |
| `id`         | Never changes once published: users' chosen wallpaper is saved by this id. Lowercase words joined by `-`.      |
| `kind`       | `still`, or `depth` (see below). `live` (short video loops) comes later.                                       |
| `collection` | One of the ids in `collections.json`.                                                                          |
| `tags`       | Up to 12 lowercase words (mood, time of day, season, colour). Used later to match pictures to the moment.      |
| `downloads`  | Addresses to download from, tried in order. Put the full-size original first and a smaller copy as a fallback. |
| `license`    | One of the licenses in `src/catalog.mjs` (CC0, public domain, CC BY, CC BY-SA). Anything else is refused.      |
| `source`     | The page the picture came from, linked from the credit.                                                        |

A picture must be at least 1600px on its long side. Published sizes are 2560px
(`full`), 1600px (`medium`) and 480px (`thumb`); smaller pictures are never
enlarged.

```bash
npm ci
npm run check            # checks catalog/ without downloading anything
npm test
npm run build            # builds everything into ./site (downloads every picture)
```

`node src/build.mjs --only <id>` rebuilds one picture. Changing `RECIPE` in
`src/process.mjs` rebuilds them all on the next run.

## Depth pictures

A `depth` picture lets the extension's clock stand behind a mountain, a building or an animal.
It is a separate entry in the `depth` collection, so the plain photo can stay in
its own. Its id starts with `depth-` (the extension relies on this to pick white
text), and it needs three more things:

- `crop`: the part of the photo to use, as shares of its width and height
  (`left`, `top`, `width`, `height`). It must be 16:9. Put the peak in the
  middle, about 30% from the top, so it meets the clock.
- `peak`: how far down the crop the peak is, from 0 to 1. The clock is placed
  against it.
- `catalog/masks/<id>.png`: the cutout, 2560×1440, white where the subject is
  and black where the sky is.

Choose a subject with a clear outline and enough empty picture above it for the
clock (its top at least a fifth of the way down the crop), and a crop at least
1600px wide. The cutouts are made once, by hand or with a segmentation model,
and checked by eye; no model runs in this repository. End `credit` with "(cropped)", since CC licenses ask for
changes to be named. These entries also publish `files.foreground`,
`files.foregroundMedium` and `peak`. Extensions that can't show depth pictures
skip them.

## Cutout model (`models/`)

Users can add depth to their own photos. That happens on their device: the first
time, the extension downloads `models/cutout-v1.bin` (2.3 MB) from the published
site and keeps it. No photo is sent anywhere.

The file is data, not code: the weights of U²-Netp from
[U²-Net](https://github.com/xuebinqin/U-2-Net) by Xuebin Qin and others
(Apache License 2.0), converted to half precision by `models/convert.py`. The
extension checks its SHA-256, so **never change a published model**: add
`cutout-v2.bin` next to it and keep the old one for older extensions.

## Published format (`catalog.json`, version 1)

```json
{
  "version": 1,
  "generatedAt": "2026-12-18T04:23:00.000Z",
  "collections": [{ "id": "landscape", "name": "Landscapes" }],
  "items": [
    {
      "id": "commons-79884745",
      "kind": "still",
      "name": "Mist in Thung Salaeng Luang",
      "collection": "landscape",
      "tags": [],
      "width": 2560,
      "height": 1709,
      "color": "#5f656d",
      "luminance": 0.39,
      "files": {
        "thumb": "images/commons-79884745/thumb.webp",
        "medium": "images/commons-79884745/medium.webp",
        "full": "images/commons-79884745/full.webp"
      },
      "attribution": {
        "source": "https://commons.wikimedia.org/wiki/File:Foggy_day_Thung_Salaeng_Luang.jpg",
        "credit": "BerryJ",
        "license": "CC BY-SA 4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
      },
      "addedOn": "2026-12-02"
    }
  ]
}
```

File paths are relative to `catalog.json`. `color` is the average colour (shown
while the picture loads), and `luminance` is its average brightness from 0
(black) to 1 (white). New fields may be added within version 1; anything
that would break older extensions gets a new version number.

## Licenses

The code in this repository is under the Apache License 2.0 (`LICENSE`). **The
pictures are not**: each keeps its own license, listed in `catalog/items.json`
and `catalog.json` and shown with its credit wherever it appears.
