# yomitan-lite-frontend

The web frontend for [yomitan-api](https://github.com/ilaylow/yomitan-api). Lives
at [yomitan.app](https://yomitan.app/).

A Japanese dictionary lookup, deck builder, and teacher / student companion. No
build framework, just vanilla JS bundled with esbuild.

## What it does

- Look up Japanese words and sentences, with morpheme breakdown
- Save words into decks, tag them, and quiz yourself in either direction
- Add a private sentence or personal notes to a saved word in Search or Decks
- Compare two to five Japanese words for meaning, usage and interchangeability
- Check a Japanese sentence against its intended English meaning in Compose
- Paste a screenshot from your clipboard and the OCR service reads it,
  then the dictionary opens on the recognised text
- Teachers can add students, assign decks, and see per-word quiz results

Search and OCR work without sign-in. Saving, decks, quiz, and teacher
features require Google sign-in.

Clipboard auto-search runs in the focused tab when enabled. It accepts text
up to 50 characters and images. If the browser blocks automatic reads, paste
directly in Search. Identical clipboard items are skipped until the content
changes. Pasting explicitly can repeat a lookup. Compose, Compare, open
flashcards and context editors pause automatic searches.

The History sidebar syncs the last 50 distinct dictionary searches for a
signed-in student, including clipboard searches and text recognised from
screenshots. Open the panel to refresh it. Use × to remove one query or
Clear all to clear account history across devices. Guest history stays in
this browser and is never imported automatically on sign-in.

In Search, ☆ adds a word to today's deck even if you saved it before.
Open the deck count to see exactly which of your decks contain that word,
add it to another owned deck or remove it everywhere. Clicking ★ asks to
remove it from today's deck only. Removing its final membership deletes
the saved word, context and review progress after confirmation.

Choose **+ Add context** on a saved search result.
For words already saved, the same action appears in Search and in expanded decks.
Sentence and Notes are both optional. Use **Edit context** to change them.
Empty both fields and choose **Clear context** to remove them. Context syncs
across devices and decks containing the same saved word. Other people who
can see the deck cannot read your context.

In Decks, choose **Cards** beside a deck to browse its words in deck order.
Tap a card or press Space to flip it. The back shows the reading, meanings
and any saved sentence or notes. Swipe left or right or use the arrow keys
to move between words. The last card loops back to the first. Escape
closes the cards. This is ungraded and leaves quiz scores and Review alone.

In Quiz, select **Standard** for reading and meaning or **Reverse** to
see an English meaning and choose the Japanese word. Click a choice or
press 1–4, then Enter to advance. Reverse reveals the reading after you
answer. Wrong choices come from outside that deck, so a single saved
word with an English meaning can be practised too. Each direction keeps
its own latest score and filters. Reverse does not change the Review schedule.

In Compose, enter both sentences and choose Auto, Casual, Polite or Formal.
Auto keeps your original tone where possible. **Check sentence** sends both
fields and the tone to OpenAI through the API. The result highlights grammar,
meaning and naturalness changes. **Edit** lets you revise and check again.
Each successful check is saved privately. Open a previous check to read it
without another AI request or use × to delete it. Clipboard auto-search
pauses while Compose is open.

In Compare, enter two Japanese words and use **+ Add word** for up to five.
Choose **Compare** to see differences in meaning, typical usage and formality.
Under **In context**, expand a swap to see how each alternative changes that
specific example. Results are private. Reopening an entry or resubmitting the
same words in another order uses the saved result. Use × to delete a comparison.
Clipboard auto-search pauses while Compare is open.

Both history lists search across all pages after a 300 ms pause in typing.
Use **Older** and **Newer** to move through ten matches at a time. Compose
searches the original and corrected sentences, reading and English text.
Compare searches each word, reading and core meaning. Filters are private
and use no AI calls.

## Running it locally

You need [yomitan-api](https://github.com/ilaylow/yomitan-api) running on port
3000 and (optionally) [yomitan-ocr](https://github.com/ilaylow/yomitan-ocr) on
port 8000.

```bash
npm install
npm run watch
```

`npm run watch` boots esbuild in watch mode. Open `index.html` directly in a
browser or serve it with anything that can serve static files.

Use `npm run build:local` for a local production build under `dist/site/`.
Run `npm test` for isolated browser regression checks with a temporary
Chromium profile and simulated clipboard, API and login. Set `CHROMIUM`
to the browser executable if it is not on PATH as `chromium`.

**`npm run build` also deploys to `/var/www/yomitan/`** on the Pi.
The publish script installs content-versioned JS and CSS first, then
atomically switches the HTML. Keep older assets for cached pages.
The unversioned bundle supports legacy pages and local development.
Startup checks for required controls before loading the app and retries
an outdated page once.

## Stack

- Vanilla JS, ESM modules
- esbuild for bundling
- wanakana for romaji to kana
- lodash for input escaping

## License

ISC
