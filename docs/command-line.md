# The command line

`hirz` starts your programs with their secrets and does everything that the dashboard does.

## Install it

Your own server hands the installer out:

```sh
curl -fsSL https://hirz.example.com/install.sh | sh
hirz login --server https://hirz.example.com
```

The program goes to `~/.hirz/bin`. `HIRZ_BIN` names another folder and `HIRZ_VERSION` a certain version. There are programs for Linux and macOS, on Intel and ARM.

`hirz login` opens the browser, where you say yes. On a machine without one, `hirz login --no-browser` prints the address. The token is kept in the keychain of the system, or in a file that only you can read when there is none.

## Where it looks

What you type wins over a variable, a variable over the file `.hirz.json` that `hirz link` wrote, and that one over the last sign-in.

A folder can come from anybody, so its file does not decide where a token goes. With `HIRZ_TOKEN`, or when a machine signs in, set `HIRZ_URL` too.

| Variable           | Instead of      |
| ------------------ | --------------- |
| `HIRZ_URL`         | `--server`      |
| `HIRZ_TOKEN`       | `hirz login`    |
| `HIRZ_PROJECT`     | `--project`     |
| `HIRZ_ENVIRONMENT` | `--environment` |
| `HIRZ_PATH`        | `--path`        |

In a build or on a server a [machine](access.md#machines) signs in, and no token is stored.

## In scripts

`--json` answers with JSON, also when something fails. The program ends with 0 when it was done. Every other number means the same in every version:

| Number | What happened                                              |
| ------ | ---------------------------------------------------------- |
| 1      | It was not done                                            |
| 2      | The command was not written right                          |
| 3      | Nobody is signed in                                        |
| 4      | You may not do this                                        |
| 5      | It does not exist                                          |
| 6      | Somebody changed it at the same time, or it exists already |
| 7      | The server cannot be reached, or is busy                   |

`hirz run` ends with the number of the program that it started.

## When the server is down

`hirz run` keeps the last values in an encrypted file and uses them for a day, with a warning. `--offline-hours 0` keeps nothing.

## Every command

[The list of commands](commands.md) has each one with its options, and `--help` after any of them shows the same in your terminal.
