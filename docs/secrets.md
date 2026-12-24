# Work with secrets

Write, read, import and export secrets, let them refer to each other, and go back when a change was wrong.

## Add and read

In the dashboard, open a project and press **Add secrets**. Paste a whole `.env` file into the first name and it fills the form.

From the command line, in a folder that is [linked](README.md#3-start-your-app-with-the-secrets) to a project:

```sh
hirz set LOG_LEVEL=debug PORT=3000 -m "Settings for the demo"
printf %s "a long password" | hirz set DB_PASSWORD
hirz list
hirz get LOG_LEVEL --reveal
```

A value that you type into a command stays in the history of your terminal. Use the second form for real secrets.

Values are covered in what the command line prints. `--reveal` shows them.

## A secret that is a file

A keystore, a certificate or a key can be a secret as it is, up to 750 KB:

```sh
hirz set DEVICE_KEY --file device.key
hirz get DEVICE_KEY --out copy.key
hirz run -- sh -c 'ls "$DEVICE_KEY"'
```

A program that `hirz run` starts gets the path to the file. Only you can read it, and it is gone when the program ends.

In the dashboard it is in the menu beside **Add secrets**. A Secret that [Kubernetes](kubernetes.md) gets from Hirz holds the file as it is. Everywhere else, such as the API, the libraries, syncs and an exported file, its value is the content in base64.

What signs a mobile app has [a page of its own](mobile.md).

## Import and export

An import shows what would change first. `--yes` does it:

```sh
hirz import .env
hirz import .env --yes
hirz export --format json --reveal > secrets.json
```

The formats are `.env`, JSON, YAML and CSV. An exported file holds readable values, so delete it when you are done.

## References

A value can use other values. `${NAME}` is a secret in the same folder, `${environment.folder.NAME}` one somewhere else in the project:

```sh
hirz set 'DATABASE_URL=postgres://app:${DB_PASSWORD}@db.internal/shop'
hirz set --environment dev 'API_URL=${staging.shared.API_URL}'
```

Programs get the filled-in value. Whoever reads it needs the right to read every part of it. `$${NAME}` stays as it is.

<!-- try: references -->

## Folders and imports

A folder can take in the secrets of other folders, also from another environment. In the dashboard that is **Folder**, then **Imports**. When two have the same name, the later import wins, and the folder itself wins over all.

## Only for you

A personal value replaces a shared one, for you and nobody else:

```sh
hirz set --personal PORT=4000
```

It needs a shared secret with the same name.

## Go back

Every change is kept. You can look at the history, and bring the whole environment back to how it was after one change:

```sh
hirz history
hirz rollback 1
hirz rollback 1 --yes
```

The second line shows what would change, the third does it. Going back is a change too, so you can go back from it. One secret alone goes back in the dashboard, under its **History**.

## Rules, reminders and old secrets

- **Rules** in the settings of a project say which names and values are allowed, such as only capital letters, or a value that is a web address.
- A **reminder** at a secret tells you when it is time to change it.
- **Insights** shows secrets that got old, that nobody reads or that repeat the value of another.

## Send one to somebody

**Shared links** gives a secret to somebody by a link that ends after it was opened or after a time you choose. It is encrypted in your browser and the key is in the link, so the server cannot read it. **Ask for a secret** does the reverse: somebody types it, and only your browser can open it.
