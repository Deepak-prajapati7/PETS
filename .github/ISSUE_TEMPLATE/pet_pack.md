---
name: Pet pack
about: Submit a new pet pack (folder with pet.json and sprite sheets)
title: "[pet] "
labels: pet-pack
assignees: ""
---

## The pet

- Pack id (folder name): <!-- lowercase: letters, numbers, - or _ -->
- Display name:
- Food: <!-- meat / fish / grass / seeds -->
- Personality in one line:
- Link to the pack (zip, branch or PR):

## Art

- Source: <!-- original work / commissioned / CC0 -->
- License: <!-- must be compatible with MIT; see ARTWORK-LICENSE.md -->
- Is it derived from an existing game, film, brand or character? <!-- no / yes + details -->

## Technical checklist

- [ ] `pet.json` declares all eight animations
- [ ] PNGs are horizontal strips: width = `frameWidth * frames`, height = `frameHeight`
- [ ] Transparent background, same ground line in every frame
- [ ] Inside the limits (8 MB per sheet, 32 MB per pack, 200-character metadata)
- [ ] `npm test` passes with the pack in `pets/<id>/`
- [ ] Feed, play, sleep, hungry, click and drag checked by hand

## Platforms tested

<!-- macOS / Windows / Linux (X11 or Wayland), and what you tested there. -->

## Screenshots or GIF

<!-- Animated GIFs make review much faster. -->
