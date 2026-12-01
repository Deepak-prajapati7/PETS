# Artwork license

The project uses two licenses: one for the code and one for the art. They are
deliberately separate so both are unambiguous.

## Code

[MIT](LICENSE) - application code, scripts, tests and documentation.

## Bundled pet art (`pets/cat`, `pets/dog`, `pets/elephant`, `pets/lion`)

The sprite sheets in this repository are **original placeholder artwork** drawn
programmatically by `scripts/generate-placeholder-sprites.js`. They are not
traced, recolored or derived from any game, film, brand or existing character.
They are released under the same [MIT](LICENSE) license as the code: use,
modify, redistribute and sell, with attribution appreciated but not required.

`assets/tray-icon.png` is likewise part of the project and MIT-licensed.

## What contributors may submit

You may submit art only if you can license it under MIT. That means:

- **Your own original work.** Yes.
- **Art commissioned for the project** where the contract allows MIT
  redistribution. Yes, with a note about the commission.
- **Public-domain or CC0 art.** Yes - say which and where it came from.
- **CC-BY art.** Only if the required attribution is added to the pack's
  `pet.json` and the PR. This makes distribution awkward, so prefer CC0.
- **Fan art, game sprites, brand mascots, movie characters, logos, screenshots
  or anything ripped/exported from another product.** No. This includes
  "recolored" or "pixel-edited" versions of someone else's work, and it includes
  plausible look-alikes of well-known characters.

If you are unsure, open an issue and ask before spending time on the art.

In the pull request, confirm ownership with one line, for example:

```text
Art license: original work by <name>, released under the project's MIT license.
```

## Reporting a problem

If you believe bundled art infringes your rights, open an issue (or use the
security contact in [SECURITY.md](SECURITY.md) if you prefer privacy) with the
affected pack and the work you believe it derives from. The maintainers will
remove the pack from the repository and from the next release while the claim is
reviewed.
