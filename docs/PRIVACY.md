# ChemEZ data handling

ChemEZ stores conversation text, attached images, generated diagrams, cached image
observations and model configuration in a local SQLite database in its application
data directory. Draft text and interface preferences also use local browser storage.
These files are not an encrypted database. Protect access to your operating-system
account and any backups you create.

API keys are saved in `credentials.json` in ChemEZ’s data folder, readable only by your user account (permissions 0600), never in the chat database or chats. The operating-system keychain is not used.
Session-only mode keeps keys in memory; keys must be re-entered after closing or
restarting that service. Keys are not included in SQLite conversation backups.

Your selected provider receives the question and relevant conversation context.
Without a separate image reader, a capable chat model also receives attached
images. With a separate reader, images go to that service and its text observations
go to the chat service. Both services' account terms and data retention apply.
Model discovery and connection checks also contact the configured service; the
image-reader connection check sends a generated blank image.

The installed app asks GitHub for the latest ChemEZ release at launch and every few
hours. That request sends no conversation data; downloading an update happens only
when you click **Update**.

Apart from the Publik report described below, ChemEZ does not include analytics, remote
fonts or remote error reporting. Optional evaluation capture is a developer-only explicit
environment setting; it writes test prompts and outputs to a local folder. It must
stay disabled when handling private user conversations.

Study data (flashcards, quizzes, Guide Me questions and progress) stays in the same
local database and is not synced. Making cards or quizzes and having Guide Me answers
checked sends that text to your selected provider.

## Accounts and cloud sync

While you are signed in, ChemEZ syncs your profile, your chats, your saved API keys and
compressed copies of attached images to its online database, hosted by Neon, so they are available when
you sign in on another computer. Requests use HTTPS. Chats are not end-to-end encrypted.
API keys are encrypted before they are stored, and the service can decrypt them to restore
them on your other devices. Session-only keys and Publik keys are not synced. Google handles Google sign-in, and Publik handles Publik sign-in.

With Publik, the app also reports to Publik that ChemEZ was opened and, every 30
minutes, that it is still open. The report has a random install number, the app version,
the operating system and processor type, never conversation text.

The installed app may download its chemistry engine from Hugging Face on first launch.
That request sends no conversation data. If you set up dictation, its speech files
are downloaded from Hugging Face too. Recordings are turned into text on your computer,
are not uploaded and are not written to disk.

Deleting a chat removes its local messages, searchable records and derived library
entries. It does not erase data already sent to a provider, exported files,
independent backups or copies held by another application. Removing a key and
removing a conversation are separate actions. Deleting a conversation does not
require deleting the key used by other conversations.

## ChemEZ in the browser

The browser version stores accounts, profiles and chats in the same places as the desktop app. These things differ:

- It runs on a server hosted by Render, which keeps a temporary working copy while you use it.
- Your own AI key is kept encrypted in a cookie in your browser and in the server's memory while you use ChemEZ. It is also saved, encrypted, in your account's online backup, as on desktop. Signing out removes it from the browser, not from the backup.
- Flashcards, quizzes and progress stay in that browser, encrypted, and do not appear on your other devices.
- Your About you answers are also kept there, encrypted, after you sign out, so you are not asked again. Only signing in as you can open them. Deleting your account removes them.
- Before you sign in, you can ask a few free questions. They are sent to NVIDIA or OpenRouter through ChemEZ's own access. A signed cookie and your network address are used to count them.

## Chemistry and reference lookups

Looking up a compound that ChemEZ does not already have sends its name to PubChem. Opening
References can send citation titles to Crossref. Your chat and API keys are not sent to either.
