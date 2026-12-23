# The audit log

It says who did what, from where, and what was refused. Nobody can change it, and no value is ever in it.

Open **Audit log** in the dashboard. You can search for words, names and addresses, and choose a time, a person, a project or a result. **Download** gives CSV or JSON.

From the command line:

```sh
hirz call audit.list action=secrets.write limit=5
```

What an agent did names the agent and the person it works for.

## How long it is kept

For ever, unless you choose a number of days in the settings. Older events are then deleted.

## Send a copy elsewhere

Under **Streams** the log goes on to Splunk, Datadog, Elasticsearch, Azure Monitor, a syslog server or any HTTP address. Events arrive in order. While the other side does not answer they wait, and the administrators are told.

These were tested against stand-ins that behave as their documentation says, not yet with real accounts.
