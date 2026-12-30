# Vu! for Trakt

A Chrome extension that shows and marks watched episodes on [Trakt](https://app.trakt.tv), right from the sites you choose. (_Vu_ is French for “seen”.)

- **In lists:** a checkbox next to each episode, ticked when you have watched it.
- **On an episode page:** a button in the bottom right corner to mark it as watched, mark “1 to N”, or remove it.
- **On a series page:** your progress and a link to the next episode.
- **At a glance:** a bookmark next to the title of each show you follow, filled when episodes are left to watch and empty when you are up to date. You can hide it for one show or turn it off in the settings.
- **On all your devices:** your history is stored in your Trakt account.
- **In your language:** English and French are included, and [adding another](#add-a-language) takes one file.

No site is included: you add your own by pasting the address of a series and of one of its episodes.

## Install

1. Download this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `src` folder.

## Connect to Trakt

Each user creates their own Trakt application (free, a verified GitHub account is required):

1. Create an application on [developer.trakt.tv/apps](https://developer.trakt.tv/apps).
2. Paste the redirect URL shown in the extension settings into it.
3. Copy the **Client ID** into the settings, then click **Connect Trakt**.

Sign-in uses PKCE, so no Client Secret is needed.

## Add a site

Open **Settings > Add a site** and paste two addresses from the same series. The URL patterns are detected for you, and you can edit them.

| Wildcard   | Meaning                               |
| ---------- | ------------------------------------- |
| `{series}` | series name in the address            |
| `{ep}`     | episode number                        |
| `{season}` | season number                         |
| `{lang}`   | `vostfr`, `vf`, `vo`, `sub`, `dub`…   |
| `{*}`      | anything except `/`, `?`, `#` and `&` |

`-{lang}` is optional: `my-series-07/` is recognised too, for sites that sometimes leave the language out. Dubbed and subtitled versions share the same watched state.

For a regular expression, start with `re:` and name the groups `(?<series>…)`, `(?<ep>…)` and, if needed, `(?<season>…)`.

### Example

[`examples/example-site.json`](examples/example-site.json) describes a fictional site. Load it from **Settings > Backup > Import**:

| Page    | Pattern                               | Matching address                                               |
| ------- | ------------------------------------- | -------------------------------------------------------------- |
| Series  | `/anime/{series}/`                    | `https://example.com/anime/my-series-2/`                       |
| Episode | `/anime/{series}/{*}-{ep}-{lang}{*}/` | `https://example.com/anime/my-series-2/my-series-2-10-vostfr/` |

This is episode 10: `{*}-{ep}` takes the last number before the language. The 2 is read as a season, unless a show on Trakt has exactly that title.

## Matching with Trakt

The extension looks up the show by title, then works out the season. When it is not sure, the checkbox shows “?” and nothing is saved until you confirm. Use **⋯ > Change the show** to pick the show, the season and the number of the first episode.

Movies are not supported.

## Add a language

1. Copy `src/_locales/en` to a folder named after your language code: `es`, `de`, `pt_BR`… It must be a [code supported by Chrome](https://developer.chrome.com/docs/extensions/reference/api/i18n#locales).
2. In its `messages.json`, set `languageCode` to the folder name and `languageName` to the name of the language, in that language.
3. Translate the `message` values. Keep `$1`, `$2` and the text between backticks as they are.
4. Reload the extension in `chrome://extensions`: the language appears in the settings. There is no other file to change.

Partial translations work: missing texts are shown in English. Run `npm test` to check your file.

## Data

- Trakt token and cache: stored locally in the browser.
- Sites, matches, language and Client ID: synced by Chrome if sync is on.
- No server in between: the extension itself only contacts `api.trakt.tv` and `auth.trakt.tv`.

The settings backup contains your Client ID, so do not publish it.

## Development

```sh
npm install
npm run lint
npm test

npx playwright install chromium
npm run test:e2e   # the real extension in Chromium, with a fake Trakt server
```

| Path                | Role                                             |
| ------------------- | ------------------------------------------------ |
| `src/_locales/`     | one folder per language                          |
| `src/lib/core.js`   | URL patterns, titles, numbering (pure functions) |
| `src/lib/i18n.js`   | language choice and translated texts             |
| `src/lib/trakt.js`  | sign-in and Trakt API calls                      |
| `src/background.js` | service worker: matching, cache, history         |
| `src/content/`      | checkboxes and button shown in pages             |

The `key` in the manifest is a public key. It keeps the extension ID, and so the redirect URL, the same on every machine.

## License

[MIT](LICENSE). This project uses Trakt but is not endorsed or certified by Trakt.
